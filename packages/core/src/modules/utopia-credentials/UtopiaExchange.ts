// One exchange with a Utopia service, from its invitation to its end: it offers a credential, or asks to see some.
// The UtopiaExchange screen shows what this holds and calls accept() or decline(). Leaving the screen declines.
//
// No React Native imports here (see UtopiaWallet.ts).
import type { AgentContext, BaseEvent } from '@credo-ts/core'
import {
  DidCommCredentialEventTypes,
  type DidCommCredentialExchangeRecord,
  DidCommCredentialState,
  type DidCommCredentialStateChangedEvent,
  DidCommProofEventTypes,
  type DidCommProofExchangeRecord,
  DidCommProofState,
  type DidCommProofStateChangedEvent,
} from '@credo-ts/didcomm'

import type { BifoldAgent } from '../../utils/agent'
import { connectFromInvitation } from '../../utils/invitations'
import type { Json } from './documents'
import { invitationGoal, isUtopiaExchange, type OfferData, type PresentationRequestData } from './protocol'
import { UtopiaCredentialsModule } from './UtopiaCredentialsModule'
import type { Disclosure, StoredCredential } from './UtopiaWallet'

// A service that was asleep takes up to a minute to start
const WAIT_MS = 120_000

export type OfferView = { kind: 'offer'; domain: string; goal?: string; credential: Json }
export type RequestView = { kind: 'request'; domain: string; goal?: string; disclosures: Disclosure[] }
export type ExchangeOutcome = { type: 'received'; credential: StoredCredential } | { type: 'presented' }

/** The service refused, or gave up, and said why. */
export class UtopiaExchangeRefused extends Error {}
/** The invitation led to some other kind of credential: Bifold's own screens handle it, with this record. */
export class OtherExchange extends Error {
  public constructor(public readonly oobRecordId: string) {
    super('Not a Utopia credential')
  }
}

type ExchangeRecord = DidCommCredentialExchangeRecord | DidCommProofExchangeRecord
const isProof = (record: ExchangeRecord): record is DidCommProofExchangeRecord => record.type === 'ProofRecord'
const reasonOf = (record: ExchangeRecord) =>
  record.errorMessage?.replace(/^[\w.-]+: /, '') || 'The service ended the exchange'

/** The first record `match` returns something for: one that is there already, or one an event brings. */
function waitFor<T>(
  agent: BifoldAgent,
  match: (record: ExchangeRecord) => T | undefined,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const { credentials, proofs } = agent.modules.didcomm
  return new Promise((resolve, reject) => {
    const end = (finish: () => void) => {
      agent.events.off(DidCommCredentialEventTypes.DidCommCredentialStateChanged, onEvent)
      agent.events.off(DidCommProofEventTypes.ProofStateChanged, onEvent)
      options.signal?.removeEventListener('abort', onAbort)
      if (timer) clearTimeout(timer)
      finish()
    }
    const look = (record: ExchangeRecord) => {
      try {
        const found = match(record)
        if (found !== undefined) end(() => resolve(found))
      } catch (error) {
        end(() => reject(error))
      }
    }
    const onEvent = ({ payload }: BaseEvent) => {
      const { credentialExchangeRecord, proofRecord } = payload as Partial<
        DidCommCredentialStateChangedEvent['payload'] & DidCommProofStateChangedEvent['payload']
      >
      const record = credentialExchangeRecord ?? proofRecord
      if (record) look(record)
    }
    const onAbort = () => end(() => reject(new Error('Cancelled')))
    const timer = options.timeoutMs
      ? setTimeout(() => end(() => reject(new Error('The service did not answer in time'))), options.timeoutMs)
      : undefined
    if (options.signal?.aborted) return onAbort()
    options.signal?.addEventListener('abort', onAbort)
    agent.events.on(DidCommCredentialEventTypes.DidCommCredentialStateChanged, onEvent)
    agent.events.on(DidCommProofEventTypes.ProofStateChanged, onEvent)
    Promise.all([credentials.getAll(), proofs.getAll()]).then(
      ([c, p]) => [...c, ...p].forEach(look),
      (error) => end(() => reject(error))
    )
  })
}

/** An offer or request that waits for the person's answer. */
const isOpen = (record: ExchangeRecord) =>
  record.state === DidCommCredentialState.OfferReceived || record.state === DidCommProofState.RequestReceived

export class UtopiaExchange {
  private answered = false

  private constructor(
    private readonly agent: BifoldAgent,
    private readonly record: ExchangeRecord,
    public readonly view: OfferView | RequestView
  ) {}

  /** Take the invitation, and wait for what the service offers or asks. */
  public static async start(agent: BifoldAgent, invitationUrl: string, signal?: AbortSignal): Promise<UtopiaExchange> {
    const oobRecord = await connectFromInvitation(invitationUrl, agent)
    const [connection] = await agent.modules.didcomm.connections.findAllByOutOfBandId(oobRecord.id)
    if (!connection) throw new Error('The invitation made no connection')
    const record = await waitFor(
      agent,
      (r) => (r.connectionId === connection.id && isOpen(r) ? r : undefined),
      { timeoutMs: WAIT_MS, signal }
    )
    if (!isUtopiaExchange(record)) throw new OtherExchange(oobRecord.id)
    return UtopiaExchange.of(agent, record, invitationGoal(invitationUrl))
  }

  private static async of(agent: BifoldAgent, record: ExchangeRecord, goal?: string) {
    const { credentials, proofs } = agent.modules.didcomm
    if (isProof(record)) {
      const data = (await proofs.getFormatData(record.id)) as { request?: { utopiaSdVp?: PresentationRequestData } }
      const request = data.request?.utopiaSdVp
      if (!request) throw new Error('The request cannot be read')
      const disclosures = await walletOf(agent).preview(request.query)
      return new UtopiaExchange(agent, record, { kind: 'request', domain: request.domain, goal, disclosures })
    }
    const data = (await credentials.getFormatData(record.id)) as { offer?: { utopiaSdVc?: OfferData } }
    const offer = data.offer?.utopiaSdVc
    if (!offer) throw new Error('The offer cannot be read')
    return new UtopiaExchange(agent, record, { kind: 'offer', domain: offer.domain, goal, credential: offer.credential })
  }

  /** Whether the wallet can answer: a request may ask for a credential it doesn't have. */
  public get canAccept() {
    return this.view.kind === 'offer' || this.view.disclosures.every((d) => d.credentialId)
  }

  /**
   * Take the credential, or show exactly what `view` lists. Resolves when the service confirms it has the answer. For a
   * presentation that is not a verdict: whether a card was revoked, say, is checked later, and shown on its own page.
   */
  public async accept(): Promise<ExchangeOutcome> {
    if (this.answered) throw new Error('Already answered')
    this.answered = true
    const { credentials, proofs } = this.agent.modules.didcomm
    const { id } = this.record
    const done = waitFor(
      this.agent,
      (r) => {
        if (r.id !== id) return undefined
        if (r.state === DidCommCredentialState.Abandoned) throw new UtopiaExchangeRefused(reasonOf(r))
        return r.state === DidCommCredentialState.Done ? r : undefined
      },
      { timeoutMs: WAIT_MS }
    )
    // Rejected below, whichever fails first
    done.catch(() => undefined)
    if (isProof(this.record)) {
      await proofs.acceptRequest({ proofExchangeRecordId: id })
      await done
      return { type: 'presented' }
    }
    await credentials.acceptOffer({ credentialExchangeRecordId: id })
    const finished = (await done) as DidCommCredentialExchangeRecord
    const credential = await walletOf(this.agent).credential(finished.credentials[0]?.credentialRecordId)
    if (!credential) throw new Error('The credential was not kept')
    return { type: 'received', credential }
  }

  /** Refuse, and tell the service. Does nothing once answered. */
  public async decline() {
    if (this.answered) return
    this.answered = true
    const { credentials, proofs } = this.agent.modules.didcomm
    const { id } = this.record
    if (isProof(this.record)) {
      await proofs.declineRequest({
        proofExchangeRecordId: id,
        sendProblemReport: true,
        problemReportDescription: 'Request declined',
      })
    } else {
      await credentials.declineOffer({
        credentialExchangeRecordId: id,
        sendProblemReport: true,
        problemReportDescription: 'Offer declined',
      })
    }
  }

  /**
   * What the service sends next on the same connection: a hospital checks a card, then offers the result. Waits until
   * `signal` is aborted, which rejects.
   */
  public async next(signal: AbortSignal): Promise<UtopiaExchange> {
    const { id, connectionId } = this.record
    const record = await waitFor(
      this.agent,
      (r) => (r.id !== id && r.connectionId === connectionId && isOpen(r) && isUtopiaExchange(r) ? r : undefined),
      { signal }
    )
    return UtopiaExchange.of(this.agent, record)
  }
}

export const walletOf = (agent: { context: AgentContext }) =>
  agent.context.dependencyManager.resolve(UtopiaCredentialsModule).wallet(agent.context)

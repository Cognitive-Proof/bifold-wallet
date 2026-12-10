// The wallet side of one CAWG Sign-off 1.0 exchange (DIDComm v2), started from did-com-o-tron's invitation:
//
// - `direct` (the person signs an asset): check the `request`, show it, answer with a signed `consent` (the X.509
//   chain, the consent credential cosigned), check and sign the `sign-request`, and finish on the `ack`.
// - `delegate` (the person grants an agent): check the scope and window, issue the delegation credential in a signed
//   `grant`, check the countersigned credential in the `ack`, and keep the grant (notices and revocations arrive
//   later; see CawgSignoffModule).
// - `delegated` (the wallet is the agent): check that the relayed delegation is to this wallet's key, from the
//   principal, in its window and covering the use; countersign it once, cosign consent within it, and sign.
//
// No React Native imports here (see protocol.ts).
import { type AgentContext, TypedArrayEncoder } from '@credo-ts/core'
import { DidCommConnectionService, type DidCommConnectionRecord, DidCommOutOfBandApi } from '@credo-ts/didcomm'

import { PROBLEM_REPORT_TYPE, attachProof } from '../cawg-cert-enroll/protocol'
import { type CawgCertificate, findCawgCertificates, pemCertificates } from '../cawg-cert-enroll/certificates'
import {
  type CawgSignoffModule as SignoffModuleType,
  CawgSignoffModule,
  type SignoffReceived,
  type SignoffAckMessage,
  type SignoffRequestMessage,
  type SignoffSignRequestMessage,
} from './CawgSignoffModule'
import { checkGrantedDelegation, checkRequest, issueDelegation, SignoffRefusal, type SignoffIdentity } from './checks'
import { addProof, type DidKeySigner, verifyProofs, walletKeySigner } from './credentials'
import { findGrant, saveGrant, type SignoffGrant, updateGrant } from './grants'
import {
  type Json,
  SIGNOFF_GOAL_CODES,
  SIGNOFF_PROOF_TYPE,
  SIGNOFF_TYPES,
  type SignoffRequest,
  SignoffProblem,
} from './protocol'
import { checkSigStructure, confirmIdentityAssertion, decodeSigStructure, type SignerPayloadInfo } from './sigStructure'
import { saveSignedAsset, type SignedAsset } from './signed'

/** How long the wallet waits for the `request` after accepting the invitation. */
export const SIGNOFF_REQUEST_MS = 60_000
/** After `consent`: the requester builds the manifest before it sends the `sign-request`. */
export const SIGNOFF_SIGN_REQUEST_MS = 5 * 60_000
/** After `signature` or `grant`: the `ack`. */
export const SIGNOFF_ACK_MS = 2 * 60_000

export type SignoffStep = 'consent-sent' | 'signing' | 'signature-sent' | 'grant-sent'

export type SignoffOutcome =
  | { status: 'signed'; manifestLabel?: string; assetSha256?: string; grantId?: string; signed: SignedAsset }
  | { status: 'granted'; grant: SignoffGrant }
  | { status: 'declined' }

/** The exchange ended without the outcome: the wallet refused (`refused`), or the requester reported a problem. */
export class SignoffError extends Error {
  public constructor(
    message: string,
    public readonly code?: string,
    public readonly refused = false
  ) {
    super(message)
  }
}

const isSignoffGoal = (goalCode?: string) => (SIGNOFF_GOAL_CODES as readonly string[]).includes(goalCode ?? '')

/** `expires_time` of an inbound message, in ms (Credo may keep it as the timing decorator or as the field). */
function expiresAt(message: object): number | undefined {
  const m = message as { timing?: { expiresTime?: Date | string }; expires_time?: number }
  if (m.timing?.expiresTime) return new Date(m.timing.expiresTime).getTime()
  if (typeof m.expires_time === 'number') return m.expires_time * 1000
  return undefined
}

/** The `request` as the wallet uses it. */
export function readRequest(message: SignoffRequestMessage): SignoffRequest {
  const thumb = message.attachment('thumb')
  const m = message as SignoffRequestMessage & { pthid?: string }
  return {
    id: message.id,
    parentThreadId: message.thread?.parentThreadId ?? m.pthid,
    expiresAt: expiresAt(message),
    mode: message.mode,
    purpose: message.purpose,
    requesterDid: message.requester_did,
    challenge: message.challenge,
    asset: message.asset,
    assertions: message.assertions ?? [],
    role: message.role ?? [],
    x509: message.x509,
    consentRef: message.consent,
    delegationRequest: message.delegation,
    thumbnail: thumb?.data.base64
      ? { mediaType: thumb.mimeType ?? 'image/jpeg', base64: thumb.data.base64 }
      : undefined,
    consent: message.json<Json>('consent'),
    agreement: message.json<{ salt: string; agreement: unknown }>('agreement'),
    delegation: message.json<Json>('delegation'),
  }
}

/** The certificate to answer `request` with: in date, under a root the requester accepts; in `delegated` mode, the
 *  one for the delegation's agent key; with consent in `direct` mode, the one naming the consent's subject. */
export function chooseCertificate(request: SignoffRequest, certificates: CawgCertificate[], now = Date.now()) {
  const accepted = request.x509?.accepted_roots ?? []
  const usable = certificates.filter((c) => Date.parse(c.notAfter) > now && accepted.includes(c.rootFingerprint))
  if (request.mode === 'delegated') {
    const agentKey = (request.delegation?.credentialSubject as Json | undefined)?.id ?? request.delegationRequest?.agent
    return usable.find((c) => c.didKey === agentKey)
  }
  const subject = String((request.consent?.credentialSubject as Json | undefined)?.id ?? '').toLowerCase()
  if (request.mode === 'direct' && subject) {
    return usable.find((c) => `mailto:${c.email}`.toLowerCase() === subject) ?? usable[0]
  }
  return usable[0]
}

export class CawgSignoff {
  private finished = false
  private answered = false
  /** What this wallet signed, to confirm the identity assertion returned in `ack`. */
  private signedPayload?: { info: SignerPayloadInfo; signature: Uint8Array }

  private constructor(
    private readonly agentContext: AgentContext,
    private readonly connection: DidCommConnectionRecord,
    /** The checked request. */
    public readonly request: SignoffRequest,
    /** The certificate the wallet answers with. */
    public readonly certificate: CawgCertificate
  ) {}

  private get module(): SignoffModuleType {
    return this.agentContext.dependencyManager.resolve(CawgSignoffModule)
  }

  private get signer(): DidKeySigner {
    return walletKeySigner(this.agentContext, this.certificate.keyId, this.certificate.didKey)
  }

  private get chain() {
    return pemCertificates(this.certificate.chainPem)
  }

  public get mode() {
    return this.request.mode as 'direct' | 'delegate' | 'delegated'
  }

  /**
   * Accepts the invitation, opens the WebSocket, waits for the `request` and checks it. Returns the exchange to show
   * the person; throws a SignoffError when the wallet refuses (it has sent the problem report) or nothing comes.
   */
  public static async start(agentContext: AgentContext, options: { invitationUrl: string }): Promise<CawgSignoff> {
    const deps = agentContext.dependencyManager
    const { outOfBandRecord, connectionRecord } = await deps
      .resolve(DidCommOutOfBandApi)
      .receiveInvitationFromUrl(options.invitationUrl.trim(), { label: 'Wallet' })
    const invitation = outOfBandRecord.outOfBandInvitation
    if (!isSignoffGoal(invitation.goalCode)) throw new SignoffError('This invitation is not for CAWG Sign-off')
    if (!connectionRecord) throw new SignoffError('Could not connect to the requester')

    const module = deps.resolve(CawgSignoffModule)
    await module.openSocket(agentContext, connectionRecord)
    const received = await module.next(connectionRecord.id, SIGNOFF_REQUEST_MS)
    if (received.kind !== 'request') throw unexpected(received, 'a request')
    const request = readRequest(received.message)

    const refuse = async (refusal: SignoffRefusal): Promise<never> => {
      await module
        .send(agentContext, connectionRecord, {
          type: PROBLEM_REPORT_TYPE,
          pthid: request.id,
          body: { code: refusal.code, comment: refusal.message },
        })
        .catch(() => undefined)
      module.close(connectionRecord.id)
      throw new SignoffError(refusal.message, refusal.code, true)
    }

    const certificate = chooseCertificate(request, await findCawgCertificates(agentContext))
    if (!certificate) {
      return refuse(
        request.mode === 'delegated'
          ? new SignoffRefusal(
              SignoffProblem.delegationInvalid,
              'this wallet holds no certificate for the delegation’s agent key'
            )
          : new SignoffRefusal(
              SignoffProblem.untrustedCert,
              'this wallet has no CAWG certificate the requester accepts'
            )
      )
    }
    const self: SignoffIdentity = {
      didKey: certificate.didKey,
      emails: [certificate.email],
      rootFingerprint: certificate.rootFingerprint,
    }
    try {
      await checkRequest(agentContext, request, self, { invitationId: invitation.id })
    } catch (error) {
      return refuse(
        error instanceof SignoffRefusal
          ? error
          : new SignoffRefusal(SignoffProblem.payloadMismatch, (error as Error).message)
      )
    }
    return new CawgSignoff(agentContext, connectionRecord, request, certificate)
  }

  /** The person approved: sends `consent` (direct, delegated) or `grant` (delegate) and sees the exchange through. */
  public async approve(onStep?: (step: SignoffStep) => void): Promise<SignoffOutcome> {
    if (this.answered) throw new SignoffError('This request was already answered')
    this.answered = true
    try {
      return this.mode === 'delegate' ? await this.grant(onStep) : await this.consent(onStep)
    } finally {
      this.finish()
    }
  }

  /** The person declined. */
  public async decline(reason = 'declined by the wallet user'): Promise<SignoffOutcome> {
    if (this.answered) throw new SignoffError('This request was already answered')
    this.answered = true
    try {
      await this.module.send(this.agentContext, this.connection, {
        type: SIGNOFF_TYPES.decline,
        thid: this.request.id,
        body: { reason },
      })
      return { status: 'declined' }
    } finally {
      this.finish()
    }
  }

  /** Leaves the exchange without answering (the screen closed). */
  public cancel() {
    if (!this.answered) this.finish()
  }

  private finish() {
    if (this.finished) return
    this.finished = true
    this.module.close(this.connection.id)
  }

  private x5c() {
    return {
      id: 'x5c',
      media_type: 'application/pkix-cert',
      data: { json: this.chain.map((der) => TypedArrayEncoder.toBase64(der)) },
    }
  }

  private sendSigned(type: string, body: Json, attachments: unknown[]) {
    return this.module.send(
      this.agentContext,
      this.connection,
      { type, thid: this.request.id, body, attachments: attachments as never },
      (msg) => attachProof(msg, this.signer, 'proof', SIGNOFF_PROOF_TYPE)
    )
  }

  private async refuse(code: string, comment: string): Promise<never> {
    await this.module
      .send(this.agentContext, this.connection, {
        type: PROBLEM_REPORT_TYPE,
        pthid: this.request.id,
        body: { code, comment },
      })
      .catch(() => undefined)
    throw new SignoffError(comment, code, true)
  }

  private async consent(onStep?: (step: SignoffStep) => void): Promise<SignoffOutcome> {
    const signer = this.signer
    const attachments: unknown[] = [this.x5c()]
    if (this.request.delegation) {
      // Countersign the delegation once: it goes back unchanged, with this agent's proof added if it isn't there
      const signers = (await verifyProofs(this.agentContext, this.request.delegation)).map((p) => p.signer)
      const delegation = signers.includes(signer.didKey)
        ? this.request.delegation
        : await addProof(this.request.delegation, signer)
      attachments.push({ id: 'delegation', media_type: 'application/vc', data: { json: delegation } })
    }
    if (this.request.consent) {
      attachments.push({
        id: 'consent',
        media_type: 'application/vc',
        data: { json: await addProof(this.request.consent, signer) },
      })
    }
    await this.sendSigned(
      SIGNOFF_TYPES.consent,
      { challenge: this.request.challenge, signer_key: signer.didKey },
      attachments
    )
    onStep?.('consent-sent')

    let wait = SIGNOFF_SIGN_REQUEST_MS
    for (;;) {
      const received = await this.module.next(this.connection.id, wait)
      if (received.kind === 'sign-request') {
        onStep?.('signing')
        await this.sign(received.message)
        onStep?.('signature-sent')
        wait = SIGNOFF_ACK_MS
      } else if (received.kind === 'ack' && received.message.threadId === this.request.id) {
        return this.confirm(received.message)
      } else if (received.kind === 'problem') {
        throw new SignoffError(`The requester reported a problem: ${received.comment}`, received.code)
      }
    }
  }

  /** Checks a `sign-request` and answers with the signature, or refuses it. */
  private async sign(message: SignoffSignRequestMessage) {
    if (message.threadId !== this.request.id) {
      return this.refuse(SignoffProblem.payloadMismatch, 'no consent was given in this thread')
    }
    const expires = expiresAt(message)
    if (expires !== undefined && expires < Date.now()) {
      return this.refuse(SignoffProblem.expired, 'the sign-request has expired')
    }
    if (message.alg !== 'Ed25519') return this.refuse(SignoffProblem.payloadMismatch, `unsupported alg ${message.alg}`)
    let toBeSigned: Uint8Array
    let info: SignerPayloadInfo
    try {
      toBeSigned = TypedArrayEncoder.fromBase64Url(message.to_be_signed)
      info = decodeSigStructure(toBeSigned)
      checkSigStructure(info, {
        announced: this.request.assertions.map((a) => a.label),
        roles: this.request.role,
        chain: this.chain,
        cosignedConsent: Boolean(this.request.consent),
        delegated: this.mode === 'delegated',
      })
    } catch (error) {
      return this.refuse(SignoffProblem.payloadMismatch, (error as Error).message)
    }
    const signature = await this.signer.sign(toBeSigned)
    this.signedPayload = { info, signature }
    await this.module.send(this.agentContext, this.connection, {
      type: SIGNOFF_TYPES.signature,
      thid: this.request.id,
      body: { signature: TypedArrayEncoder.toBase64Url(signature) },
    })
  }

  /** Confirms the identity assertion returned in a `signed` `ack` against what this wallet signed, and keeps a record
   *  of the sign-off. Refuses (`assertion-mismatch`) if the assertion is missing or not what was signed. */
  private async confirm(ack: SignoffAckMessage): Promise<SignoffOutcome> {
    try {
      if (!this.signedPayload) throw new Error('the ack came before this wallet signed')
      const attached = ack.attachment('identity')?.data.base64
      if (!attached) throw new Error('the ack does not carry the identity assertion')
      confirmIdentityAssertion(
        TypedArrayEncoder.fromBase64(attached),
        this.signedPayload.info,
        this.signedPayload.signature
      )
    } catch (error) {
      return this.refuse(SignoffProblem.assertionMismatch, (error as Error).message)
    }
    const principal = (this.request.delegation?.credentialSubject as Json | undefined)?.principal
    const signed: SignedAsset = {
      requestId: this.request.id,
      mode: this.mode === 'delegated' ? 'delegated' : 'direct',
      requesterDid: this.request.requesterDid,
      purpose: this.request.purpose,
      title: this.request.asset?.title,
      format: this.request.asset?.format,
      manifestLabel: ack.manifest_label,
      assetSha256: ack.asset_sha256,
      identityLabel: ack.identity_label ?? 'cawg.identity',
      roles: this.signedPayload.info.roles,
      referenced: this.signedPayload.info.referenced,
      email: this.certificate.email,
      didKey: this.certificate.didKey,
      principal: typeof principal === 'string' ? principal : undefined,
      grantId: ack.grant_id,
      signedAt: new Date().toISOString(),
    }
    await saveSignedAsset(this.agentContext, signed)
    return {
      status: 'signed',
      manifestLabel: ack.manifest_label,
      assetSha256: ack.asset_sha256,
      grantId: ack.grant_id,
      signed,
    }
  }

  private async grant(onStep?: (step: SignoffStep) => void): Promise<SignoffOutcome> {
    const signer = this.signer
    let credential: Json
    try {
      credential = await issueDelegation(this.request, signer, this.certificate.email)
    } catch (error) {
      return this.refuse(SignoffProblem.delegationInvalid, (error as Error).message)
    }
    await this.sendSigned(SIGNOFF_TYPES.grant, { challenge: this.request.challenge, signer_key: signer.didKey }, [
      this.x5c(),
      { id: 'delegation', media_type: 'application/vc', data: { json: credential } },
    ])
    onStep?.('grant-sent')

    for (;;) {
      const received = await this.module.next(this.connection.id, SIGNOFF_ACK_MS)
      if (received.kind === 'problem') {
        throw new SignoffError(`The requester reported a problem: ${received.comment}`, received.code)
      }
      if (received.kind !== 'ack' || received.message.threadId !== this.request.id) continue
      const ack = received.message
      const countersigned = ack.json<Json>('delegation')
      if (ack.status !== 'granted' || !ack.grant_id || !countersigned) {
        throw new SignoffError('The requester’s ack has no grant id or delegation', SignoffProblem.delegationInvalid)
      }
      try {
        await checkGrantedDelegation(this.agentContext, countersigned, signer.didKey)
      } catch (error) {
        throw new SignoffError((error as Error).message, SignoffProblem.delegationInvalid)
      }
      const d = this.request.delegationRequest!
      const grant: SignoffGrant = {
        grantId: ack.grant_id,
        connectionId: this.connection.id,
        requesterDid: this.request.requesterDid,
        agent: d.agent,
        scope: d.scope,
        validFrom: d.valid_from,
        validUntil: d.valid_until,
        credential: countersigned,
        keyId: this.certificate.keyId,
        didKey: signer.didKey,
        status: 'active',
        notices: [],
        grantedAt: new Date().toISOString(),
      }
      await saveGrant(this.agentContext, grant)
      return { status: 'granted', grant }
    }
  }
}

/** Revokes a grant this wallet issued: a signed `revoke` on the connection the grant was made on. Resolves with the
 *  updated grant once the requester acks. */
export async function revokeGrant(agentContext: AgentContext, grantId: string, reason?: string): Promise<SignoffGrant> {
  const grant = await findGrant(agentContext, grantId)
  if (!grant) throw new SignoffError(`No grant ${grantId} from this wallet`)
  if (grant.status === 'revoked') return grant
  const connection = await agentContext.dependencyManager
    .resolve(DidCommConnectionService)
    .getById(agentContext, grant.connectionId)
  const module = agentContext.dependencyManager.resolve(CawgSignoffModule)
  const signer = walletKeySigner(agentContext, grant.keyId, grant.didKey)
  const body: Json = { grant_id: grantId }
  if (reason) body.reason = reason
  const sent = await module.send(agentContext, connection, { type: SIGNOFF_TYPES.revoke, body }, (msg) =>
    attachProof(msg, signer, 'proof', SIGNOFF_PROOF_TYPE)
  )
  for (;;) {
    const received = await module.next(connection.id, SIGNOFF_ACK_MS)
    if (received.kind === 'problem' && (!received.threadId || received.threadId === sent.id)) {
      throw new SignoffError(`The requester refused the revocation: ${received.comment}`, received.code)
    }
    if (received.kind === 'ack' && received.message.threadId === sent.id) break
  }
  const updated = await updateGrant(agentContext, grantId, (g) => ({
    ...g,
    status: 'revoked',
    revokedBy: 'wallet',
    revokedReason: reason,
    revokedAt: new Date().toISOString(),
  }))
  return updated ?? grant
}

function unexpected(received: SignoffReceived, expected: string) {
  if (received.kind === 'problem') {
    return new SignoffError(`The requester reported a problem: ${received.comment}`, received.code)
  }
  return new SignoffError(`Expected ${expected} from the requester, got ${received.kind}`)
}

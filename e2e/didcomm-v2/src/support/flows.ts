import type { AnonCredsProofRequest } from '@credo-ts/anoncreds'
import type { BaseEvent } from '@credo-ts/core'
import {
  type DidCommConnectionRecord,
  DidCommConnectionEventTypes,
  DidCommCredentialEventTypes,
  type DidCommCredentialExchangeRecord,
  DidCommCredentialState,
  DidCommProofEventTypes,
  type DidCommProofExchangeRecord,
  DidCommProofState,
} from '@credo-ts/didcomm'
import { filter, firstValueFrom, timeout } from 'rxjs'

import { connectFromInvitation } from '../../../../packages/core/src/utils/invitations'
import type { Issuer, Wallet } from './agents'
import { INDY_NAMESPACE } from './registry'

type AnyAgent = Issuer | Wallet

const WAIT_MS = 30_000

export function waitForEvent<E extends BaseEvent>(agent: AnyAgent, type: E['type'], match: (event: E) => boolean) {
  return firstValueFrom(
    agent.events
      .observable<E>(type)
      .pipe(
        filter(match),
        timeout({ first: WAIT_MS, with: () => Promise.reject(new Error(`Timed out waiting for ${type}`)) })
      )
  )
}

/**
 * Resolves with the first record that matches, whether it already does or does so later: in one process an
 * agent can finish an exchange before the test gets to wait for it.
 */
async function waitForRecord<R>(
  agent: AnyAgent,
  type: string,
  fromEvent: (event: { payload: Record<string, unknown> }) => R,
  existing: () => Promise<R[]>,
  matches: (record: R) => boolean,
  what: string
): Promise<R> {
  const fromEvents = waitForEvent<{
    type: string
    payload: Record<string, unknown>
    metadata: { contextCorrelationId: string }
  }>(agent, type, (event) => matches(fromEvent(event))).then(fromEvent)
  const already = (await existing()).find(matches)
  if (already) {
    fromEvents.catch(() => undefined)
    return already
  }
  return fromEvents.catch((error: Error) => {
    throw new Error(`${error.message} (${what})`)
  })
}

export function waitForCredentialState(agent: AnyAgent, threadId: string, state: DidCommCredentialState) {
  return waitForRecord<DidCommCredentialExchangeRecord>(
    agent,
    DidCommCredentialEventTypes.DidCommCredentialStateChanged,
    (event) => event.payload.credentialExchangeRecord as DidCommCredentialExchangeRecord,
    () => agent.modules.didcomm.credentials.findAllByQuery({ threadId }),
    (record) => record.threadId === threadId && record.state === state,
    `credential ${threadId} ${state}`
  )
}

export function waitForProofState(agent: AnyAgent, threadId: string, state: DidCommProofState) {
  return waitForRecord<DidCommProofExchangeRecord>(
    agent,
    DidCommProofEventTypes.ProofStateChanged,
    (event) => event.payload.proofRecord as DidCommProofExchangeRecord,
    () => agent.modules.didcomm.proofs.findAllByQuery({ threadId }),
    (record) => record.threadId === threadId && record.state === state,
    `proof ${threadId} ${state}`
  )
}

export async function waitForConnection(agent: AnyAgent, outOfBandId: string) {
  const [existing] = await agent.modules.didcomm.connections.findAllByOutOfBandId(outOfBandId)
  if (existing?.isReady) return existing
  const event = await waitForEvent<{
    type: string
    payload: { connectionRecord: DidCommConnectionRecord }
    metadata: { contextCorrelationId: string }
  }>(
    agent,
    DidCommConnectionEventTypes.DidCommConnectionStateChanged,
    (e) => e.payload.connectionRecord.outOfBandId === outOfBandId && e.payload.connectionRecord.isReady
  )
  return event.payload.connectionRecord
}

/**
 * Connects the wallet to the issuer with Bifold's connectFromInvitation, as from a scanned QR code, and waits
 * for both sides to be connected.
 */
export async function connectFromIssuerInvitation(
  issuer: Issuer,
  wallet: Wallet,
  version: 'v1' | 'v2',
  goal = 'Issue a membership card'
) {
  const { outOfBandInvitation, id } = await issuer.modules.didcomm.oob.createInvitation({
    didCommVersion: version,
    label: issuer.label,
    goal,
  })
  const url = outOfBandInvitation.toUrl({ domain: 'https://issuer.example' })
  // Bifold's own code, as run on a scanned QR code
  const outOfBandRecord = await connectFromInvitation(url, wallet as never)
  const [connectionRecord] = await wallet.modules.didcomm.connections.findAllByOutOfBandId(outOfBandRecord.id)
  if (!connectionRecord) throw new Error('No connection record')
  const walletConnection = await wallet.modules.didcomm.connections.returnWhenIsConnected(connectionRecord.id, {
    timeoutMs: WAIT_MS,
  })
  const issuerConnection = await waitForConnection(issuer, id)
  return { url, walletConnection, issuerConnection }
}

export interface CredentialDefinition {
  issuerId: string
  schemaId: string
  credentialDefinitionId: string
  revocationRegistryDefinitionId?: string
}

/** A did:indy schema and credential definition, with a revocation registry when `revocable` */
export async function createCredentialDefinition(
  issuer: Issuer,
  options: { name: string; revocable: boolean }
): Promise<CredentialDefinition> {
  const issuerId = `did:indy:${INDY_NAMESPACE}:${crypto.randomUUID().replaceAll('-', '').slice(0, 22)}`
  const { schemaState } = await issuer.modules.anoncreds.registerSchema({
    schema: { issuerId, name: options.name, version: '1.0', attrNames: ['name', 'age'] },
    options: {},
  })
  if (schemaState.state !== 'finished') throw new Error(`Schema: ${JSON.stringify(schemaState)}`)
  const { credentialDefinitionState } = await issuer.modules.anoncreds.registerCredentialDefinition({
    credentialDefinition: { issuerId, schemaId: schemaState.schemaId, tag: 'default' },
    options: { supportRevocation: options.revocable },
  })
  if (credentialDefinitionState.state !== 'finished') {
    throw new Error(`Credential definition: ${JSON.stringify(credentialDefinitionState)}`)
  }
  const result: CredentialDefinition = {
    issuerId,
    schemaId: schemaState.schemaId,
    credentialDefinitionId: credentialDefinitionState.credentialDefinitionId,
  }
  if (!options.revocable) return result

  const { revocationRegistryDefinitionState } = await issuer.modules.anoncreds.registerRevocationRegistryDefinition({
    revocationRegistryDefinition: {
      issuerId,
      tag: 'default',
      credentialDefinitionId: result.credentialDefinitionId,
      maximumCredentialNumber: 10,
    },
    options: {},
  })
  if (revocationRegistryDefinitionState.state !== 'finished') {
    throw new Error(`Revocation registry: ${JSON.stringify(revocationRegistryDefinitionState)}`)
  }
  result.revocationRegistryDefinitionId = revocationRegistryDefinitionState.revocationRegistryDefinitionId
  const { revocationStatusListState } = await issuer.modules.anoncreds.registerRevocationStatusList({
    revocationStatusList: { issuerId, revocationRegistryDefinitionId: result.revocationRegistryDefinitionId },
    options: {},
  })
  if (revocationStatusListState.state !== 'finished') {
    throw new Error(`Status list: ${JSON.stringify(revocationStatusListState)}`)
  }
  return result
}

/**
 * Offers a credential and accepts it in the wallet the way Bifold's CredentialOffer screen does
 * (`credentials.acceptOffer`), then waits for both sides to finish.
 */
export async function issueCredential(
  issuer: Issuer,
  wallet: Wallet,
  issuerConnectionId: string,
  definition: CredentialDefinition,
  attributes: { name: string; age: string },
  revocationRegistryIndex?: number
) {
  const offer = await issuer.modules.didcomm.credentials.offerCredential({
    connectionId: issuerConnectionId,
    protocolVersion: 'v2',
    credentialFormats: {
      anoncreds: {
        credentialDefinitionId: definition.credentialDefinitionId,
        attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })),
        ...(definition.revocationRegistryDefinitionId
          ? {
              revocationRegistryDefinitionId: definition.revocationRegistryDefinitionId,
              revocationRegistryIndex,
            }
          : {}),
      },
    },
  })
  const received = await waitForCredentialState(wallet, offer.threadId, DidCommCredentialState.OfferReceived)
  await wallet.modules.didcomm.credentials.acceptOffer({ credentialExchangeRecordId: received.id })
  const walletRecord = await waitForCredentialState(wallet, offer.threadId, DidCommCredentialState.Done)
  await waitForCredentialState(issuer, offer.threadId, DidCommCredentialState.Done)
  return walletRecord
}

/**
 * Answers a proof request the way Bifold's ProofRequest screen does: retrieve matching credentials with
 * non-revocation filtering, select them, accept the request.
 */
export async function answerProofRequest(wallet: Wallet, proofExchangeRecordId: string) {
  const retrieved = await wallet.modules.didcomm.proofs.getCredentialsForRequest({
    proofExchangeRecordId,
    proofFormats: { anoncreds: { filterByNonRevocationRequirements: true } },
  })
  const selected = await wallet.modules.didcomm.proofs.selectCredentialsForRequest({
    proofExchangeRecordId,
    proofFormats: { anoncreds: { filterByNonRevocationRequirements: true } },
  })
  await wallet.modules.didcomm.proofs.acceptRequest({ proofExchangeRecordId, proofFormats: selected.proofFormats })
  return retrieved
}

export function ageProofRequest(definition: CredentialDefinition, nonRevoked: boolean): AnonCredsProofRequest {
  const restrictions = [{ cred_def_id: definition.credentialDefinitionId }]
  const now = Math.floor(Date.now() / 1000)
  return {
    name: 'Age check',
    version: '1.0',
    nonce: String(Date.now()),
    requested_attributes: { name: { name: 'name', restrictions } },
    requested_predicates: { adult: { name: 'age', p_type: '>=', p_value: 18, restrictions } },
    ...(nonRevoked ? { non_revoked: { from: now, to: now } } : {}),
  }
}

export async function requestProof(
  verifier: Issuer,
  wallet: Wallet,
  verifierConnectionId: string,
  request: AnonCredsProofRequest
) {
  const proof = await verifier.modules.didcomm.proofs.requestProof({
    connectionId: verifierConnectionId,
    protocolVersion: 'v2',
    proofFormats: { anoncreds: request },
  })
  const received = await waitForProofState(wallet, proof.threadId, DidCommProofState.RequestReceived)
  return { threadId: proof.threadId, walletProofId: received.id }
}

// Phase 3 of docs/didcomm-v2-plan.md: Bifold's agent (getAgentModules with enableDidCommV2) against a local
// mediator, a DIDComm v1+v2 issuer and a DIDComm v1-only issuer. Run with `npm test` in this folder.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import {
  type DidCommBasicMessageRecord,
  DidCommConnectionEventTypes,
  DidCommDidExchangeState,
  DidCommMediationRepository,
  DidCommProofState,
} from '@credo-ts/didcomm'

import { getConnectionName, removeConnection } from '../../../packages/core/src/utils/contacts'
import { connectFromInvitation } from '../../../packages/core/src/utils/invitations'
import { createConnectionlessProofRequestInvitation } from '../../../packages/verifier/src/utils/proof-request'
import { ProofRequestType } from '../../../packages/verifier/src/types/proof-reqeust-template'
import {
  type Issuer,
  type Mediator,
  mediatorInvitationUrl,
  newWalletSecret,
  startIssuer,
  startMediator,
  startWallet,
  type Wallet,
} from './support/agents'
import {
  ageProofRequest,
  answerProofRequest,
  connectFromIssuerInvitation,
  type CredentialDefinition,
  createCredentialDefinition,
  issueCredential,
  requestProof,
  waitForConnection,
  waitForEvent,
  waitForProofState,
} from './support/flows'
import { SharedIndyRegistry } from './support/registry'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitUntil<T>(what: string, check: () => Promise<T | undefined>, timeoutMs = 30_000): Promise<T> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const value = await check()
    if (value !== undefined) return value
    await sleep(250)
  }
  throw new Error(`Timed out waiting for ${what}`)
}

const messagesFrom = async (wallet: Wallet, connectionId: string, content: string) => {
  const records: DidCommBasicMessageRecord[] = await wallet.modules.didcomm.basicMessages.findAllByQuery({
    connectionId,
  })
  return records.find((record) => record.content === content)
}

describe('Bifold wallet with enableDidCommV2', () => {
  const registry = new SharedIndyRegistry()
  const walletSecret = newWalletSecret()
  let mediator: Mediator
  let issuer: Issuer
  let legacyIssuer: Issuer
  let wallet: Wallet
  let mediatorUrl: string

  // Shared between the tests, in order
  let issuerConnectionId: string
  let walletConnectionId: string
  let revocable: CredentialDefinition
  let legacyIssuerConnectionId: string
  let legacyWalletConnectionId: string

  before(async () => {
    mediator = await startMediator(['v1', 'v2'])
    issuer = await startIssuer('Issuer v2', registry, ['v1', 'v2'])
    legacyIssuer = await startIssuer('Issuer v1', registry, ['v1'])
    mediatorUrl = await mediatorInvitationUrl(mediator, 'v2')
    wallet = await startWallet({ walletSecret, mediatorInvitationUrl: mediatorUrl, enableDidCommV2: true, registry })
  })

  after(async () => {
    await wallet?.shutdown()
    await issuer?.stop()
    await legacyIssuer?.stop()
    await mediator?.shutdown()
  })

  test('provisions the mediator over Coordinate Mediation 2.0', async () => {
    const mediation = await wallet.modules.didcomm.mediationRecipient.findDefaultMediator()
    assert.ok(mediation, 'no default mediator')
    assert.equal(mediation.protocolVersion, 'v2')
    assert.ok(mediation.routingDid, 'no routing DID')
    const connection = await wallet.modules.didcomm.connections.getById(mediation.connectionId)
    assert.equal(connection.didcommVersion, 'v2')
  })

  test('connects to a DIDComm v2 issuer from an out-of-band 2.0 URL and names the contact', async () => {
    const { url, walletConnection, issuerConnection } = await connectFromIssuerInvitation(issuer, wallet, 'v2')
    assert.match(url, /[?&]_oob=/)
    assert.equal(walletConnection.didcommVersion, 'v2')
    assert.match(walletConnection.theirDid ?? '', /^did:peer:/)
    issuerConnectionId = issuerConnection.id
    walletConnectionId = walletConnection.id

    // An out-of-band 2.0 invitation has no label: the contact is named after the invitation's goal
    assert.equal(getConnectionName(walletConnection, {}), 'Issue a membership card')
  })

  test('receives an AnonCreds credential with did:indy identifiers over DIDComm v2', async () => {
    const definition = await createCredentialDefinition(issuer, { name: 'Membership', revocable: false })
    const record = await issueCredential(issuer, wallet, issuerConnectionId, definition, { name: 'Alice', age: '30' })
    assert.equal(record.protocolVersion, 'v2')

    const [credential] = await wallet.modules.anoncreds.getCredentials({
      credentialDefinitionId: definition.credentialDefinitionId,
    })
    assert.ok(credential, 'credential not stored')
    assert.match(credential.credentialDefinitionId, /^did:indy:e2e:test:.+\/anoncreds\/v0\/CLAIM_DEF\//)
    assert.match(credential.schemaId, /^did:indy:e2e:test:.+\/anoncreds\/v0\/SCHEMA\/Membership\/1\.0$/)
    // AnonCreds hands back integer-like raw values as numbers
    assert.deepEqual(credential.attributes, { name: 'Alice', age: 30 })
  })

  test('proves a predicate and non-revocation over DIDComm v2', async () => {
    revocable = await createCredentialDefinition(issuer, { name: 'Age', revocable: true })
    await issueCredential(issuer, wallet, issuerConnectionId, revocable, { name: 'Alice', age: '30' }, 1)
    // Status lists are timestamped in seconds: let the next second start before asking for a proof
    await sleep(1100)

    const { threadId, walletProofId } = await requestProof(
      issuer,
      wallet,
      issuerConnectionId,
      ageProofRequest(revocable, true)
    )
    const retrieved = await answerProofRequest(wallet, walletProofId)
    assert.equal(retrieved.proofFormats.anoncreds?.predicates.adult.length, 1)

    const verified = await waitForProofState(issuer, threadId, DidCommProofState.Done)
    assert.equal(verified.isVerified, true)
  })

  test('finds no usable credential once it is revoked, and still shows the revoked one', async () => {
    await issuer.modules.anoncreds.updateRevocationStatusList({
      revocationStatusList: {
        revocationRegistryDefinitionId: revocable.revocationRegistryDefinitionId!,
        revokedCredentialIndexes: [1],
      },
      options: {},
    })
    await sleep(1100)

    const { walletProofId } = await requestProof(issuer, wallet, issuerConnectionId, ageProofRequest(revocable, true))
    // What Bifold's retrieveCredentialsForProof asks for: usable credentials, then all of them
    const usable = await wallet.modules.didcomm.proofs.getCredentialsForRequest({
      proofExchangeRecordId: walletProofId,
      proofFormats: { anoncreds: { filterByNonRevocationRequirements: true } },
    })
    const all = await wallet.modules.didcomm.proofs.getCredentialsForRequest({
      proofExchangeRecordId: walletProofId,
      proofFormats: { anoncreds: { filterByNonRevocationRequirements: false } },
    })
    assert.equal(usable.proofFormats.anoncreds?.predicates.adult.length, 0)
    assert.equal(all.proofFormats.anoncreds?.predicates.adult.length, 1)
    assert.equal(all.proofFormats.anoncreds?.predicates.adult[0].credentialInfo.credentialRevocationId, '1')
    await wallet.modules.didcomm.proofs.declineRequest({ proofExchangeRecordId: walletProofId })
  })

  test('chats with a DIDComm v2 contact', async () => {
    await issuer.modules.didcomm.basicMessages.sendMessage(issuerConnectionId, 'Hello over v2')
    const record = await waitUntil('v2 chat message', () => messagesFrom(wallet, walletConnectionId, 'Hello over v2'))
    assert.equal(record.protocolVersion, 'v2')

    const [issuerConnection] = await issuer.modules.didcomm.connections.findAllByQuery({})
    await wallet.modules.didcomm.basicMessages.sendMessage(walletConnectionId, 'Hello back')
    await waitUntil('reply at the issuer', async () =>
      (await issuer.modules.didcomm.basicMessages.findAllByQuery({ connectionId: issuerConnection.id })).find(
        (record: DidCommBasicMessageRecord) => record.content === 'Hello back'
      )
    )
  })

  test('works with a DIDComm v1 issuer in the same session', async () => {
    const { walletConnection, issuerConnection } = await connectFromIssuerInvitation(legacyIssuer, wallet, 'v1')
    assert.equal(walletConnection.didcommVersion ?? 'v1', 'v1')
    legacyIssuerConnectionId = issuerConnection.id
    legacyWalletConnectionId = walletConnection.id
    assert.equal(getConnectionName(walletConnection, {}), 'Issuer v1')

    const definition = await createCredentialDefinition(legacyIssuer, { name: 'Library card', revocable: false })
    const record = await issueCredential(legacyIssuer, wallet, legacyIssuerConnectionId, definition, {
      name: 'Alice',
      age: '30',
    })
    assert.equal(record.state, 'done')
  })

  test("the wallet's own invitation stays readable by a DIDComm v1 peer", async () => {
    // What Bifold's createConnectionInvitation does
    const { outOfBandInvitation, id } = await wallet.modules.didcomm.oob.createInvitation({ didCommVersion: 'v1' })
    const url = outOfBandInvitation.toUrl({ domain: 'https://wallet.example' })
    assert.match(url, /[?&]oob=/)

    const invitation = await legacyIssuer.modules.didcomm.oob.parseInvitation(url)
    const { connectionRecord } = await legacyIssuer.modules.didcomm.oob.receiveInvitation(invitation, {
      reuseConnection: false,
      label: legacyIssuer.label,
    })
    await legacyIssuer.modules.didcomm.connections.returnWhenIsConnected(connectionRecord!.id, { timeoutMs: 30_000 })
    const walletSide = await waitForConnection(wallet, id)
    assert.equal(walletSide.didcommVersion ?? 'v1', 'v1')
  })

  test('answers a connectionless proof request from the Bifold verifier package', async () => {
    const definition = await createCredentialDefinition(legacyIssuer, { name: 'Ticket', revocable: false })
    await issueCredential(legacyIssuer, wallet, legacyIssuerConnectionId, definition, { name: 'Alice', age: '30' })

    const result = await createConnectionlessProofRequestInvitation(issuer as never, {
      id: 'e2e-ticket',
      name: 'Ticket check',
      description: 'Shows a ticket',
      version: '1.0',
      payload: {
        type: ProofRequestType.AnonCreds,
        data: [
          {
            schema: definition.schemaId,
            requestedAttributes: [{ name: 'name', restrictions: [{ cred_def_id: definition.credentialDefinitionId }] }],
          },
        ],
      },
    })
    assert.ok(result, 'no invitation')

    // The request is attached to the invitation: listen before the wallet reads it
    const requestReceived = waitForProofState(wallet, result.proofRecord.threadId, DidCommProofState.RequestReceived)
    // Bifold's own code, as run on a scanned QR code
    await connectFromInvitation(result.invitationUrl, wallet as never)
    const received = await requestReceived
    await answerProofRequest(wallet, received.id)
    const verified = await waitForProofState(issuer, result.proofRecord.threadId, DidCommProofState.Done)
    assert.equal(verified.isVerified, true)
  })

  test('collects messages from v1 and v2 contacts sent while the app was closed', async () => {
    await wallet.shutdown()

    await issuer.modules.didcomm.basicMessages.sendMessage(issuerConnectionId, 'Sent while closed (v2)')
    await legacyIssuer.modules.didcomm.basicMessages.sendMessage(legacyIssuerConnectionId, 'Sent while closed (v1)')

    wallet = await startWallet({ walletSecret, mediatorInvitationUrl: mediatorUrl, enableDidCommV2: true, registry })
    await waitUntil('queued v2 message', () => messagesFrom(wallet, walletConnectionId, 'Sent while closed (v2)'))
    await waitUntil('queued v1 message', () => messagesFrom(wallet, legacyWalletConnectionId, 'Sent while closed (v1)'))
  })

  test('removing a DIDComm v2 contact hangs up and frees its mediator routing', async () => {
    const mediatorRecord = async () => {
      const [record] = await mediator.dependencyManager.resolve(DidCommMediationRepository).getAll(mediator.context)
      return record
    }
    const routedBefore = (await mediatorRecord()).recipientDids ?? []
    const connection = await wallet.modules.didcomm.connections.getById(walletConnectionId)
    const peerNotified = waitForEvent<{
      type: string
      payload: { connectionRecord: { id: string; state: string } }
      metadata: { contextCorrelationId: string }
    }>(
      issuer,
      DidCommConnectionEventTypes.DidCommConnectionStateChanged,
      (e) =>
        e.payload.connectionRecord.id === issuerConnectionId &&
        e.payload.connectionRecord.state === DidCommDidExchangeState.Abandoned
    )

    // Bifold's ContactDetails screen calls removeConnection
    await removeConnection(wallet as never, connection)

    await peerNotified
    assert.equal(await wallet.modules.didcomm.connections.findById(walletConnectionId), null)
    const routedAfter = (await mediatorRecord()).recipientDids ?? []
    assert.ok(routedAfter.length < routedBefore.length, `mediator still routes ${routedAfter.length} DIDs`)
  })
})

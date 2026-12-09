// The two other combinations a Bifold deployment meets: DIDComm v2 off (the default), and DIDComm v2 on
// behind a mediator that only speaks Coordinate Mediation 1.0, like most mediators in use today.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import { type DidCommBasicMessageRecord, DidCommMessageForwardingStrategy } from '@credo-ts/didcomm'

import { getConnectionName } from '../../../packages/core/src/utils/contacts'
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
import { connectFromIssuerInvitation, createCredentialDefinition, issueCredential } from './support/flows'
import { SharedIndyRegistry } from './support/registry'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForMessage(wallet: Wallet, connectionId: string, content: string, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const records: DidCommBasicMessageRecord[] = await wallet.modules.didcomm.basicMessages.findAllByQuery({
      connectionId,
    })
    const record = records.find((r) => r.content === content)
    if (record) return record
    await sleep(250)
  }
  throw new Error(`Timed out waiting for message "${content}"`)
}

for (const setup of [
  { name: 'Bifold wallet with DIDComm v2 off and a v1 mediator', enableDidCommV2: false },
  { name: 'Bifold wallet with enableDidCommV2 and a v1-only mediator', enableDidCommV2: true },
]) {
  describe(setup.name, () => {
    const registry = new SharedIndyRegistry()
    let mediator: Mediator
    let issuer: Issuer
    let wallet: Wallet

    before(async () => {
      mediator = await startMediator(['v1'])
      issuer = await startIssuer('Issuer', registry, ['v1', 'v2'])
      wallet = await startWallet({
        walletSecret: newWalletSecret(),
        mediatorInvitationUrl: await mediatorInvitationUrl(mediator, 'v1'),
        enableDidCommV2: setup.enableDidCommV2,
        registry,
      })
    })

    after(async () => {
      await wallet?.shutdown()
      await issuer?.stop()
      await mediator?.shutdown()
    })

    test('provisions the mediator over Coordinate Mediation 1.0', async () => {
      const mediation = await wallet.modules.didcomm.mediationRecipient.findDefaultMediator()
      assert.ok(mediation)
      assert.equal(mediation.protocolVersion ?? 'v1', 'v1')
    })

    test('connects over DIDComm v1, receives a credential and chats', async () => {
      const { walletConnection, issuerConnection } = await connectFromIssuerInvitation(issuer, wallet, 'v1')
      assert.equal(walletConnection.didcommVersion ?? 'v1', 'v1')
      assert.equal(getConnectionName(walletConnection, {}), 'Issuer')
      const definition = await createCredentialDefinition(issuer, { name: 'Membership', revocable: false })
      const record = await issueCredential(issuer, wallet, issuerConnection.id, definition, {
        name: 'Alice',
        age: '30',
      })
      assert.equal(record.state, 'done')
      await issuer.modules.didcomm.basicMessages.sendMessage(issuerConnection.id, 'Hello over v1')
      await waitForMessage(wallet, walletConnection.id, 'Hello over v1')
    })

    if (setup.enableDidCommV2) {
      test('refuses a DIDComm v2 invitation: a v2 contact needs a Coordinate Mediation 2.0 mediator', async () => {
        await assert.rejects(connectFromIssuerInvitation(issuer, wallet, 'v2'), /requires Coordinate Mediation 2\.0/)
      })
    }
  })
}

describe('Coordinate Mediation 2.0 mediator with direct delivery', () => {
  // Credo 0.8 mediator bug: with DirectDelivery it can't queue a DIDComm v2 forward for an offline recipient
  // ("Could not decode data from base58 string"), and drops the message. Remove `todo` once Credo fixes it:
  // https://github.com/digital-credential-frameworks/credo-ts/issues/3414
  test(
    'keeps v2 messages sent while the wallet was closed',
    { todo: 'Credo mediator drops offline v2 forwards: digital-credential-frameworks/credo-ts#3414' },
    async () => {
      const registry = new SharedIndyRegistry()
      const walletSecret = newWalletSecret()
      const mediator = await startMediator(['v1', 'v2'], DidCommMessageForwardingStrategy.DirectDelivery)
      const issuer = await startIssuer('Issuer', registry, ['v1', 'v2'])
      const mediatorUrl = await mediatorInvitationUrl(mediator, 'v2')
      let wallet = await startWallet({
        walletSecret,
        mediatorInvitationUrl: mediatorUrl,
        enableDidCommV2: true,
        registry,
      })
      try {
        const { walletConnection, issuerConnection } = await connectFromIssuerInvitation(issuer, wallet, 'v2')
        await wallet.shutdown()
        await issuer.modules.didcomm.basicMessages.sendMessage(issuerConnection.id, 'Sent while closed').catch(() => {})
        wallet = await startWallet({
          walletSecret,
          mediatorInvitationUrl: mediatorUrl,
          enableDidCommV2: true,
          registry,
        })
        await waitForMessage(wallet, walletConnection.id, 'Sent while closed', 10_000)
      } finally {
        await wallet.shutdown()
        await issuer.stop()
        await mediator.shutdown()
      }
    }
  )
})

// The Bifold wallet and Open Wallet Tauri (https://github.com/Cognitive-Proof/Open_Wallet_Tauri), a DIDComm v2 wallet
// in Rust that shares no code with Credo:
//
// - as each other's contacts: invitations both ways, trust ping, chat, and through the same mediator, also while one of
//   them is away;
// - as two wallets of one service: each gets a CAWG certificate from ca-example-cawg, and signs off for a credo-cawg
//   requester (CAWG Certificate Enrollment and Sign-off 1.0, draft revision 3).
//
// Needs Open Wallet's command line wallet (see support/open-wallet.ts); the second part also the CA at
// http://localhost:4011, or CA_ORIGIN (see cawg-cert-enroll.test.ts). Skipped otherwise.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, test } from 'node:test'

import {
  type CawgCertificate,
  CawgSignoff,
  CertEnrollment,
  pemCertificates,
  SignoffDeclined,
  SignoffProblem,
} from '@cognitive-proof/credo-cawg'
import type { DidCommBasicMessageRecord } from '@credo-ts/didcomm'

import { connectFromInvitation } from '../../../packages/core/src/utils/invitations'
import {
  type Mediator,
  mediatorInvitationUrl,
  newWalletSecret,
  startMediator,
  startWallet,
  type Wallet,
} from './support/agents'
import { OpenWallet, OWT_BIN, owtBuilt } from './support/open-wallet'
import { SharedIndyRegistry } from './support/registry'
import { type Requester, startRequester } from './support/requester'

const CA = process.env.CA_ORIGIN ?? 'http://localhost:4011'
const CA_HOST = new URL(CA).host

async function until<T>(what: string, look: () => Promise<T | undefined> | T | undefined): Promise<T> {
  for (const end = Date.now() + 10_000; Date.now() < end; ) {
    const found = await look()
    if (found !== undefined) return found
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

const bifoldGets = (wallet: Wallet, connectionId: string, content: string) =>
  until(`Bifold to get "${content}"`, async () => {
    const records: DidCommBasicMessageRecord[] = await wallet.modules.didcomm.basicMessages.findAllByQuery({
      connectionId,
    })
    return records.find((r) => r.content === content && r.role === 'receiver')
  })

const openWalletGets = (wallet: OpenWallet, content: string) =>
  wallet.event(
    (e) => e.kind === 'basic-message-received' && e.message.content === content,
    `Open Wallet to get "${content}"`
  )

const newBifold = async (mediator: Mediator) =>
  startWallet({
    walletSecret: newWalletSecret(),
    mediatorInvitationUrl: await mediatorInvitationUrl(mediator, 'v2'),
    enableDidCommV2: true,
    registry: new SharedIndyRegistry(),
  })

describe('Bifold and Open Wallet Tauri as contacts', { skip: owtBuilt ? false : `no owt at ${OWT_BIN}` }, () => {
  let mediator: Mediator
  let bifold: Wallet

  before(async () => {
    mediator = await startMediator(['v1', 'v2'])
    bifold = await newBifold(mediator)
  })
  after(async () => {
    await bifold?.shutdown()
    await mediator?.shutdown()
  })

  for (const mediated of [false, true]) {
    describe(mediated ? 'with Open Wallet behind the same mediator' : 'with Open Wallet listening itself', () => {
      let open: OpenWallet

      before(async () => {
        open = await OpenWallet.start(mediated ? { mediator: await mediatorInvitationUrl(mediator, 'v2') } : {})
        if (mediated) await open.run('live')
      })
      after(() => open?.stop())

      /** Chats both ways on a connection. */
      async function chat(bifoldConnection: string, openConnection: string, about: string) {
        await bifold.modules.didcomm.basicMessages.sendMessage(bifoldConnection, `${about}: hello from Bifold`)
        const got = await openWalletGets(open, `${about}: hello from Bifold`)
        assert.equal(got.message.connection_id, openConnection)
        await open.run(`send ${openConnection} ${about}: hello from Open Wallet, é 👋`)
        const record = await bifoldGets(bifold, bifoldConnection, `${about}: hello from Open Wallet, é 👋`)
        assert.equal(record.protocolVersion, 'v2')
      }

      test('Bifold takes Open Wallet’s invitation, and they chat', async () => {
        const url = (await open.run('invite Meet Open Wallet')).at(-1)!
        const { id } = await connectFromInvitation(url, bifold as never)
        const [connection] = await bifold.modules.didcomm.connections.findAllByOutOfBandId(id)
        const { connection: theirs } = await open.event(
          (e) => e.kind === 'connection-created' && e.connection.role === 'inviter',
          'Open Wallet to see Bifold connect'
        )
        await open.event((e) => e.kind === 'trust-ping-received' && e.connection_id === theirs.id, 'Bifold’s ping')
        await chat(connection.id, theirs.id, 'one')
      })

      // Bifold's own QR code is a DIDComm v1 invitation (createConnectionInvitation in packages/core), and Open Wallet
      // only speaks v2: it has to say so rather than make a contact that can't work
      test('Open Wallet refuses the DIDComm v1 invitation that Bifold shows', async () => {
        const { outOfBandInvitation } = await bifold.modules.didcomm.oob.createInvitation({ didCommVersion: 'v1' })
        const before = await open.run('connections')
        await assert.rejects(open.run(`accept ${outOfBandInvitation.toUrl({ domain: 'https://wallet.example' })}`))
        assert.deepEqual(await open.run('connections'), before)
      })

      // Out-of-band 2.0 has no handshake: an inviter only makes the connection when it runs with
      // `autoCreateConnectionOnFirstMessage`, which Bifold's agent does not
      test('Open Wallet takes a DIDComm v2 invitation from Bifold, and they chat', { todo: true }, async () => {
        const { outOfBandInvitation, id } = await bifold.modules.didcomm.oob.createInvitation({
          didCommVersion: 'v2',
          goal: 'Meet Bifold',
        })
        const [said] = await open.run(`accept ${outOfBandInvitation.toUrl({ domain: 'https://wallet.example' })}`)
        const theirs = /^connection (\S+)/.exec(said)?.[1] ?? assert.fail(said)
        const connection = await until(
          'Bifold to have the connection',
          async () => (await bifold.modules.didcomm.connections.findAllByOutOfBandId(id))[0]
        )
        await chat(connection.id, theirs, 'two')
      })

      test('what Open Wallet sends while Bifold is closed is there when it opens again', async () => {
        const connections = await open.run('connections')
        const theirs = connections.map((l) => /^(\S+)\s+Inviter/.exec(l)?.[1]).find(Boolean) as string
        await bifold.shutdown()
        await open.run(`send ${theirs} sent while Bifold was closed ${mediated}`)
        await bifold.initialize()
        await bifold.modules.didcomm.mediationRecipient.initiateMessagePickup()
        await until('the message', async () =>
          (await bifold.modules.didcomm.basicMessages.findAllByQuery({})).find(
            (r: DidCommBasicMessageRecord) => r.content === `sent while Bifold was closed ${mediated}`
          )
        )
      })
    })
  }
})

const ca = await fetch(`${CA}/api/ca`).then(
  async (r) => (r.ok ? ((await r.json()) as { root_fingerprint: string; root_pem: string }) : undefined),
  () => undefined
)
const skip = !owtBuilt ? `no owt at ${OWT_BIN}` : !ca ? `no CA at ${CA}` : false

describe('CAWG draft revision 3, one service and both wallets', { skip }, () => {
  let mediator: Mediator
  let requester: Requester
  let bifold: Wallet
  let open: OpenWallet
  const stamp = Date.now()
  const emails = { bifold: `bifold-${stamp}@example.com`, open: `open-${stamp}@example.com` }

  const invitation = async () => {
    const res = await fetch(`${CA}/api/invitations`, { method: 'POST' })
    return ((await res.json()) as { url: string }).url
  }
  const emailedCode = (email: string) =>
    until(`a code for ${email}`, async () => {
      const outbox = (await (await fetch(`${CA}/api/outbox`)).json()) as { to: string; body: string }[]
      return outbox.filter((m) => m.to === email).map((m) => /\b(\d{6})\b/.exec(m.body)?.[1])[0]
    })

  before(async () => {
    requester = await startRequester(pemCertificates(ca!.root_pem)[0])
    mediator = await startMediator(['v1', 'v2'])
    bifold = await newBifold(mediator)
    open = await OpenWallet.start({ hosts: [CA_HOST, requester.host] })
  })
  after(async () => {
    open?.stop()
    await bifold?.shutdown()
    await requester?.stop()
    await mediator?.shutdown()
  })

  test('both get a certificate from the same CA', async () => {
    const { enrollment } = await CertEnrollment.start(bifold.context, {
      invitationUrl: await invitation(),
      email: emails.bifold,
      acceptedRoots: [ca!.root_fingerprint],
      trustedCas: [`did:web:${encodeURIComponent(CA_HOST)}`],
    })
    const issued = await enrollment.submitCode(await emailedCode(emails.bifold), { matchesEmail: true })
    await enrollment.close()
    assert.equal(issued.step, 'issued')
    assert.equal((issued as { certificate: CawgCertificate }).certificate.email, emails.bifold)

    const pem = join(tmpdir(), `owt-root-${stamp}.pem`)
    writeFileSync(pem, ca!.root_pem)
    await open.run(`trust ${pem} signing`)
    const [said] = await open.run(`enroll ${await invitation()} ${emails.open}`)
    const [, id, fingerprint] = /^enrollment (\S+) .*fingerprint (.+)$/.exec(said) ?? assert.fail(said)
    const reached = (state: string) =>
      open.event(
        (e) => e.kind === 'enrollment-updated' && e.enrollment.id.startsWith(id) && e.enrollment.state === state,
        `enrollment ${state}`
      )
    const first = await Promise.race([reached('approve-ca'), reached('code-needed')])
    if (first.enrollment.state === 'approve-ca') await open.run(`approve-ca ${id}`)
    await reached('code-needed')
    await open.run(`code ${id} ${await emailedCode(emails.open)} ${fingerprint}`)
    await reached('issued')
  })

  /** Open Wallet's sign-off, once it is in `state`. */
  const signoff = (id: string, state: string) =>
    open.event(
      (e) => e.kind === 'signoff-updated' && e.signoff.id.startsWith(id) && e.signoff.state === state,
      `the sign-off to be ${state}`
    )
  const openWalletStarts = async (url: string) => {
    const [said] = await open.run(`signoff ${url}`)
    const id = /^sign-off (\w+)/.exec(said)?.[1] ?? assert.fail(said)
    return { id, shown: (await signoff(id, 'request-received')).signoff }
  }

  test('both sign off for the service, which checks who signed', async () => {
    const forBifold = await requester.ask()
    const bifoldSigner = requester.see(forBifold)
    const exchange = await CawgSignoff.start(bifold.context, { invitationUrl: forBifold.invitationUrl })
    assert.equal(exchange.requester, requester.host)
    assert.equal((await exchange.approve()).status, 'signed')
    assert.deepEqual([...(await bifoldSigner).emails], [emails.bifold])

    const forOpen = await requester.ask()
    const openSigner = requester.see(forOpen)
    const { id, shown } = await openWalletStarts(forOpen.invitationUrl)
    assert.deepEqual(shown.requester, { state: 'verified', host: requester.host })
    assert.equal(shown.request.purpose, exchange.request.purpose)
    assert.deepEqual(shown.request.assertions, exchange.request.assertions)
    await open.run(`approve ${id}`)
    await signoff(id, 'signed')
    assert.deepEqual([...(await openSigner).emails], [emails.open])
  })

  test('Open Wallet declines, and the service hears it', async () => {
    const asked = await requester.ask()
    const seen = assert.rejects(requester.see(asked), SignoffDeclined)
    const { id } = await openWalletStarts(asked.invitationUrl)
    await open.run(`decline-signoff ${id} not mine`)
    await seen
  })

  test('neither takes an identity assertion that is not what it signed', async () => {
    const forBifold = await requester.ask()
    const forged = requester.see(forBifold, { forge: true })
    const exchange = await CawgSignoff.start(bifold.context, { invitationUrl: forBifold.invitationUrl })
    await assert.rejects(exchange.approve(), { code: SignoffProblem.assertionMismatch })
    await forged

    const forOpen = await requester.ask()
    const forgedToo = requester.see(forOpen, { forge: true })
    const { id } = await openWalletStarts(forOpen.invitationUrl)
    await open.run(`approve ${id}`)
    await signoff(id, 'unconfirmed')
    await forgedToo
  })
})

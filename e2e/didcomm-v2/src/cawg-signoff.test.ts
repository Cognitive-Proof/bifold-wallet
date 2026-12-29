// CAWG Sign-off 1.0: Bifold wallets (getAgentModules with DIDComm v2, behind a Coordinate Mediation 2.0 mediator)
// against did-com-o-tron, in four modes. Each wallet first gets a CAWG certificate from ca-example-cawg (CAWG
// Certificate Enrollment), which issues under did-com-o-tron's test root.
//
// - direct: the person signs off on an uploaded image, with and without consent; consent for another email is
//   refused; declining signs nothing.
// - delegate (flow 2): the person grants did-com-o-tron a delegation; assets are signed under it (notices, also after
//   the app restarts); the person revokes it; a second grant is revoked from did-com-o-tron's side.
// - accept and delegated (flow 3): the person grants a second wallet, which accepts the delegation before anything can
//   be signed under it; that agent signs under it and gives consent within it; a wallet without the agent's key
//   refuses both.
//
// Needs did-com-o-tron (`cargo run -p api`, http://127.0.0.1:8080 or DCT_ORIGIN) with a CRL of its root that is less
// than a day old (pki/cawg-root.crl or CAWG_CRL_PATH), and the CA issuing under
// did-com-o-tron's root (in ca-example-cawg, `CA_CERT=…/did-com-o-tron/pki/cawg-root.pem CA_KEY=…/cawg-root.key
// cargo run`, http://localhost:4011 or CA_ORIGIN). Skipped otherwise. The image is did-com-o-tron's
// fixtures/sample.jpg (a sibling checkout, or DCT_FIXTURE).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  type CawgCertificate,
  CawgSignoff,
  CertEnrollment,
  findGrant,
  findGrants,
  findSignedAssets,
  revokeGrant,
  SIGNOFF_GRANT_CHANGED_EVENT,
  SignoffError,
  type SignoffGrantChangedEvent,
  SignoffProblem,
  verifyProofs,
} from '@cognitive-proof/credo-cawg'
import {
  type Mediator,
  mediatorInvitationUrl,
  newWalletSecret,
  startMediator,
  startWallet,
  type Wallet,
} from './support/agents'
import { SharedIndyRegistry } from './support/registry'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

const DCT = (process.env.DCT_ORIGIN ?? 'http://127.0.0.1:8080').replace(/\/$/, '')
const CA = process.env.CA_ORIGIN ?? 'http://localhost:4011'
const FIXTURE =
  process.env.DCT_FIXTURE ??
  resolve(dirname(fileURLToPath(import.meta.url)), '../../../../did-com-o-tron/fixtures/sample.jpg')
const SHOOT = 'urn:example:production:bifold-shoot'

async function call(origin: string, path: string, init: RequestInit & { json?: unknown } = {}) {
  const { json, ...rest } = init
  return fetch(`${origin}${path}`, {
    ...rest,
    ...(json !== undefined
      ? { method: rest.method ?? 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }
      : {}),
  })
}

async function ok<T = Json>(origin: string, path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const res = await call(origin, path, init)
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}

const dct = <T = Json>(path: string, json?: unknown) => ok<T>(DCT, path, json === undefined ? {} : { json })

/** Uploads the fixture image to did-com-o-tron; returns the session id. */
async function upload() {
  const form = new FormData()
  form.append('file', new Blob([readFileSync(FIXTURE)], { type: 'image/jpeg' }), 'asset.jpg')
  const { session_id } = await ok<{ session_id: string }>(DCT, '/api/sessions', { method: 'POST', body: form })
  return session_id
}

const sha256 = async (session: string) => {
  const res = await call(DCT, `/api/sessions/${session}/asset`)
  return createHash('sha256')
    .update(new Uint8Array(await res.arrayBuffer()))
    .digest('base64url')
}

/** The newest code the CA emailed to `email` (its outbox stands in for email). */
async function emailedCode(email: string): Promise<string> {
  for (let n = 0; n < 40; n++) {
    const outbox = await ok<{ to: string; body: string }[]>(CA, '/api/outbox')
    const code = outbox.filter((e) => e.to === email).map((e) => /\b(\d{6})\b/.exec(e.body)?.[1])[0]
    if (code) return code
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`no code emailed to ${email}`)
}

/** Gets `wallet` a certificate for `email` from the CA. */
async function enroll(wallet: Wallet, email: string, root: string): Promise<CawgCertificate> {
  const { url } = await ok<{ url: string }>(CA, '/api/invitations', { json: null })
  const { enrollment } = await CertEnrollment.start(wallet.context, {
    invitationUrl: url,
    email,
    acceptedRoots: [root],
    trustedCas: [`did:web:${encodeURIComponent(new URL(CA).host)}`],
  })
  try {
    const issued = await enrollment.submitCode(await emailedCode(email), { matchesEmail: true })
    assert.equal(issued.step, 'issued')
    return (issued as { certificate: CawgCertificate }).certificate
  } finally {
    await enrollment.close()
  }
}

/** The next grant change of `kind` for `grantId` on `wallet`. */
function grantChange(wallet: Wallet, kind: 'notice' | 'revoked', grantId: string, ms = 30_000) {
  return new Promise<SignoffGrantChangedEvent['payload']['grant']>((resolve, reject) => {
    const timer = setTimeout(() => {
      wallet.events.off(SIGNOFF_GRANT_CHANGED_EVENT, listener)
      reject(new Error(`no ${kind} for ${grantId} in ${ms / 1000} s`))
    }, ms)
    const listener = ({ payload }: SignoffGrantChangedEvent) => {
      if (payload.change !== kind || payload.grant.grantId !== grantId) return
      clearTimeout(timer)
      wallet.events.off(SIGNOFF_GRANT_CHANGED_EVENT, listener)
      resolve(payload.grant)
    }
    wallet.events.on<SignoffGrantChangedEvent>(SIGNOFF_GRANT_CHANGED_EVENT, listener)
  })
}

const signers = async (wallet: Wallet, vc: Json) =>
  (await verifyProofs(wallet.context, vc)).map((p) => (p.valid ? p.signer : `invalid:${p.signer}`))

const reachable = (url: string) =>
  fetch(url).then(
    (r) => r.ok,
    () => false
  )
const running = (await reachable(`${DCT}/api/grants`)) && (await reachable(`${CA}/api/ca`))

describe(
  'CAWG Sign-off with did-com-o-tron',
  { skip: running ? false : `needs did-com-o-tron at ${DCT} and the CA at ${CA}` },
  () => {
    let mediator: Mediator
    let principal: Wallet
    let agent: Wallet
    let imposter: Wallet
    let principalCert: CawgCertificate
    let agentCert: CawgCertificate
    const stamp = Date.now()
    const principalEmail = `bifold-principal-${stamp}@example.com`

    before(async () => {
      const { root_fingerprint: root } = await ok<{ root_fingerprint: string }>(CA, '/api/ca')
      mediator = await startMediator(['v1', 'v2'])
      const wallet = async () =>
        startWallet({
          walletSecret: newWalletSecret(),
          mediatorInvitationUrl: await mediatorInvitationUrl(mediator, 'v2'),
          enableDidCommV2: true,
          registry: new SharedIndyRegistry(),
        })
      ;[principal, agent, imposter] = [await wallet(), await wallet(), await wallet()]
      principalCert = await enroll(principal, principalEmail, root)
      agentCert = await enroll(agent, `bifold-agent-${stamp}@example.com`, root)
      await enroll(imposter, `bifold-imposter-${stamp}@example.com`, root)
    })

    after(async () => {
      await Promise.all([principal?.shutdown(), agent?.shutdown(), imposter?.shutdown()])
      await mediator?.shutdown()
    })

    /** Uploads an image, asks `wallet` to sign off on it, and returns the started exchange. */
    async function signoff(wallet: Wallet, options: Json = {}) {
      const session = await upload()
      const { invitation_url } = await dct<{ invitation_url: string }>(`/api/sessions/${session}/signoff`, options)
      return { session, exchange: await CawgSignoff.start(wallet.context, { invitationUrl: invitation_url }) }
    }

    /** did-com-o-tron asks `wallet` for a delegation; returns the started exchange. */
    async function delegate(wallet: Wallet, form: Json) {
      const view = await dct<{ invitation: { invitation_url: string } }>('/api/grants', form)
      return CawgSignoff.start(wallet.context, { invitationUrl: view.invitation.invitation_url })
    }

    describe('direct', () => {
      test('the person signs off: the request is shown in full, and the asset is signed with their certificate', async () => {
        const { session, exchange } = await signoff(principal)
        assert.equal(exchange.mode, 'direct')
        assert.equal(exchange.certificate.serial, principalCert.serial)
        const request = exchange.request
        assert.ok(request.purpose && request.requesterDid, 'purpose and requester')
        assert.ok(request.thumbnail?.base64, 'a thumbnail')
        assert.ok(request.assertions.length > 0, 'the assertions to sign')

        const outcome = await exchange.approve()
        assert.equal(outcome.status, 'signed')
        const view = await dct(`/api/sessions/${session}`)
        assert.equal(view.inspection?.validation_state, 'Trusted', JSON.stringify(view.inspection))
        assert.equal(view.inspection?.identities?.[0]?.emails?.[0], principalEmail)

        // The wallet confirmed the identity assertion did-com-o-tron returned in ack, and kept a record of it.
        if (outcome.status !== 'signed') return
        assert.equal(outcome.signed.identityLabel, 'cawg.identity')
        assert.equal(outcome.signed.manifestLabel, view.inspection?.active_manifest)
        assert.deepEqual(outcome.signed.roles, request.role)
        assert.ok(outcome.signed.referenced.includes('c2pa.hash.data'), 'the hard binding is covered')
        const kept = await findSignedAssets(principal.context)
        assert.equal(kept.find((s) => s.requestId === request.id)?.email, principalEmail)
      })

      test('with consent: the wallet checks the agreement and cosigns the consent', async () => {
        const { session, exchange } = await signoff(principal, {
          consent: {
            template: 'editorial-release',
            subject_email: principalEmail,
            public: { territory: 'GB', permittedUses: ['editorial', 'archival'] },
            private: { fee: '750.00', engagement: 'Portrait session' },
          },
        })
        assert.ok(exchange.request.consent, 'the consent credential')
        assert.ok(exchange.request.agreement, 'the private agreement')
        assert.equal((await exchange.approve()).status, 'signed')
        const view = await dct(`/api/sessions/${session}`)
        assert.equal(view.consent?.valid, true, JSON.stringify(view.consent))
      })

      test('consent for another email is refused with email-mismatch', async () => {
        await assert.rejects(
          signoff(principal, {
            consent: {
              template: 'editorial-release',
              subject_email: 'someone-else@example.com',
              public: { permittedUses: ['editorial'] },
              private: { fee: '1.00' },
            },
          }),
          (error: unknown) => {
            assert.ok(error instanceof SignoffError, String(error))
            assert.equal(error.code, SignoffProblem.emailMismatch)
            assert.equal(error.refused, true)
            return true
          }
        )
      })

      test('declining signs nothing', async () => {
        const { session, exchange } = await signoff(principal)
        assert.equal((await exchange.decline()).status, 'declined')
        await new Promise((r) => setTimeout(r, 500))
        const view = await dct(`/api/sessions/${session}`)
        assert.ok(!view.inspection?.identities?.length, 'no identity assertion')
      })
    })

    describe('delegate (flow 2)', () => {
      test('the person grants did-com-o-tron, sees each signing, and revokes the grant', async () => {
        const exchange = await delegate(principal, { production: SHOOT, uses: ['editorial', 'social'], days: 30 })
        assert.equal(exchange.mode, 'delegate')
        assert.deepEqual(exchange.request.delegationRequest?.scope.uses, ['editorial', 'social'])
        const outcome = await exchange.approve()
        assert.equal(outcome.status, 'granted')
        if (outcome.status !== 'granted') return
        const { grant } = outcome
        assert.equal(grant.credential.issuer, principalCert.didKey)
        assert.equal((grant.credential.credentialSubject as Json).principal, `mailto:${principalEmail}`)
        const proofSigners = await signers(principal, grant.credential)
        assert.equal(proofSigners.length, 2, 'the person’s proof, then did-com-o-tron’s agent')
        assert.equal(proofSigners[0], principalCert.didKey)
        assert.ok(await findGrant(principal.context, grant.grantId), 'the wallet keeps the grant')

        // An asset signed under the grant: the wallet records the notice
        const session = await upload()
        const notice = grantChange(principal, 'notice', grant.grantId)
        const signed = await dct(`/api/sessions/${session}/sign-under-grant`, {
          grant_id: grant.grantId,
          production: SHOOT,
          uses: ['editorial'],
          roles: ['cawg.creator'],
        })
        assert.equal(signed.delegation?.valid, true, JSON.stringify(signed.delegation))
        const noticed = await notice
        assert.equal(noticed.notices.at(-1)?.manifestLabel, signed.inspection?.active_manifest)
        assert.equal(noticed.notices.at(-1)?.assetSha256, await sha256(session))

        // Signed while the app was closed: the notice arrives when it starts again
        await principal.shutdown()
        const later = await upload()
        await dct(`/api/sessions/${later}/sign-under-grant`, {
          grant_id: grant.grantId,
          production: SHOOT,
          uses: ['social'],
          roles: ['cawg.creator'],
        })
        const pending = (await dct(`/api/grants/${grant.grantId}`)).grant.pending_notices
        assert.equal(pending.length, 1, 'did-com-o-tron queued the notice while the wallet was closed')
        const queued = grantChange(principal, 'notice', grant.grantId)
        await principal.initialize()
        assert.equal((await queued).notices.length, 2, 'the queued notice was delivered after the restart')

        // The person revokes it
        const revoked = await revokeGrant(principal.context, grant.grantId, 'changed my mind')
        assert.equal(revoked.status, 'revoked')
        assert.equal(revoked.revokedBy, 'wallet')
        const detail = await dct(`/api/grants/${grant.grantId}`)
        assert.equal(detail.grant.status, 'revoked')
        assert.equal(detail.grant.revoked_by, 'principal')
        const refused = await call(DCT, `/api/sessions/${await upload()}/sign-under-grant`, {
          json: { grant_id: grant.grantId, production: SHOOT, uses: ['editorial'] },
        })
        assert.equal(refused.status, 403)
      })

      test('a grant did-com-o-tron revokes is marked revoked in the wallet', async () => {
        const outcome = await (await delegate(principal, { production: SHOOT, uses: ['editorial'], days: 7 })).approve()
        assert.equal(outcome.status, 'granted')
        if (outcome.status !== 'granted') return
        const revoked = grantChange(principal, 'revoked', outcome.grant.grantId)
        await dct(`/api/grants/${outcome.grant.grantId}/revoke`, { reason: 'shoot cancelled' })
        const grant = await revoked
        assert.equal(grant.status, 'revoked')
        assert.equal(grant.revokedBy, 'requester')
        assert.equal(grant.revokedReason, 'shoot cancelled')
        assert.ok(
          (await findGrants(principal.context)).some((g) => g.grantId === grant.grantId && g.status === 'revoked')
        )
      })
    })

    describe('delegated (flow 3)', () => {
      let grantId: string

      /** The person approves a delegation to the agent's key; it then waits for the agent, whom `request` invites. */
      async function grantToAgent() {
        const form = { agent: agentCert.didKey, production: SHOOT, uses: ['editorial', 'archival'], days: 30 }
        const { request_id, invitation } = await dct('/api/grants', form)
        const exchange = await CawgSignoff.start(principal.context, { invitationUrl: invitation.invitation_url })
        const granted = exchange.approve()
        granted.catch(() => {}) // Seen by whoever awaits it, maybe later
        for (let n = 0; n < 100; n++) {
          const request = await dct(`/api/grant-requests/${request_id}`)
          if (request.status === 'accepting') return { granted, request }
          assert.notEqual(request.status, 'failed', JSON.stringify(request))
          await new Promise((r) => setTimeout(r, 100))
        }
        throw new Error('did-com-o-tron never invited the agent')
      }

      before(async () => {
        const { granted, request } = await grantToAgent()
        const early = signoff(agent, {
          delegated: { grant_id: request.grant_id, production: SHOOT, uses: ['editorial'] },
        })
        await assert.rejects(early, /\/signoff: 4\d\d/, 'nobody signs under it before the agent accepts')

        const invitationUrl = request.agent_invitation.invitation_url
        const accepting = await CawgSignoff.start(agent.context, { invitationUrl })
        assert.equal(accepting.mode, 'accept')
        assert.equal((await accepting.approve()).status, 'accepted')

        const outcome = await granted
        assert.equal(outcome.status, 'granted')
        if (outcome.status !== 'granted') return
        grantId = outcome.grant.grantId
        assert.equal((outcome.grant.credential.credentialSubject as Json).id, agentCert.didKey)
        assert.deepEqual(await signers(principal, outcome.grant.credential), [principalCert.didKey, agentCert.didKey])
      })

      const delegated = (uses: string[], extra: Json = {}) => ({
        delegated: { grant_id: grantId, production: SHOOT, uses },
        ...extra,
      })

      test('the agent signs under the grant, twice, with the delegation as it accepted it', async () => {
        for (const round of [1, 2]) {
          const notice = grantChange(principal, 'notice', grantId)
          const { session, exchange } = await signoff(agent, delegated(['editorial']))
          assert.equal(exchange.mode, 'delegated')
          assert.equal(exchange.certificate.didKey, agentCert.didKey)
          const outcome = await exchange.approve()
          assert.equal(outcome.status, 'signed', `round ${round}`)
          assert.equal(outcome.status === 'signed' && outcome.grantId, grantId)
          assert.equal(outcome.status === 'signed' && outcome.signed.principal, `mailto:${principalEmail}`)
          assert.ok(outcome.status === 'signed' && outcome.signed.referenced.includes('cawg.delegation'))
          const view = await dct(`/api/sessions/${session}`)
          assert.equal(view.inspection?.validation_state, 'Trusted')
          assert.equal(view.delegation?.valid, true, JSON.stringify(view.delegation))
          assert.equal(view.inspection?.identities?.[0]?.emails?.[0], agentCert.email)
          const noticed = await notice
          assert.equal(noticed.notices.at(-1)?.agent, agentCert.didKey, 'the person was told the agent signed')
          const stored = await signers(principal, (await dct(`/api/grants/${grantId}`)).grant.credential)
          assert.deepEqual(stored, [principalCert.didKey, agentCert.didKey], 'the agent’s proof is still there once')
        }
      })

      test('the agent gives consent within the grant', async () => {
        const notice = grantChange(principal, 'notice', grantId)
        const { session, exchange } = await signoff(
          agent,
          delegated(['editorial'], {
            consent: {
              template: 'editorial-release',
              subject_email: principalEmail,
              public: { permittedUses: ['editorial'], territory: 'GB' },
              private: { fee: '300.00' },
            },
          })
        )
        assert.ok(exchange.request.consent)
        assert.equal((await exchange.approve()).status, 'signed')
        const view = await dct(`/api/sessions/${session}`)
        assert.equal(view.consent?.valid, true, JSON.stringify(view.consent))
        assert.equal(view.delegation?.valid, true)
        await notice
      })

      test('a wallet without the agent’s key can’t accept the delegation', async () => {
        const { granted, request } = await grantToAgent()
        const invitationUrl = request.agent_invitation.invitation_url
        await assert.rejects(CawgSignoff.start(imposter.context, { invitationUrl }), (error: unknown) => {
          assert.ok(error instanceof SignoffError, String(error))
          assert.equal(error.code, SignoffProblem.delegationInvalid)
          assert.equal(error.refused, true)
          return true
        })
        await assert.rejects(granted, SignoffError, 'the person hears that nothing came of it')
      })

      test('a wallet without the agent’s key refuses', async () => {
        await assert.rejects(signoff(imposter, delegated(['editorial'])), (error: unknown) => {
          assert.ok(error instanceof SignoffError, String(error))
          assert.equal(error.code, SignoffProblem.delegationInvalid)
          assert.equal(error.refused, true)
          return true
        })
      })
    })
  }
)

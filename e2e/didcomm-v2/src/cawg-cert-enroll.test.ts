// CAWG Certificate Enrollment 1.0: the Bifold wallet (getAgentModules with DIDComm v2, behind a Coordinate
// Mediation 2.0 mediator) gets certificates from ca-example-cawg, the NotSSL Example CA. The person's side (the
// website, the emailed codes) goes through the CA's HTTP API.
//
// Needs the CA running: in ca-example-cawg, `cargo run` (http://localhost:4011, or CA_ORIGIN). Skipped otherwise.
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'

import {
  CertEnrollError,
  CertEnrollment,
  CertEnrollProblem,
  findCawgCertificates,
  keyFingerprint,
  revokeCertificate,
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

const CA = process.env.CA_ORIGIN ?? 'http://localhost:4011'
const CA_HOST = new URL(CA).host
const CA_DID = `did:web:${encodeURIComponent(CA_HOST)}`

async function api<T = Record<string, unknown>>(path: string, json?: unknown): Promise<T> {
  const res = await fetch(`${CA}${path}`, {
    method: json === undefined ? 'GET' : 'POST',
    ...(json !== undefined && json !== null
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) }
      : {}),
  })
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`)
  return (await res.json()) as T
}

const post = <T = Record<string, unknown>>(path: string, json: unknown = null) => api<T>(path, json)

/** The newest code emailed to `email` (the CA's outbox stands in for email). */
async function emailedCode(email: string): Promise<string> {
  for (let n = 0; n < 40; n++) {
    const outbox = await api<{ to: string; body: string }[]>('/api/outbox')
    const code = outbox.filter((e) => e.to === email).map((e) => /\b(\d{6})\b/.exec(e.body)?.[1])[0]
    if (code) return code
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`no code emailed to ${email}`)
}

const caRunning = await fetch(`${CA}/api/ca`).then(
  (r) => r.ok,
  () => false
)

describe('CAWG certificate enrollment with ca-example-cawg', { skip: caRunning ? false : `no CA at ${CA}` }, () => {
  let mediator: Mediator
  let wallet: Wallet
  let root: string

  before(async () => {
    ;({ root_fingerprint: root } = await api<{ root_fingerprint: string }>('/api/ca'))
    mediator = await startMediator(['v1', 'v2'])
    wallet = await startWallet({
      walletSecret: newWalletSecret(),
      mediatorInvitationUrl: await mediatorInvitationUrl(mediator, 'v2'),
      enableDidCommV2: true,
      registry: new SharedIndyRegistry(),
    })
    // As Bifold does after the app is locked or the mediator changes (restartExistingAgent): the same agent is
    // initialized again, which must not register the module's handlers twice
    await wallet.shutdown()
    await wallet.initialize()
  })

  after(async () => {
    await wallet?.shutdown()
    await mediator?.shutdown()
  })

  const newEmail = (flow: string) => `bifold-${flow}-${Date.now()}@example.com`

  test('email code: a wrong code may be retried, then the certificate is checked, acked and stored', async () => {
    const email = newEmail('code')
    const { url } = await post<{ url: string }>('/api/invitations')
    const { enrollment, step } = await CertEnrollment.start(wallet.context, {
      invitationUrl: url,
      email,
      acceptedRoots: [root],
    })
    try {
      const { fingerprint } = enrollment
      assert.deepEqual(step, { step: 'approve-ca', ca: CA_HOST, caDid: CA_DID, fingerprint })
      assert.deepEqual(await enrollment.approveCa(), { step: 'code', ca: CA_HOST, fingerprint, sentTo: email })
      const code = await emailedCode(email)
      const mail = (await api<{ to: string; body: string }[]>('/api/outbox')).find((e) => e.to === email)!.body
      assert.ok(mail.includes(CA_HOST) && mail.includes(fingerprint), 'the email names the CA and the fingerprint')

      const retry = await enrollment.submitCode(code === '000000' ? '111111' : '000000', { matchesEmail: true })
      assert.equal(retry.step, 'code')
      assert.ok(retry.step === 'code' && retry.retry, 'the CA says why the code was refused')

      const issued = await enrollment.submitCode(code, { matchesEmail: true })
      assert.equal(issued.step, 'issued')
      if (issued.step !== 'issued') return
      assert.equal(issued.certificate.email, email)
      assert.equal(issued.certificate.method, 'email-code')
      assert.equal(issued.certificate.rootFingerprint, root)
      assert.equal(issued.certificate.didKey, enrollment.didKey)

      const stored = await findCawgCertificates(wallet.context)
      assert.ok(
        stored.some((c) => c.serial === issued.certificate.serial),
        'the wallet keeps the certificate'
      )
      const listed = await api<{ serial: string; status?: string }[]>('/api/certificates')
      assert.ok(
        listed.some((c) => c.serial === issued.certificate.serial),
        'the CA lists it'
      )
    } finally {
      await enrollment.close()
    }
  })

  test('web enrollment: the fingerprint matches the website and, once confirmed there, the certificate comes', async () => {
    const email = newEmail('web')
    const { id } = await post<{ id: string }>('/api/enrollments', { email })
    await post(`/api/enrollments/${id}/code`, { code: await emailedCode(email) })
    const { url } = await post<{ url: string }>(`/api/enrollments/${id}/invitation`)

    const { enrollment, step } = await CertEnrollment.start(wallet.context, {
      invitationUrl: url,
      email,
      acceptedRoots: [root],
      trustedCas: [CA_DID],
    })
    try {
      assert.equal(step.step, 'confirm')
      if (step.step !== 'confirm') return
      assert.equal(step.fingerprint, keyFingerprint(enrollment.didKey))
      // The wallet's answer may still be on its way
      let page = { step: '', fingerprint: '' }
      for (let n = 0; n < 40 && page.step !== 'confirm'; n++) {
        if (n) await new Promise((r) => setTimeout(r, 100))
        page = await api<{ step: string; fingerprint: string }>(`/api/enrollments/${id}`)
      }
      assert.equal(page.step, 'confirm')
      assert.equal(page.fingerprint, step.fingerprint, 'the website shows the same fingerprint')

      const waiting = enrollment.waitForIssue()
      await post(`/api/enrollments/${id}/confirm`, { fingerprint: step.fingerprint })
      const issued = await waiting
      assert.equal(issued.step, 'issued')
      assert.equal(issued.step === 'issued' && issued.certificate.method, 'enrollment')

      await new Promise((r) => setTimeout(r, 300))
      assert.equal((await api<{ step: string }>(`/api/enrollments/${id}`)).step, 'issued')
    } finally {
      await enrollment.close()
    }
  })

  test('a certificate is renewed with a new key, and then each is revoked by its own', async () => {
    const email = newEmail('renew')
    const invite = async () => (await post<{ url: string }>('/api/invitations')).url
    const options = { email, acceptedRoots: [root], trustedCas: [CA_DID] }
    const first = await CertEnrollment.start(wallet.context, { ...options, invitationUrl: await invite() })
    const issued = await first.enrollment.submitCode(await emailedCode(email), { matchesEmail: true })
    await first.enrollment.close()
    assert.ok(issued.step === 'issued')
    const old = issued.certificate
    // The CA renews a certificate once it has the wallet's ack for it
    await new Promise((r) => setTimeout(r, 300))

    const again = await CertEnrollment.start(wallet.context, { ...options, invitationUrl: await invite(), renews: old })
    await again.enrollment.close()
    assert.ok(again.step.step === 'issued', `the CA asks for nothing more, not: ${again.step.step}`)
    const renewed = again.step.certificate
    assert.equal(renewed.method, 'renewal')
    assert.equal(renewed.renews, old.serial)
    assert.notEqual(renewed.didKey, old.didKey)

    const isRevoked = async (serial: string) => {
      const listed = await api<{ serial: string }[]>('/api/certificates')
      return /"revoked[^"]*":(?!null|false)/i.test(JSON.stringify(listed.find((c) => c.serial === serial)))
    }
    assert.equal(await isRevoked(old.serial), false, 'renewing does not revoke the old certificate')
    const { revoked } = await revokeCertificate(wallet.context, old, { invitationUrl: await invite(), reason: 'superseded' })
    assert.equal(revoked?.by, 'wallet')
    assert.equal(await isRevoked(old.serial), true)
    assert.equal(await isRevoked(renewed.serial), false)
    await revokeCertificate(wallet.context, renewed, { invitationUrl: await invite() })
    assert.equal(await isRevoked(renewed.serial), true)
    const kept = (await findCawgCertificates(wallet.context)).filter((c) => c.email === email)
    assert.ok(kept.length === 2 && kept.every((c) => c.revoked), 'the wallet knows that both are revoked')
  })

  test('a certificate from a root the wallet does not trust is refused, and the CA revokes it', async () => {
    const email = newEmail('untrusted')
    const { url } = await post<{ url: string }>('/api/invitations')
    const { enrollment } = await CertEnrollment.start(wallet.context, {
      invitationUrl: url,
      email,
      acceptedRoots: ['not-this-root'],
      trustedCas: [CA_DID],
    })
    try {
      await assert.rejects(enrollment.submitCode(await emailedCode(email), { matchesEmail: true }), (error: unknown) => {
        assert.ok(error instanceof CertEnrollError)
        assert.equal(error.code, CertEnrollProblem.chainMismatch)
        return true
      })
      assert.ok(!(await findCawgCertificates(wallet.context)).some((c) => c.email === email), 'nothing is stored')
      await new Promise((r) => setTimeout(r, 500))
      const listed =
        await api<{ email?: string; identifier?: string; status?: string; revoked?: unknown }[]>('/api/certificates')
      const issued = listed.find((c) => JSON.stringify(c).includes(email))
      assert.ok(issued, 'the CA issued it')
      assert.match(JSON.stringify(issued), /revoked/i, 'and revoked it')
    } finally {
      await enrollment.close()
    }
  })
})

// One certificate enrollment, as the screens drive it:
//
//   const { enrollment, step } = await CertEnrollment.start(agentContext, { invitationUrl, email, acceptedRoots })
//   step.step === 'code'     → ask for the emailed code, then enrollment.submitCode(code) → the next step
//   step.step === 'confirm'  → show step.fingerprint big; enrollment.waitForIssue() → issued, once the person
//                              confirmed it on the CA's website
//   step.step === 'issued'   → step.certificate is checked, acked and stored
//
// Spec: CAWG Certificate Enrollment 1.0. The CA's integration brief: ca-example-cawg/docs/wallet-integration.md.
// No React Native imports here (see protocol.ts).
import { type AgentContext, DidKey, Kms, TypedArrayEncoder, X509Api } from '@credo-ts/core'
import {
  type DidCommConnectionRecord,
  DidCommConnectionsApi,
  DidCommOutOfBandApi,
  type DidCommOutOfBandRecord,
} from '@credo-ts/didcomm'

import { type CertEnrollIssueMessage, CertEnrollModule, type CertEnrollReceived } from './CertEnrollModule'
import { type CawgCertificate, CertificateChainError, checkIssuedChain, saveCawgCertificate } from './certificates'
import {
  attachProof,
  CERT_ENROLL_GOAL_CODE,
  CERT_ENROLL_TYPES,
  CertEnrollProblem,
  keyFingerprint,
  PROBLEM_REPORT_TYPE,
  type ProofSigner,
} from './protocol'

/** How long to wait for the CA to answer a message. */
export const CERT_ENROLL_REPLY_MS = 60_000
/** How long to wait for the person to confirm the fingerprint on the website. */
export const CERT_ENROLL_CONFIRM_MS = 15 * 60_000

export type CertEnrollStep =
  /** Ask for the code emailed to `sentTo`; `retry` says why the last one was refused. */
  | { step: 'code'; sentTo: string; retry?: string }
  /** Show `fingerprint`: the person compares it with the CA's website and confirms there. */
  | { step: 'confirm'; fingerprint: string }
  | { step: 'issued'; certificate: CawgCertificate }

export interface CertEnrollOptions {
  invitationUrl: string
  /** For a web enrollment, the email verified on the CA's website. */
  email: string
  /** base64url(SHA-256(DER)) of the CA roots the wallet trusts. */
  acceptedRoots: string[]
}

/** The CA refused (its problem report), or the wallet refused the certificate. Show `message` to the person. */
export class CertEnrollError extends Error {
  public constructor(
    message: string,
    public readonly code?: string
  ) {
    super(message)
  }
}

export const isCertEnrollInvitation = (goalCode?: string) => goalCode === CERT_ENROLL_GOAL_CODE

export class CertEnrollment {
  private method = ''
  private finished = false

  private constructor(
    private readonly agentContext: AgentContext,
    private readonly options: CertEnrollOptions,
    private readonly outOfBandRecord: DidCommOutOfBandRecord,
    private readonly connection: DidCommConnectionRecord,
    private readonly key: { keyId: string; publicJwk: Kms.PublicJwk; didKey: string },
    private readonly threadId: string,
    private readonly nonce: string
  ) {}

  private get module() {
    return this.agentContext.dependencyManager.resolve(CertEnrollModule)
  }

  /** The key being certified, as a did:key. */
  public get didKey() {
    return this.key.didKey
  }

  /** Accepts the invitation, makes a new Ed25519 key, sends the request with its CSR, and returns what the CA's
   *  challenge asks for. */
  public static async start(
    agentContext: AgentContext,
    options: CertEnrollOptions
  ): Promise<{ enrollment: CertEnrollment; step: CertEnrollStep }> {
    const deps = agentContext.dependencyManager
    const email = options.email.trim()
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new CertEnrollError(`${options.email} is not an email address`)

    const { outOfBandRecord, connectionRecord } = await deps
      .resolve(DidCommOutOfBandApi)
      .receiveInvitationFromUrl(options.invitationUrl, { label: 'Wallet' })
    const invitation = outOfBandRecord.outOfBandInvitation
    if (!isCertEnrollInvitation(invitation.goalCode)) {
      throw new CertEnrollError('This invitation is not for certificate enrollment')
    }
    if (!connectionRecord) throw new CertEnrollError('Could not connect to the certificate authority')

    // The key to certify: Ed25519, new for every enrollment (the CA certifies a key for one identity only)
    const kms = deps.resolve(Kms.KeyManagementApi)
    const created = await kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
    const publicJwk = Kms.PublicJwk.fromPublicJwk(created.publicJwk)
    publicJwk.keyId = created.keyId
    const key = { keyId: created.keyId, publicJwk, didKey: new DidKey(publicJwk).did }

    const csr = await deps
      .resolve(X509Api)
      .createCertificateSigningRequest({ subjectPublicKey: publicJwk, subject: { commonName: `mailto:${email}` } })

    const module = deps.resolve(CertEnrollModule)
    const request = await module.send(agentContext, connectionRecord, {
      type: CERT_ENROLL_TYPES.request,
      pthid: invitation.id,
      body: {
        profile: 'participant',
        identifier: `mailto:${email}`,
        key: key.didKey,
        // The CA uses `enrollment` for an invitation from its website, `email-code` for a public one
        proofing: ['enrollment', 'email-code'],
      },
      attachments: [
        {
          id: 'csr',
          media_type: 'application/pkcs10',
          data: { base64: TypedArrayEncoder.toBase64(csr.rawCertificateRequest) },
        },
      ],
    })

    const challenge = await module.next(connectionRecord.id, CERT_ENROLL_REPLY_MS)
    if (challenge.kind !== 'challenge') throw unexpected(challenge, 'a challenge')
    const enrollment = new CertEnrollment(
      agentContext,
      { ...options, email },
      outOfBandRecord,
      connectionRecord,
      key,
      request.id,
      challenge.message.nonce
    )
    enrollment.method = challenge.message.method

    if (enrollment.method === 'email-code') {
      return { enrollment, step: { step: 'code', sentTo: challenge.message.sent_to ?? email } }
    }
    if (enrollment.method === 'enrollment') {
      await enrollment.respond({})
      const status = await module.next(connectionRecord.id, CERT_ENROLL_REPLY_MS)
      if (status.kind !== 'status') throw unexpected(status, 'a fingerprint to confirm')
      const fingerprint = status.message.fingerprint ?? ''
      if (fingerprint !== keyFingerprint(key.didKey)) {
        throw new CertEnrollError(`The certificate authority shows ${fingerprint}, which is not this wallet's key`)
      }
      return { enrollment, step: { step: 'confirm', fingerprint } }
    }
    throw new CertEnrollError(`The certificate authority asked for ${enrollment.method}, which this wallet can't do`)
  }

  /** `email-code`: sends the code the person typed. */
  public async submitCode(code: string): Promise<CertEnrollStep> {
    await this.respond({ code: code.trim() })
    const next = await this.module.next(this.connection.id, CERT_ENROLL_REPLY_MS)
    if (next.kind === 'problem' && next.code === CertEnrollProblem.wrongCode) {
      return { step: 'code', sentTo: this.options.email, retry: next.comment || 'That code is not right' }
    }
    if (next.kind !== 'issue') throw unexpected(next, 'the certificate')
    return this.accept(next.message)
  }

  /** `enrollment`: waits for the person to confirm the fingerprint on the website, then for the certificate. */
  public async waitForIssue(): Promise<CertEnrollStep> {
    const next = await this.module.next(this.connection.id, CERT_ENROLL_CONFIRM_MS)
    if (next.kind !== 'issue') throw unexpected(next, 'the certificate')
    return this.accept(next.message)
  }

  /** Ends the exchange: removes the connection to the CA, and the key if no certificate was stored for it. */
  public async close() {
    const deps = this.agentContext.dependencyManager
    this.module.close(this.connection.id)
    await deps
      .resolve(DidCommConnectionsApi)
      .deleteById(this.connection.id)
      .catch(() => undefined)
    await deps
      .resolve(DidCommOutOfBandApi)
      .deleteById(this.outOfBandRecord.id)
      .catch(() => undefined)
    if (!this.finished) {
      await deps
        .resolve(Kms.KeyManagementApi)
        .deleteKey({ keyId: this.key.keyId })
        .catch(() => undefined)
    }
  }

  private signer(): ProofSigner {
    const kms = this.agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
    const fingerprint = this.key.didKey.slice('did:key:'.length)
    return {
      kid: `${this.key.didKey}#${fingerprint}`,
      sign: async (data) =>
        (
          await kms.sign({
            keyId: this.key.keyId,
            algorithm: 'EdDSA',
            data,
            expectedPublicJwk: this.key.publicJwk.toJson() as Kms.KmsJwkPublicAsymmetric,
          })
        ).signature,
    }
  }

  private respond(extra: Record<string, unknown>) {
    return this.module.send(
      this.agentContext,
      this.connection,
      { type: CERT_ENROLL_TYPES.response, thid: this.threadId, body: { nonce: this.nonce, ...extra } },
      (msg) => attachProof(msg, this.signer())
    )
  }

  /** Checks the issued chain; acks and stores it, or refuses it with a problem report. */
  private async accept(issue: CertEnrollIssueMessage): Promise<CertEnrollStep> {
    const chain = issue.attachment('chain')?.data.base64
    if (!chain) throw new CertEnrollError('The certificate authority sent no certificate')
    const chainPem = TypedArrayEncoder.toUtf8String(TypedArrayEncoder.fromBase64(chain))

    let rootFingerprint: string
    try {
      rootFingerprint = await checkIssuedChain(this.agentContext, chainPem, {
        publicJwk: this.key.publicJwk,
        email: this.options.email,
        acceptedRoots: this.options.acceptedRoots,
      })
    } catch (error) {
      if (!(error instanceof CertificateChainError)) throw error
      await this.module.send(this.agentContext, this.connection, {
        type: PROBLEM_REPORT_TYPE,
        pthid: this.threadId,
        body: { code: CertEnrollProblem.chainMismatch, comment: error.message },
      })
      throw new CertEnrollError(error.message, CertEnrollProblem.chainMismatch)
    }

    await this.module.send(this.agentContext, this.connection, {
      type: CERT_ENROLL_TYPES.ack,
      thid: this.threadId,
      body: { serial: issue.serial },
    })
    const certificate: CawgCertificate = {
      serial: issue.serial,
      chainPem,
      keyId: this.key.keyId,
      didKey: this.key.didKey,
      email: this.options.email,
      notAfter: issue.not_after,
      assurance: issue.assurance,
      method: this.method,
      rootFingerprint,
      issuedAt: new Date().toISOString(),
    }
    await saveCawgCertificate(this.agentContext, certificate)
    this.finished = true
    return { step: 'issued', certificate }
  }
}

function unexpected(received: CertEnrollReceived, expected: string) {
  if (received.kind === 'problem') return new CertEnrollError(received.comment || received.code, received.code)
  return new CertEnrollError(`The certificate authority sent ${received.kind} instead of ${expected}`)
}

// CAWG Certificate Enrollment 1.0: message types, problem codes, and the `proof` attachment.
//
// No React Native imports here: the end-to-end test (e2e/didcomm-v2) runs this module under Node against the CA.
import { Hasher, TypedArrayEncoder } from '@credo-ts/core'
import type { DidCommV2PlaintextMessage } from '@credo-ts/didcomm'

export const CERT_ENROLL_PIURI = 'https://cawg.io/protocols/cawg-cert-enroll/1.0'
export const CERT_ENROLL_TYPES = {
  request: `${CERT_ENROLL_PIURI}/request`,
  challenge: `${CERT_ENROLL_PIURI}/challenge`,
  response: `${CERT_ENROLL_PIURI}/response`,
  status: `${CERT_ENROLL_PIURI}/status`,
  issue: `${CERT_ENROLL_PIURI}/issue`,
  ack: `${CERT_ENROLL_PIURI}/ack`,
  revoke: `${CERT_ENROLL_PIURI}/revoke`,
} as const
export const CERT_ENROLL_GOAL_CODE = 'cawg.cert-enroll'
export const PROBLEM_REPORT_TYPE = 'https://didcomm.org/report-problem/2.0/problem-report'
export const PROOF_STATEMENT_TYPE = `${CERT_ENROLL_PIURI}/proof`
export const PROOF_ID = 'proof'
export const PRIOR_PROOF_ID = 'prior-proof'

export const CertEnrollProblem = {
  /** A wrong email code: the wallet may send another `response`. */
  wrongCode: 'e.m.msg.cawg-cert-enroll.proofing-failed',
  /** The wallet refuses the issued chain; the CA then revokes it. */
  chainMismatch: 'e.p.msg.cawg-cert-enroll.chain-mismatch',
} as const

/** The proofing methods. */
export type CertEnrollMethod = 'enrollment' | 'email-code' | 'did-web' | 'renewal'

/** The documentSigning extended key usage, which the issued certificate must have. */
export const EKU_DOCUMENT_SIGNING = '1.3.6.1.5.5.7.3.36'

/** RFC 8785 JSON Canonicalization Scheme for JSON values: object keys sorted by UTF-16 code units (JavaScript's
 *  default sort), everything else as `JSON.stringify` writes it (ECMAScript number and string serialization). */
export function jcs(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const text = JSON.stringify(value)
    if (text === undefined) throw new Error('JCS: value is not JSON')
    return text
  }
  if (Array.isArray(value)) return `[${value.map(jcs).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${jcs(v)}`).join(',')}}`
}

const utf8 = (text: string) => TypedArrayEncoder.fromUtf8String(text)
const b64url = (bytes: Uint8Array) => TypedArrayEncoder.toBase64Url(bytes)
const sha256 = (bytes: Uint8Array) => Hasher.hash(bytes, 'sha-256')

/** Signs bytes with the key being proved: EdDSA (Ed25519). */
export interface ProofSigner {
  /** The key's verification method, `did:key:z6Mk…#z6Mk…`. */
  kid: string
  sign: (data: Uint8Array) => Promise<Uint8Array>
}

/** What a proof signs: the message's addressing and the SHA-256 of JCS of its body and of every other attachment's
 *  data. Proof attachments are left out, so `proof` and `prior-proof` sign the same statement. */
export function proofStatement(msg: DidCommV2PlaintextMessage, statementType: string = PROOF_STATEMENT_TYPE) {
  const attachments: Record<string, string> = {}
  ;(msg.attachments ?? []).forEach((a, n) => {
    if (a.id === PROOF_ID || a.id === PRIOR_PROOF_ID) return
    attachments[a.id ?? `#${n}`] = b64url(sha256(utf8(jcs(a.data))))
  })
  return {
    type: statementType,
    message: { id: msg.id, type: msg.type, thid: msg.thid ?? null, from: msg.from ?? null, to: msg.to ?? null },
    body_sha256: b64url(sha256(utf8(jcs(msg.body ?? {})))),
    attachments_sha256: attachments,
  }
}

/** Adds a proof attachment (`proof`, or `prior-proof` for the old key in a renewal) to `msg`, whose addressing,
 *  body and other attachments must be final. The JWS is compact with a detached payload: EdDSA over JCS of the
 *  statement. `statementType` is the protocol's proof type (CAWG Sign-off has its own). */
export async function attachProof(
  msg: DidCommV2PlaintextMessage,
  signer: ProofSigner,
  id: typeof PROOF_ID | typeof PRIOR_PROOF_ID = PROOF_ID,
  statementType: string = PROOF_STATEMENT_TYPE
): Promise<DidCommV2PlaintextMessage> {
  if (!msg.from || !msg.to) throw new Error('set from and to before adding a proof')
  const statement = proofStatement(msg, statementType)
  const header = b64url(utf8(jcs({ alg: 'EdDSA', kid: signer.kid })))
  const signature = await signer.sign(utf8(`${header}.${b64url(utf8(jcs(statement)))}`))
  return {
    ...msg,
    attachments: [
      ...(msg.attachments ?? []).filter((a) => a.id !== id),
      { id, media_type: 'application/json', data: { json: statement, jws: `${header}..${b64url(signature)}` } },
    ],
  }
}

/** The 8 characters the CA shows for a key: those after `did:key:z6Mk` in its did:key. */
export const keyFingerprint = (didKey: string) => didKey.slice('did:key:z6Mk'.length, 'did:key:z6Mk'.length + 8)

/** Whether `url` is an out-of-band invitation with goal code `cawg.cert-enroll`, read from its `_oob` or `oob`
 *  parameter without Credo, so it is recognized even with DIDComm v2 off. */
export function isCertEnrollInvitationUrl(url: string): boolean {
  try {
    const params = new URL(url.trim()).searchParams
    const encoded = params.get('_oob') ?? params.get('oob')
    if (!encoded) return false
    // base64url or base64, padded or not
    const standard = encoded.replace(/-/g, '+').replace(/_/g, '/')
    const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4)
    const invitation = JSON.parse(TypedArrayEncoder.toUtf8String(TypedArrayEncoder.fromBase64(padded))) as {
      goal_code?: string
      body?: { goal_code?: string }
    }
    return (invitation.body?.goal_code ?? invitation.goal_code) === CERT_ENROLL_GOAL_CODE
  } catch {
    return false
  }
}

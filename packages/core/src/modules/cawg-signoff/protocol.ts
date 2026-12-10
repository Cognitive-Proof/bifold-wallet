// CAWG Sign-off 1.0 (DIDComm v2): message types, goal codes, problem codes and the shapes of a `request`.
//
// No React Native imports in this module: the end-to-end test (e2e/didcomm-v2) runs it under Node against
// did-com-o-tron.
import { TypedArrayEncoder } from '@credo-ts/core'

export const SIGNOFF_PIURI = 'https://cawg.io/protocols/cawg-signoff/1.0'
export const SIGNOFF_TYPES = {
  request: `${SIGNOFF_PIURI}/request`,
  consent: `${SIGNOFF_PIURI}/consent`,
  signRequest: `${SIGNOFF_PIURI}/sign-request`,
  signature: `${SIGNOFF_PIURI}/signature`,
  ack: `${SIGNOFF_PIURI}/ack`,
  decline: `${SIGNOFF_PIURI}/decline`,
  grant: `${SIGNOFF_PIURI}/grant`,
  notice: `${SIGNOFF_PIURI}/notice`,
  revoke: `${SIGNOFF_PIURI}/revoke`,
  withdraw: `${SIGNOFF_PIURI}/withdraw`,
} as const
/** The type of the statement a Sign-off `proof` attachment signs. */
export const SIGNOFF_PROOF_TYPE = `${SIGNOFF_PIURI}/proof`

/** Goal codes of did-com-o-tron's invitations: sign off on an asset (direct or delegated), or grant a delegation. */
export const SIGNOFF_GOAL_CODES = ['cawg.signoff', 'cawg.delegate'] as const

export const SignoffProblem = {
  expired: 'e.p.msg.cawg-signoff.expired',
  invalidChallenge: 'e.p.msg.cawg-signoff.invalid-challenge',
  untrustedCert: 'e.p.msg.cawg-signoff.untrusted-cert',
  keyBinding: 'e.p.msg.cawg-signoff.key-binding',
  emailMismatch: 'e.p.msg.cawg-signoff.email-mismatch',
  consentTampered: 'e.p.msg.cawg-signoff.consent-tampered',
  delegationInvalid: 'e.p.msg.cawg-signoff.delegation-invalid',
  delegationRevoked: 'e.p.msg.cawg-signoff.delegation-revoked',
  outOfScope: 'e.p.msg.cawg-signoff.out-of-scope',
  payloadMismatch: 'e.p.msg.cawg-signoff.payload-mismatch',
  /** The identity assertion returned in `ack` is not what the wallet signed. */
  assertionMismatch: 'e.p.msg.cawg-signoff.assertion-mismatch',
  unsupportedMode: 'e.p.msg.cawg-signoff.unsupported-mode',
  tooLarge: 'e.p.msg.cawg-signoff.too-large',
  timeout: 'e.p.msg.cawg-signoff.timeout',
} as const

export type SignoffMode = 'direct' | 'delegate' | 'delegated'

export const MAX_DELEGATION_DAYS = 31
export const MAX_THUMBNAIL_BYTES = 256 * 1024
export const DELEGATION_TYPE = 'CawgDelegationCredential'
export const DELEGATION_CONTEXT = 'https://cawg.io/delegation/v1'
export const DELEGATION_LABEL = 'cawg.delegation'
export const CONSENT_LABEL = 'cawg.consent'
export const DELEGATION_EVIDENCE = 'DelegationEvidence'

export type Json = Record<string, unknown>

export interface AssetInfo {
  format: string
  sha256: string
  thumbnail?: string
  active_manifest?: string
  title?: string
}

/** What a delegation allows: one domain and production, a set of uses. */
export interface Scope {
  domain: string
  production: string
  uses: string[]
}

/** `delegate`: what to grant. `delegated`: what the agent must hold. */
export interface DelegationRequest {
  agent: string
  principal?: string
  scope: Scope
  valid_from: string
  valid_until: string
  status: { statusListCredential: string; statusListIndex: string }
}

export interface AnnouncedAssertion {
  label: string
  summary: string
}

/** A `request` body, with the attachments the wallet uses. */
export interface SignoffRequest {
  id: string
  /** `pthid`: the invitation the request belongs to. */
  parentThreadId?: string
  /** `expires_time`, in ms since the epoch. */
  expiresAt?: number
  mode: string
  purpose: string
  requesterDid: string
  challenge: string
  asset?: AssetInfo
  assertions: AnnouncedAssertion[]
  role: string[]
  x509?: { accepted_roots?: string[]; alg?: string[] }
  /** `#consent` when a consent credential is attached. */
  consentRef?: string
  delegationRequest?: DelegationRequest
  thumbnail?: { mediaType: string; base64: string }
  consent?: Json
  agreement?: { salt: string; agreement: unknown }
  /** `delegated`: the delegation credential the agent signs under. */
  delegation?: Json
}

/** The goal code of the out-of-band invitation in `url` (its `_oob` or `oob` parameter), read without Credo. */
export function invitationGoalCode(url: string): string | undefined {
  try {
    const params = new URL(url.trim()).searchParams
    const encoded = params.get('_oob') ?? params.get('oob')
    if (!encoded) return undefined
    // base64url or base64, padded or not
    const standard = encoded.replace(/-/g, '+').replace(/_/g, '/')
    const padded = standard + '='.repeat((4 - (standard.length % 4)) % 4)
    const invitation = JSON.parse(TypedArrayEncoder.toUtf8String(TypedArrayEncoder.fromBase64(padded))) as {
      goal_code?: string
      body?: { goal_code?: string }
    }
    return invitation.body?.goal_code ?? invitation.goal_code
  } catch {
    return undefined
  }
}

/** Whether `url` is an invitation to a CAWG Sign-off exchange (sign off, or grant a delegation). */
export const isSignoffInvitationUrl = (url: string) =>
  (SIGNOFF_GOAL_CODES as readonly string[]).includes(invitationGoalCode(url) ?? '')

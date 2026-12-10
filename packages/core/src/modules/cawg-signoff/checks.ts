// The wallet's checks on a CAWG Sign-off `request`, before it shows it to the person, and the delegation credential
// it issues for a `delegate` request. Each refusal carries the problem code the wallet reports.
//
// No React Native imports here (see protocol.ts).
import { type AgentContext, utils } from '@credo-ts/core'

import { addProof, type DidKeySigner, isEd25519DidKey, privateTermsDigest, verifyProofs } from './credentials'
import {
  CONSENT_LABEL,
  DELEGATION_CONTEXT,
  DELEGATION_EVIDENCE,
  DELEGATION_LABEL,
  DELEGATION_TYPE,
  type Json,
  MAX_DELEGATION_DAYS,
  MAX_THUMBNAIL_BYTES,
  type Scope,
  type SignoffRequest,
  SignoffProblem,
} from './protocol'

export class SignoffRefusal extends Error {
  public constructor(
    public readonly code: string,
    message: string
  ) {
    super(message)
  }
}

/** Who the wallet is: its certified key, its certificate's email(s) and the root its chain leads to. */
export interface SignoffIdentity {
  didKey: string
  emails: string[]
  /** base64url(SHA-256(DER)) of the root. */
  rootFingerprint: string
}

const subjectOf = (vc: Json) => (vc.credentialSubject ?? {}) as Json
const mailto = (email: string) => `mailto:${email}`

/** The same domain and production, and every use asked for is granted. */
export const scopeCovers = (held: Scope, asked: Scope) =>
  held.domain === asked.domain && held.production === asked.production && asked.uses.every((u) => held.uses.includes(u))

/** The uses a consent credential allows: `permittedUses`, plus `aiTraining` and `digitalReplica` when it allows
 *  those. */
export function consentUses(credential: Json): string[] {
  const terms = (subjectOf(credential).consent ?? {}) as Json
  const uses = Array.isArray(terms.permittedUses)
    ? terms.permittedUses.filter((u): u is string => typeof u === 'string')
    : []
  for (const extra of ['aiTraining', 'digitalReplica']) if (terms[extra] === 'allowed') uses.push(extra)
  return uses
}

/** The base64 data's decoded size. */
const base64Bytes = (base64: string) => {
  const clean = base64.replace(/\s+/g, '')
  return Math.floor((clean.length * 3) / 4) - (clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0)
}

/**
 * Everything the wallet checks before it asks the person: the mode's shape, the request is not expired and belongs
 * to the invitation the wallet accepted, the requester accepts the wallet's root and Ed25519, the consent (if any)
 * and the delegation (if any). Throws a SignoffRefusal.
 */
export async function checkRequest(
  agentContext: AgentContext,
  request: SignoffRequest,
  self: SignoffIdentity,
  options: { invitationId?: string; now?: number } = {}
) {
  const now = options.now ?? Date.now()
  switch (request.mode) {
    case 'direct':
      if (!request.asset) throw new SignoffRefusal(SignoffProblem.payloadMismatch, 'a direct request needs an asset')
      break
    case 'delegate':
      checkDelegate(request, now)
      break
    case 'delegated':
      if (!request.asset) throw new SignoffRefusal(SignoffProblem.payloadMismatch, 'a delegated request needs an asset')
      await checkDelegated(agentContext, request, self, now)
      break
    default:
      throw new SignoffRefusal(SignoffProblem.unsupportedMode, `mode \`${request.mode}\` is not supported`)
  }
  if (request.expiresAt !== undefined && request.expiresAt < now) {
    throw new SignoffRefusal(SignoffProblem.expired, 'the request has expired')
  }
  if (options.invitationId && request.parentThreadId !== options.invitationId) {
    throw new SignoffRefusal(
      SignoffProblem.payloadMismatch,
      'the request is not tied to the invitation this wallet accepted'
    )
  }
  if (!request.x509?.alg?.includes('Ed25519')) {
    throw new SignoffRefusal(SignoffProblem.untrustedCert, 'the requester does not accept Ed25519')
  }
  if (!request.x509.accepted_roots?.includes(self.rootFingerprint)) {
    throw new SignoffRefusal(SignoffProblem.untrustedCert, "the requester does not accept this wallet's CAWG root")
  }
  if (!request.challenge) throw new SignoffRefusal(SignoffProblem.invalidChallenge, 'the request has no challenge')
  if (request.thumbnail && base64Bytes(request.thumbnail.base64) > MAX_THUMBNAIL_BYTES) {
    throw new SignoffRefusal(SignoffProblem.tooLarge, 'the thumbnail is larger than 256 KB')
  }
  if (Boolean(request.consentRef) !== Boolean(request.consent)) {
    throw new SignoffRefusal(SignoffProblem.consentTampered, '`consent` and the consent attachment must come together')
  }
  if (request.consent) await checkConsent(agentContext, request, self)
}

/** `delegate`: a sane scope, a window of at most 31 days that hasn't ended, an Ed25519 agent did:key, a status
 *  entry, and no asset or consent. */
export function checkDelegate(request: SignoffRequest, now = Date.now()) {
  const invalid = (reason: string) => new SignoffRefusal(SignoffProblem.delegationInvalid, reason)
  const d = request.delegationRequest
  if (!d) throw invalid('a delegate request needs `delegation`')
  if (request.asset || request.consentRef || request.consent)
    throw invalid('a delegate request carries no asset or consent')
  const { domain, production, uses } = d.scope ?? ({} as Scope)
  if (!['identity', 'asset'].includes(domain)) throw invalid('the domain must be `identity` or `asset`')
  if (
    typeof production !== 'string' ||
    production.trim() !== production ||
    !production.includes(':') ||
    production.length > 512
  ) {
    throw invalid('the production must be a URI, e.g. urn:example:production:summer-shoot')
  }
  if (!Array.isArray(uses) || uses.length === 0 || uses.length > 50) throw invalid('the scope needs 1 to 50 uses')
  const seen = new Set<string>()
  for (const use of uses) {
    if (typeof use !== 'string' || !use || use.trim() !== use || use.length > 128 || seen.has(use)) {
      throw invalid(`invalid or repeated use \`${String(use)}\``)
    }
    seen.add(use)
  }
  const from = Date.parse(d.valid_from)
  const until = Date.parse(d.valid_until)
  if (Number.isNaN(from) || Number.isNaN(until)) throw invalid('the validity window cannot be read')
  if (until <= from || until - from > MAX_DELEGATION_DAYS * 86_400_000) {
    throw invalid(`the window must be at most ${MAX_DELEGATION_DAYS} days`)
  }
  if (until < now) throw invalid('the window has already ended')
  if (!isEd25519DidKey(d.agent ?? '')) throw invalid('the agent must be an Ed25519 did:key')
  const status = d.status ?? ({} as { statusListCredential?: string; statusListIndex?: string })
  if (!/^https?:\/\//.test(status.statusListCredential ?? '') || !/^\d+$/.test(status.statusListIndex ?? '')) {
    throw invalid('the status entry needs a list URL and a numeric index')
  }
}

/** `delegated` (the wallet is the agent): the relayed credential is to this agent, from the principal named, with no
 *  onward delegation, signed by its issuer (and at most by this agent), valid now, and covers the use asked for. */
export async function checkDelegated(
  agentContext: AgentContext,
  request: SignoffRequest,
  self: SignoffIdentity,
  now = Date.now()
) {
  const invalid = (reason: string) => new SignoffRefusal(SignoffProblem.delegationInvalid, reason)
  const d = request.delegationRequest
  const vc = request.delegation
  if (!d) throw invalid('a delegated request needs `delegation`')
  if (!vc) throw invalid('no delegation credential is attached')
  const subject = subjectOf(vc)
  if (subject.id !== self.didKey || d.agent !== self.didKey) {
    throw invalid('the delegation is not to this agent')
  }
  if (!d.principal || d.principal !== subject.principal) throw invalid('the delegation is from another principal')
  const types = Array.isArray(vc.type) ? vc.type : []
  if (!types.includes(DELEGATION_TYPE)) throw invalid('not a CAWG delegation credential')
  if (subject.onwardDelegation !== false) throw invalid('the delegation allows onward delegation')
  const issuer = String(vc.issuer ?? '')
  const proofs = await verifyProofs(agentContext, vc)
  const signers = proofs.map((p) => p.signer)
  const byIssuer =
    signers.length >= 1 &&
    signers[0] === issuer &&
    (signers.length === 1 || (signers.length === 2 && signers[1] === self.didKey))
  if (!byIssuer || !proofs.every((p) => p.valid)) {
    throw invalid('the delegation must be signed by its issuer (and at most by this agent)')
  }
  const from = Date.parse(String(vc.validFrom ?? ''))
  const until = Date.parse(String(vc.validUntil ?? ''))
  if (!(from <= now) || !(until >= now)) throw invalid('the delegation is not valid now')
  const held = subject.scope as Scope | undefined
  if (!held || !d.scope || !scopeCovers(held, d.scope)) {
    throw new SignoffRefusal(
      SignoffProblem.outOfScope,
      `the delegation covers ${held?.production} for ${held?.uses?.join(', ')}, not ${d.scope?.production} for ${d.scope?.uses?.join(', ')}`
    )
  }
  if (!request.assertions.some((a) => a.label === DELEGATION_LABEL)) throw invalid('`cawg.delegation` is not announced')
}

/** The consent credential: a valid issuer proof; `direct`: its subject is `mailto:` this wallet's email; `delegated`:
 *  its subject is the principal, its evidence a delegation to this agent, and its uses within that delegation;
 *  `cawg.consent` is announced; the private agreement matches the digest. */
export async function checkConsent(agentContext: AgentContext, request: SignoffRequest, self: SignoffIdentity) {
  const tampered = (reason: string) => new SignoffRefusal(SignoffProblem.consentTampered, reason)
  const credential = request.consent as Json
  const issuer = String(credential.issuer ?? '')
  const proofs = await verifyProofs(agentContext, credential)
  if (!proofs.length || !proofs.every((p) => p.valid) || !proofs.some((p) => p.signer === issuer)) {
    throw tampered('the consent credential has no valid issuer proof')
  }
  const subject = String(subjectOf(credential).id ?? '')
  if (request.mode === 'delegated') {
    const principal = request.delegationRequest?.principal ?? ''
    if (subject.toLowerCase() !== principal.toLowerCase()) {
      throw new SignoffRefusal(
        SignoffProblem.emailMismatch,
        `the consent names ${subject}, not the principal ${principal}`
      )
    }
    const evidence = Array.isArray(credential.evidence) ? (credential.evidence as Json[]) : []
    const held = evidence.find((e) => e.type === DELEGATION_EVIDENCE)?.delegationCredential as Json | undefined
    if (!held) throw tampered('the consent does not carry the delegation as evidence')
    if (subjectOf(held).id !== self.didKey) throw tampered("the consent's evidence is not a delegation to this agent")
    const granted = ((subjectOf(held).scope ?? {}) as Scope).uses ?? []
    const uses = consentUses(credential)
    if (!uses.length || !uses.every((u) => granted.includes(u))) {
      throw new SignoffRefusal(
        SignoffProblem.outOfScope,
        `the consent allows ${uses.join(', ')} but the delegation covers ${granted.join(', ')}`
      )
    }
  } else if (!self.emails.some((e) => mailto(e).toLowerCase() === subject.toLowerCase())) {
    throw new SignoffRefusal(
      SignoffProblem.emailMismatch,
      `the consent names ${subject}, not this wallet's certificate (${self.emails.join(', ')})`
    )
  }
  if (!request.assertions.some((a) => a.label === CONSENT_LABEL)) {
    throw tampered('consent is attached but `cawg.consent` is not announced')
  }
  if (request.agreement) {
    const digest = privateTermsDigest(request.agreement.salt, request.agreement.agreement)
    const claimed = (subjectOf(credential).privateTermsDigest as Json | undefined)?.digest
    if (claimed !== digest) throw tampered("the private agreement does not match the credential's privateTermsDigest")
  }
}

/** The delegation credential for a `delegate` request, signed by the wallet: exactly what was asked for, with only
 *  the id, the issuer, the principal and the evidence filled in. */
export async function issueDelegation(request: SignoffRequest, signer: DidKeySigner, email: string): Promise<Json> {
  const d = request.delegationRequest
  if (!d) throw new SignoffRefusal(SignoffProblem.delegationInvalid, 'a delegate request needs `delegation`')
  const credential: Json = {
    '@context': ['https://www.w3.org/ns/credentials/v2', DELEGATION_CONTEXT],
    type: ['VerifiableCredential', DELEGATION_TYPE],
    id: `urn:uuid:${utils.uuid()}`,
    issuer: signer.didKey,
    validFrom: d.valid_from,
    validUntil: d.valid_until,
    credentialSubject: { id: d.agent, principal: mailto(email), scope: d.scope, onwardDelegation: false },
    credentialStatus: {
      id: `${d.status.statusListCredential}#${d.status.statusListIndex}`,
      type: 'BitstringStatusListEntry',
      statusPurpose: 'revocation',
      statusListCredential: d.status.statusListCredential,
      statusListIndex: d.status.statusListIndex,
    },
    evidence: [{ type: 'CawgSignoffRequest', request: request.id, challenge: request.challenge }],
  }
  return addProof(credential, signer)
}

/** The countersigned delegation in a `granted` ack: the wallet's proof first, at most two proofs, all valid. */
export async function checkGrantedDelegation(agentContext: AgentContext, credential: Json, didKey: string) {
  const proofs = await verifyProofs(agentContext, credential)
  if (!proofs.length || proofs[0].signer !== didKey)
    throw new Error('the delegation does not carry this wallet’s proof first')
  if (proofs.length > 2) throw new Error(`the delegation carries ${proofs.length} proofs, not at most two`)
  if (!proofs.every((p) => p.valid)) throw new Error('a proof on the delegation does not verify')
}

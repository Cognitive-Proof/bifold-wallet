// Ed25519 did:key signing and W3C Data Integrity `eddsa-jcs-2022` proofs on JSON credentials, as consent-a-tron
// makes them: hashData = SHA-256(JCS(proofConfig)) || SHA-256(JCS(unsecured document)), signed with the did:key's
// key. Signing and verifying go through the agent's key manager, so this runs in React Native and in Node.
//
// No React Native imports here (see protocol.ts).
import { type AgentContext, DidKey, Hasher, Kms, TypedArrayEncoder } from '@credo-ts/core'

import { type ProofSigner, jcs } from '../cawg-cert-enroll/protocol'
import type { Json } from './protocol'

const utf8 = (text: string) => TypedArrayEncoder.fromUtf8String(text)
export const sha256 = (...parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    all.set(p, at)
    at += p.length
  }
  return Hasher.hash(all, 'sha-256')
}

/** Signs with a certified key: its did:key, and how to sign. */
export interface DidKeySigner extends ProofSigner {
  didKey: string
}

/** A signer for a key in the wallet's key store, named by its did:key. */
export function walletKeySigner(agentContext: AgentContext, keyId: string, didKey: string): DidKeySigner {
  const kms = agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
  const publicJwk = ed25519Jwk(didKey)
  return {
    didKey,
    kid: `${didKey}#${didKey.slice('did:key:'.length)}`,
    sign: async (data) => (await kms.sign({ keyId, algorithm: 'EdDSA', data, expectedPublicJwk: publicJwk })).signature,
  }
}

/** The Ed25519 public JWK of a did:key or one of its verification methods; throws for anything else. */
export function ed25519Jwk(didOrKid: string): Kms.KmsJwkPublicOkp & { crv: 'Ed25519' } {
  const did = didOrKid.split('#')[0]
  if (!did.startsWith('did:key:')) throw new Error(`${didOrKid} is not a did:key`)
  const jwk = DidKey.fromDid(did).publicJwk.toJson() as Kms.KmsJwkPublicOkp
  if (jwk.kty !== 'OKP' || jwk.crv !== 'Ed25519') throw new Error(`${didOrKid} is not an Ed25519 did:key`)
  return { kty: 'OKP', crv: 'Ed25519', x: jwk.x }
}

/** Whether `didOrKid` is an Ed25519 did:key. */
export function isEd25519DidKey(didOrKid: string) {
  try {
    ed25519Jwk(didOrKid)
    return true
  } catch {
    return false
  }
}

export async function verifyEd25519(
  agentContext: AgentContext,
  didOrKid: string,
  data: Uint8Array,
  signature: Uint8Array
): Promise<boolean> {
  try {
    const result = await agentContext.dependencyManager
      .resolve(Kms.KeyManagementApi)
      .verify({ key: { publicJwk: ed25519Jwk(didOrKid) }, algorithm: 'EdDSA', data, signature })
    return result.verified
  } catch {
    return false
  }
}

const proofsOf = (doc: Json): Json[] =>
  doc.proof === undefined ? [] : Array.isArray(doc.proof) ? (doc.proof as Json[]) : [doc.proof as Json]

function hashData(doc: Json, proof: Json) {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { proofValue, ...config } = proof
  if (doc['@context'] !== undefined) config['@context'] = doc['@context']
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { proof: _, ...unsecured } = doc
  return new Uint8Array([...sha256(utf8(jcs(config))), ...sha256(utf8(jcs(unsecured)))])
}

/** Adds an `eddsa-jcs-2022` proof by `signer` to the credential's proof set; the rest is unchanged. */
export async function addProof(
  doc: Json,
  signer: DidKeySigner,
  created = new Date().toISOString().replace(/\.\d+Z$/, 'Z')
): Promise<Json> {
  const proof: Json = {
    type: 'DataIntegrityProof',
    cryptosuite: 'eddsa-jcs-2022',
    created,
    verificationMethod: signer.kid,
    proofPurpose: 'assertionMethod',
  }
  proof.proofValue = `z${TypedArrayEncoder.toBase58(await signer.sign(hashData(doc, proof)))}`
  return { ...doc, proof: [...proofsOf(doc), proof] }
}

export interface ProofResult {
  /** The did:key that made the proof (its verification method without the fragment). */
  signer: string
  valid: boolean
}

/** Checks every proof in the credential's proof set, in order. */
export async function verifyProofs(agentContext: AgentContext, doc: Json): Promise<ProofResult[]> {
  return Promise.all(
    proofsOf(doc).map(async (p) => {
      const verificationMethod = String(p.verificationMethod ?? '')
      const signer = verificationMethod.split('#')[0]
      const value = String(p.proofValue ?? '')
      if (p.cryptosuite !== 'eddsa-jcs-2022' || p.proofPurpose !== 'assertionMethod' || !value.startsWith('z')) {
        return { signer, valid: false }
      }
      let signature: Uint8Array
      try {
        signature = TypedArrayEncoder.fromBase58(value.slice(1))
      } catch {
        return { signer, valid: false }
      }
      return { signer, valid: await verifyEd25519(agentContext, verificationMethod, hashData(doc, p), signature) }
    })
  )
}

/** base64(SHA-256(salt || JCS(agreement))): consent-a-tron's privateTermsDigest. */
export const privateTermsDigest = (saltBase64: string, agreement: unknown) =>
  TypedArrayEncoder.toBase64(sha256(TypedArrayEncoder.fromBase64(saltBase64), utf8(jcs(agreement))))

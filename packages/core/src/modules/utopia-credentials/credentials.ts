// The holder's side of selective-disclosure credentials, with Digital Bazaar's Data Integrity libraries
// (docs/phase-4-contracts.md in utopia-world):
//
//   check what an issuer sent       ecdsa-sd-2023     verifyBaseCredential
//   derive what is disclosed        ecdsa-sd-2023     deriveCredential
//   sign the presentation           eddsa-rdfc-2022   signPresentation
//
// ./webcrypto must stay the first import: the libraries read globalThis.crypto when they load.
import './webcrypto'

import { DataIntegrityProof } from '@digitalbazaar/data-integrity'
import { createDiscloseCryptosuite, createVerifyCryptosuite } from '@digitalbazaar/ecdsa-sd-2023-cryptosuite'
import { cryptosuite as eddsaRdfc2022 } from '@digitalbazaar/eddsa-rdfc-2022-cryptosuite'
import jsigs from 'jsonld-signatures'

import { type DocumentLoader, type Json, VC_V2 } from './documents'

/** Disclosed by every presentation, whatever the holder chooses: the issuer's base proof makes them mandatory. */
export const MANDATORY_POINTERS = ['/issuer', '/validFrom', '/validUntil', '/credentialStatus', '/credentialSubject/id']

export type Signer = {
  algorithm: string
  id: string
  sign(options: { data: Uint8Array }): Promise<Uint8Array>
}
export type Credential = Json & {
  '@context': unknown[]
  type: string[]
  issuer: string | (Json & { id: string })
  credentialSubject: Json
}
export type Presentation = Json & { holder: string; verifiableCredential?: Credential[]; proof?: Json }
export type QueryItem = {
  /** The credential type's id, e.g. https://citizens.utopia-world.dev/credentials/CitizenCard/v1 */
  type: string
  /** JSON pointers to the claims asked for, e.g. /credentialSubject/citizen_number */
  reveal: string[]
  /** Why, in words shown to the person. */
  reason: string
}

const list = <T>(value: T | T[] | undefined): T[] =>
  value === undefined ? [] : Array.isArray(value) ? value : [value]
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** The message at the bottom of a jsonld-signatures error. */
export function errorText(error: unknown): string {
  const e = error as { errors?: unknown[]; message?: string } | undefined
  if (e?.errors?.length) return errorText(e.errors[0])
  return e?.message ?? 'not valid'
}

export const issuerOf = (credential: Json): string | undefined => {
  const issuer = credential.issuer as string | { id: string } | undefined
  return typeof issuer === 'string' ? issuer : issuer?.id
}

/** The credential with only the mandatory fields and `pointers` left, still provable. */
export async function deriveCredential(
  credential: Json,
  pointers: string[],
  documentLoader: DocumentLoader
): Promise<Credential> {
  return jsigs.derive(copy(credential), {
    suite: new DataIntegrityProof({ cryptosuite: createDiscloseCryptosuite({ selectivePointers: pointers }) }),
    purpose: new jsigs.purposes.AssertionProofPurpose(),
    documentLoader,
  }) as Promise<Credential>
}

/** Check a derived credential: one ecdsa-sd-2023 proof, by a key its issuer lists under assertionMethod. */
export async function verifyCredential(credential: Json, documentLoader: DocumentLoader): Promise<void> {
  const proofs = list(credential.proof as Json | Json[])
  if (proofs.length !== 1) throw new Error(`Expected one proof, found ${proofs.length}`)
  if (proofs[0].cryptosuite !== 'ecdsa-sd-2023') throw new Error(`Unexpected proof ${String(proofs[0].cryptosuite)}`)
  // The library checks that the key is its controller's. That the controller is the issuer is ours to check.
  if (String(proofs[0].verificationMethod).split('#')[0] !== issuerOf(credential)) {
    throw new Error('The proof is not by the issuer')
  }
  const result = await jsigs.verify(copy(credential), {
    suite: new DataIntegrityProof({ cryptosuite: createVerifyCryptosuite() }),
    purpose: new jsigs.purposes.AssertionProofPurpose(),
    documentLoader,
  })
  if (!result.verified) throw new Error(errorText(result.error))
}

/** Check a credential as its holder receives it: a base proof, which can only be checked by deriving from it. */
export async function verifyBaseCredential(credential: Json, documentLoader: DocumentLoader): Promise<void> {
  await verifyCredential(await deriveCredential(credential, ['/credentialSubject'], documentLoader), documentLoader)
}

/** A VC 2.0 presentation of derived credentials, or with none, just proof of control of `signer`'s did:key. */
export async function signPresentation(options: {
  credentials?: Credential[]
  signer: Signer
  challenge: string
  domain: string
  documentLoader: DocumentLoader
}): Promise<Presentation> {
  const { credentials = [], signer, challenge, domain, documentLoader } = options
  const presentation = {
    '@context': [VC_V2],
    type: ['VerifiablePresentation'],
    holder: signer.id.split('#')[0],
    ...(credentials.length ? { verifiableCredential: credentials } : {}),
  }
  return jsigs.sign(presentation, {
    suite: new DataIntegrityProof({ signer, cryptosuite: eddsaRdfc2022 }),
    purpose: new jsigs.purposes.AuthenticationProofPurpose({ challenge, domain }),
    documentLoader,
  }) as Promise<Presentation>
}

/**
 * The ids of a credential's types. Utopia publishes each type's context at …/contexts/<Name>/v1.jsonld and names the
 * type …/credentials/<Name>/v1, so the one gives the other.
 */
export function credentialTypeIds(credential: Json): string[] {
  return list(credential['@context'] as string).flatMap((url) => {
    const match = typeof url === 'string' ? /^(https:\/\/[^/]+)\/contexts\/([^/]+\/v\d+)\.jsonld$/.exec(url) : null
    return match ? [`${match[1]}/credentials/${match[2]}`] : []
  })
}

/** The value at a JSON pointer, or undefined. */
export function atPointer(document: unknown, pointer: string): unknown {
  return pointer
    .split('/')
    .slice(1)
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce<unknown>(
      (value, part) =>
        value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, part)
          ? (value as Json)[part]
          : undefined,
      document
    )
}

/** JSON with sorted keys, to compare documents whatever order their keys came in. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v
  )
}

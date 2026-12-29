// Has an issuer revoked a credential? Issuers publish a Bitstring Status List (W3C): one signed bit per credential,
// for 131,072 or more of them, so that asking for it doesn't say which credential is being looked at.
//
// ./credentials first: it installs what the libraries need of WebCrypto.
import { errorText, issuerOf } from './credentials'

import { TypedArrayEncoder } from '@credo-ts/core'
import { DataIntegrityProof } from '@digitalbazaar/data-integrity'
import { cryptosuite as ecdsaRdfc2019 } from '@digitalbazaar/ecdsa-rdfc-2019-cryptosuite'
import { cryptosuite as eddsaRdfc2022 } from '@digitalbazaar/eddsa-rdfc-2022-cryptosuite'
import jsigs from 'jsonld-signatures'
import { Inflate } from 'pako'

import type { DocumentLoader, Json } from './documents'

const SUITES = { 'ecdsa-rdfc-2019': ecdsaRdfc2019, 'eddsa-rdfc-2022': eddsaRdfc2022 } as const
// Room for 33 million credentials. A list is compressed, so its size says nothing about what it unpacks to.
const MAX_LIST_BYTES = 4 * 1024 * 1024

export type StatusEntry = { url: string; index: number }

/** Where a credential's revocation is published, if its issuer publishes that. */
export function revocationEntry(credential: Json): StatusEntry | undefined {
  const entries = [credential.credentialStatus ?? []].flat() as Json[]
  const entry = entries.find((e) => e.type === 'BitstringStatusListEntry' && e.statusPurpose === 'revocation')
  if (!entry) return undefined
  const index = String(entry.statusListIndex)
  if (typeof entry.statusListCredential !== 'string' || !/^\d+$/.test(index))
    throw new Error('Unreadable credentialStatus')
  return { url: entry.statusListCredential, index: Number(index) }
}

function unpack(encodedList: unknown): Uint8Array {
  if (typeof encodedList !== 'string' || !encodedList.startsWith('u')) throw new Error('Unreadable status list')
  const inflate = new Inflate()
  const chunks: Uint8Array[] = []
  let length = 0
  inflate.onData = (chunk) => {
    length += (chunk as Uint8Array).length
    if (length > MAX_LIST_BYTES) throw new Error('The status list is too large')
    chunks.push(chunk as Uint8Array)
  }
  inflate.push(TypedArrayEncoder.fromBase64Url(encodedList.slice(1)), true)
  if (inflate.err || !length) throw new Error('Unreadable status list')
  const bits = new Uint8Array(length)
  let at = 0
  for (const chunk of chunks) {
    bits.set(chunk, at)
    at += chunk.length
  }
  return bits
}

/** The bits of the list published at `url`, if it is `issuer`'s, signed by it, about revocation, and current. */
export async function readRevocationList(
  list: Json,
  { url, issuer }: { url: string; issuer: string | undefined },
  documentLoader: DocumentLoader
): Promise<Uint8Array> {
  const subject = (list.credentialSubject ?? {}) as Json
  if (list.id !== url) throw new Error('The status list is another one')
  if (!issuer || issuerOf(list) !== issuer) throw new Error('The status list is by another issuer')
  if (subject.type !== 'BitstringStatusList' || subject.statusPurpose !== 'revocation') {
    throw new Error('The status list is not about revocation')
  }
  const now = Date.now()
  // An old list may be from before a revocation. A little slack for this device's clock.
  if (Date.parse(String(list.validUntil ?? '')) < now || Date.parse(String(list.validFrom ?? '')) > now + 5 * 60_000) {
    throw new Error('The status list is not current')
  }
  const proof = list.proof as Json | undefined
  const cryptosuite = SUITES[proof?.cryptosuite as keyof typeof SUITES]
  if (!proof || !cryptosuite) throw new Error('The status list has no proof this wallet can check')
  if (String(proof.verificationMethod).split('#')[0] !== issuer) throw new Error('The proof is not by the issuer')
  const result = await jsigs.verify(JSON.parse(JSON.stringify(list)) as Json, {
    suite: new DataIntegrityProof({ cryptosuite }),
    purpose: new jsigs.purposes.AssertionProofPurpose(),
    documentLoader,
  })
  if (!result.verified) throw new Error(errorText(result.error))
  return unpack(subject.encodedList)
}

/** The first credential is the highest bit of the first byte. */
export function bitAt(bits: Uint8Array, index: number): boolean {
  if (index >= bits.length * 8) throw new Error('The status list has no such credential')
  return ((bits[index >> 3] >> (7 - (index % 8))) & 1) === 1
}

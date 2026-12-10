// What the wallet checks before it signs a CAWG `cawg.x509.cose` identity assertion: the COSE Sig_structure
// ["Signature1", protected, external_aad, payload] and the CBOR signer_payload inside it (spec: sign-request).
//
// No React Native imports here (see protocol.ts).
import { decode } from 'cbor-x'

import { CONSENT_LABEL } from './protocol'

/** COSE header parameter `x5chain`. */
const X5CHAIN = 33

export interface SignerPayloadInfo {
  sigType: string
  /** The labels of the referenced assertions. */
  referenced: string[]
  /** `x5chain` from the protected header, DER, leaf first. */
  x5chain?: Uint8Array[]
}

export const isHardBinding = (label: string) => label.startsWith('c2pa.hash.')

const field = (map: unknown, name: string | number): unknown => {
  if (map instanceof Map) return map.get(name)
  if (map && typeof map === 'object') return (map as Record<string, unknown>)[String(name)]
  return undefined
}

const asBytes = (value: unknown): Uint8Array | undefined => (value instanceof Uint8Array ? value : undefined)

export function decodeSigStructure(toBeSigned: Uint8Array): SignerPayloadInfo {
  const parts = decode(toBeSigned) as unknown
  if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== 'Signature1') {
    throw new Error('not a COSE Signature1 Sig_structure')
  }
  const protectedBytes = asBytes(parts[1])
  let x5chain: Uint8Array[] | undefined
  if (protectedBytes?.length) {
    const chain = field(decode(protectedBytes), X5CHAIN)
    if (chain instanceof Uint8Array) x5chain = [chain]
    else if (Array.isArray(chain)) x5chain = chain.map(asBytes).filter((c): c is Uint8Array => Boolean(c))
  }
  const payloadBytes = asBytes(parts[3])
  if (!payloadBytes) throw new Error('the Sig_structure has no payload')
  const payload = decode(payloadBytes) as unknown
  const sigType = field(payload, 'sig_type')
  const refs = field(payload, 'referenced_assertions')
  if (typeof sigType !== 'string' || !Array.isArray(refs)) {
    throw new Error('signer_payload is missing sig_type or referenced_assertions')
  }
  const referenced = refs.map((r) => {
    const url = String(field(r, 'url') ?? '')
    const i = url.lastIndexOf('c2pa.assertions/')
    if (i < 0) throw new Error(`unexpected assertion url ${url}`)
    return url.slice(i + 'c2pa.assertions/'.length)
  })
  return { sigType, referenced, x5chain }
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

export interface SigStructureExpectations {
  /** The labels announced in the request (`cawg.delegation` included in `delegated` mode). */
  announced: string[]
  /** The chain the wallet sent in `x5c`, DER, leaf first. */
  chain: Uint8Array[]
  /** Whether the wallet cosigned a consent credential in this exchange. */
  cosignedConsent: boolean
  /** `delegated` mode: `cawg.delegation` must be referenced. */
  delegated: boolean
}

/** sig_type is cawg.x509.cose; the references are exactly the announced labels plus the hard binding; consent and
 *  the delegation are referenced when they apply; a protected x5chain is the chain the wallet sent (the same
 *  certificates in the same order, leaf first; the root may be left out). Throws with the reason otherwise. */
export function checkSigStructure(info: SignerPayloadInfo, expect: SigStructureExpectations) {
  if (info.sigType !== 'cawg.x509.cose') throw new Error(`unexpected sig_type ${info.sigType}`)
  const referenced = [...new Set(info.referenced.filter((l) => !isHardBinding(l)))].sort()
  const expected = [...new Set(expect.announced.filter((l) => !isHardBinding(l)))].sort()
  if (referenced.join() !== expected.join()) {
    throw new Error(
      `the referenced assertions (${referenced.join(', ')}) are not the announced ones (${expected.join(', ')})`
    )
  }
  if (!info.referenced.some(isHardBinding)) throw new Error('no hard-binding assertion is referenced')
  if (expect.cosignedConsent && !info.referenced.includes(CONSENT_LABEL)) {
    throw new Error('the consent this wallet cosigned is not referenced')
  }
  if (expect.delegated && !info.referenced.includes('cawg.delegation')) {
    throw new Error('the delegation is not referenced')
  }
  if (info.x5chain) {
    const sent = expect.chain
    const same =
      info.x5chain.length > 0 &&
      info.x5chain.length <= sent.length &&
      info.x5chain.every((cert, i) => sameBytes(cert, sent[i]))
    if (!same) throw new Error("the x5chain in the protected header is not this wallet's certificate chain")
  }
}

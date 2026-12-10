// What the wallet checks before it signs a CAWG `cawg.x509.cose` identity assertion: the COSE Sig_structure
// ["Signature1", protected, external_aad, payload] and the CBOR signer_payload inside it (spec: sign-request); and,
// on `ack`, the finished identity assertion against what it signed (identity assertion profile, "Wallet
// confirmation").
//
// No React Native imports here (see protocol.ts).
import { decode } from 'cbor-x'

import { CONSENT_LABEL } from './protocol'

/** COSE header parameters `alg` and `x5chain`, and EdDSA. */
const ALG = 1
const X5CHAIN = 33
const ALG_EDDSA = -8
/** The signer_payload fields the profile writes; `expected_*` and others are refused. */
const SIGNER_PAYLOAD_FIELDS = ['referenced_assertions', 'sig_type', 'role']
/** Unprotected COSE headers a requester may add after signing (time-stamps). */
const UNPROTECTED_ALLOWED = ['sigTst', 'sigTst2']
/** The CBOR head of tag 18 (COSE_Sign1). */
const COSE_SIGN1_TAG = 0xd2

export interface SignerPayloadInfo {
  sigType: string
  /** The labels of the referenced assertions. */
  referenced: string[]
  /** `x5chain` from the protected header, DER, leaf first. */
  x5chain?: Uint8Array[]
  /** `alg` from the protected header. */
  alg?: number
  /** `signer_payload.role` (empty when absent). */
  roles: string[]
  /** signer_payload fields beyond the ones the profile writes. */
  extraFields: string[]
  /** The protected header, as signed. */
  protectedHeader: Uint8Array
  /** The decoded signer_payload, to compare with the finished assertion. */
  payload: unknown
}

export const isHardBinding = (label: string) => label.startsWith('c2pa.hash.')

const field = (map: unknown, name: string | number): unknown => {
  if (map instanceof Map) return map.get(name)
  if (map && typeof map === 'object') return (map as Record<string, unknown>)[String(name)]
  return undefined
}

const keys = (map: unknown): string[] => {
  if (map instanceof Map) return [...map.keys()].map(String)
  if (map && typeof map === 'object' && !Array.isArray(map) && !(map instanceof Uint8Array)) return Object.keys(map)
  return []
}

const asBytes = (value: unknown): Uint8Array | undefined => (value instanceof Uint8Array ? value : undefined)

export function decodeSigStructure(toBeSigned: Uint8Array): SignerPayloadInfo {
  const parts = decode(toBeSigned) as unknown
  if (!Array.isArray(parts) || parts.length !== 4 || parts[0] !== 'Signature1') {
    throw new Error('not a COSE Signature1 Sig_structure')
  }
  const protectedBytes = asBytes(parts[1])
  let x5chain: Uint8Array[] | undefined
  let alg: number | undefined
  if (protectedBytes?.length) {
    const header = decode(protectedBytes)
    const chain = field(header, X5CHAIN)
    if (chain instanceof Uint8Array) x5chain = [chain]
    else if (Array.isArray(chain)) x5chain = chain.map(asBytes).filter((c): c is Uint8Array => Boolean(c))
    const a = field(header, ALG)
    if (typeof a === 'number') alg = a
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
  const role = field(payload, 'role')
  if (role !== undefined && (!Array.isArray(role) || !role.every((r) => typeof r === 'string'))) {
    throw new Error('signer_payload role is not a list of text')
  }
  return {
    sigType,
    referenced,
    x5chain,
    alg,
    roles: (role as string[] | undefined) ?? [],
    extraFields: keys(payload).filter((k) => !SIGNER_PAYLOAD_FIELDS.includes(k)),
    protectedHeader: protectedBytes ?? new Uint8Array(),
    payload,
  }
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

export interface SigStructureExpectations {
  /** The labels announced in the request (`cawg.delegation` included in `delegated` mode). */
  announced: string[]
  /** The roles shown in the request. */
  roles: string[]
  /** The chain the wallet sent in `x5c`, DER, leaf first. */
  chain: Uint8Array[]
  /** Whether the wallet cosigned a consent credential in this exchange. */
  cosignedConsent: boolean
  /** `delegated` mode: `cawg.delegation` must be referenced. */
  delegated: boolean
}

/** sig_type is cawg.x509.cose and alg EdDSA; the references are exactly the announced labels plus the hard binding,
 *  each once; role is the roles shown; signer_payload has no other fields (no `expected_*`); consent and the
 *  delegation are referenced when they apply; a protected x5chain is the chain the wallet sent (the same
 *  certificates in the same order, leaf first; the root may be left out). Throws with the reason otherwise. */
export function checkSigStructure(info: SignerPayloadInfo, expect: SigStructureExpectations) {
  if (info.sigType !== 'cawg.x509.cose') throw new Error(`unexpected sig_type ${info.sigType}`)
  if (info.alg !== ALG_EDDSA) throw new Error(`the protected header's alg is ${info.alg}, not EdDSA (-8)`)
  if (info.extraFields.length) {
    throw new Error(`signer_payload has fields this wallet can't show: ${info.extraFields.join(', ')}`)
  }
  const duplicate = info.referenced.find((l, i) => info.referenced.indexOf(l) !== i)
  if (duplicate) throw new Error(`${duplicate} is referenced more than once`)
  const referenced = info.referenced.filter((l) => !isHardBinding(l)).sort()
  const expected = [...new Set(expect.announced.filter((l) => !isHardBinding(l)))].sort()
  if (referenced.join() !== expected.join()) {
    throw new Error(
      `the referenced assertions (${referenced.join(', ')}) are not the announced ones (${expected.join(', ')})`
    )
  }
  if (!info.referenced.some(isHardBinding)) throw new Error('no hard-binding assertion is referenced')
  if ([...info.roles].sort().join() !== [...expect.roles].sort().join()) {
    throw new Error(`the roles signed (${info.roles.join(', ')}) are not the ones shown (${expect.roles.join(', ')})`)
  }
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

/** Structural equality of decoded CBOR; maps compare by content, whatever their key order. */
export function sameCbor(a: unknown, b: unknown): boolean {
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    return a instanceof Uint8Array && b instanceof Uint8Array && sameBytes(a, b)
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameCbor(x, b[i]))
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const [ka, kb] = [keys(a).sort(), keys(b).sort()]
    const get = (m: unknown, k: string) => field(m, k) ?? field(m, Number(k))
    return ka.join('\0') === kb.join('\0') && ka.every((k) => sameCbor(get(a, k), get(b, k)))
  }
  return a === b
}

/** Checks the identity assertion returned in `ack` (CBOR) against the Sig_structure this wallet signed and the
 *  signature it returned: the same signer_payload; a tagged COSE_Sign1 with the signed protected header, a nil
 *  (detached) payload, at most time-stamps unprotected and the wallet's signature; zero pads. Throws with the
 *  reason otherwise. */
export function confirmIdentityAssertion(assertion: Uint8Array, signed: SignerPayloadInfo, signature: Uint8Array) {
  const value = decode(assertion) as unknown
  const extra = keys(value).filter((k) => !['signer_payload', 'signature', 'pad1', 'pad2'].includes(k))
  if (extra.length) throw new Error(`unexpected identity assertion fields ${extra.join(', ')}`)
  if (!sameCbor(field(value, 'signer_payload'), signed.payload)) {
    throw new Error('the signer_payload in the manifest is not the one this wallet signed')
  }

  const cose = asBytes(field(value, 'signature'))
  if (!cose) throw new Error('the identity assertion has no signature')
  // The tag is checked and stripped by hand: Credo's mdoc support registers its own cbor-x decoder for tag 18.
  if (cose[0] !== COSE_SIGN1_TAG) throw new Error('signature is not a tagged COSE_Sign1')
  const parts = decode(cose.subarray(1)) as unknown
  if (!Array.isArray(parts) || parts.length !== 4) throw new Error('signature is not a COSE_Sign1')
  const [protectedHeader, unprotected, payload, sig] = parts as [unknown, unknown, unknown, unknown]
  if (!(protectedHeader instanceof Uint8Array) || !sameBytes(protectedHeader, signed.protectedHeader)) {
    throw new Error('the COSE protected header is not the one this wallet signed')
  }
  const unexpected = keys(unprotected).filter((k) => !UNPROTECTED_ALLOWED.includes(k))
  if (unexpected.length) throw new Error(`unexpected unprotected COSE headers ${unexpected.join(', ')}`)
  if (payload !== null && payload !== undefined) throw new Error('the COSE payload is not detached')
  if (!(sig instanceof Uint8Array) || !sameBytes(sig, signature)) {
    throw new Error('the COSE signature is not the one this wallet returned')
  }

  for (const pad of ['pad1', 'pad2']) {
    const bytes = field(value, pad)
    if (bytes === undefined && pad === 'pad2') continue
    if (!(bytes instanceof Uint8Array) || !bytes.every((x) => x === 0)) {
      throw new Error(`${pad} is missing or not all zeros`)
    }
  }
}

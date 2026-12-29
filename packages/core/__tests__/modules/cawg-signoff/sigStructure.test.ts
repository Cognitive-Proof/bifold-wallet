import { encode } from 'cbor-x'

import { checkSigStructure, decodeSigStructure } from '../../../src/modules/cawg-signoff'

const leaf = new Uint8Array([1, 2, 3])
const root = new Uint8Array([4, 5, 6])

const assertionUrl = (label: string) => `self#jumbf=/c2pa/urn:c2pa:1234/c2pa.assertions/${label}`

function sigStructure(
  labels: string[],
  options: { sigType?: string; x5chain?: Uint8Array | Uint8Array[]; withProtected?: boolean } = {}
) {
  const payload = encode({
    sig_type: options.sigType ?? 'cawg.x509.cose',
    referenced_assertions: labels.map((label) => ({ url: assertionUrl(label), hash: new Uint8Array(32) })),
  })
  const headers = new Map<number, unknown>([[1, -8]])
  if (options.x5chain) headers.set(33, options.x5chain)
  const protectedBytes = options.withProtected === false ? new Uint8Array() : encode(headers)
  return new Uint8Array(encode(['Signature1', protectedBytes, new Uint8Array(), payload]))
}

const expect_ = (announced: string[], extra: Partial<Parameters<typeof checkSigStructure>[1]> = {}) => ({
  announced,
  chain: [leaf, root],
  cosignedConsent: false,
  delegated: false,
  ...extra,
})

describe('decodeSigStructure', () => {
  test('reads sig_type, the referenced labels and the x5chain', () => {
    const info = decodeSigStructure(sigStructure(['c2pa.actions.v2', 'c2pa.hash.data'], { x5chain: [leaf, root] }))
    expect(info.sigType).toBe('cawg.x509.cose')
    expect(info.referenced).toEqual(['c2pa.actions.v2', 'c2pa.hash.data'])
    expect(info.x5chain).toEqual([leaf, root])
  })

  test('a single x5chain certificate is read as a chain of one', () => {
    expect(decodeSigStructure(sigStructure(['c2pa.hash.data'], { x5chain: leaf })).x5chain).toEqual([leaf])
  })

  test('refuses what is not a Signature1 Sig_structure', () => {
    expect(() =>
      decodeSigStructure(new Uint8Array(encode(['Signature', new Uint8Array(), new Uint8Array(), new Uint8Array()])))
    ).toThrow('not a COSE Signature1')
    expect(() => decodeSigStructure(new Uint8Array(encode({ a: 1 })))).toThrow('not a COSE Signature1')
  })
})

describe('checkSigStructure', () => {
  const check = (bytes: Uint8Array, expectations: ReturnType<typeof expect_>) => () =>
    checkSigStructure(decodeSigStructure(bytes), expectations)

  test('passes the announced assertions plus the hard binding', () => {
    expect(check(sigStructure(['c2pa.actions.v2', 'c2pa.hash.data']), expect_(['c2pa.actions.v2']))).not.toThrow()
  })

  test('refuses another sig_type', () => {
    expect(
      check(sigStructure(['c2pa.hash.data'], { sigType: 'cawg.identity_claims_aggregation' }), expect_([]))
    ).toThrow('unexpected sig_type')
  })

  test('refuses an assertion that was not announced, or a missing one', () => {
    expect(
      check(sigStructure(['c2pa.actions.v2', 'c2pa.training-mining', 'c2pa.hash.data']), expect_(['c2pa.actions.v2']))
    ).toThrow('not the announced ones')
    expect(check(sigStructure(['c2pa.hash.data']), expect_(['c2pa.actions.v2']))).toThrow('not the announced ones')
  })

  test('refuses a Sig_structure without the hard binding', () => {
    expect(check(sigStructure(['c2pa.actions.v2']), expect_(['c2pa.actions.v2']))).toThrow('no hard-binding')
  })

  test('requires cawg.consent when the wallet cosigned consent, and cawg.delegation in delegated mode', () => {
    expect(check(sigStructure(['c2pa.hash.data']), expect_([], { cosignedConsent: true }))).toThrow('consent')
    expect(check(sigStructure(['c2pa.hash.data']), expect_([], { delegated: true }))).toThrow('delegation')
    expect(
      check(
        sigStructure(['cawg.consent', 'cawg.delegation', 'c2pa.hash.data']),
        expect_(['cawg.consent', 'cawg.delegation'], { cosignedConsent: true, delegated: true })
      )
    ).not.toThrow()
  })

  test('accepts an x5chain that is the chain sent, with or without the root', () => {
    expect(check(sigStructure(['c2pa.hash.data'], { x5chain: [leaf, root] }), expect_([]))).not.toThrow()
    expect(check(sigStructure(['c2pa.hash.data'], { x5chain: [leaf] }), expect_([]))).not.toThrow()
    expect(check(sigStructure(['c2pa.hash.data'], { withProtected: false }), expect_([]))).not.toThrow()
  })

  test('refuses an x5chain that is not the chain sent', () => {
    const other = new Uint8Array([9, 9, 9])
    expect(check(sigStructure(['c2pa.hash.data'], { x5chain: [other] }), expect_([]))).toThrow('x5chain')
    expect(check(sigStructure(['c2pa.hash.data'], { x5chain: [leaf, other] }), expect_([]))).toThrow('x5chain')
    expect(check(sigStructure(['c2pa.hash.data'], { x5chain: [leaf, root, other] }), expect_([]))).toThrow('x5chain')
  })
})

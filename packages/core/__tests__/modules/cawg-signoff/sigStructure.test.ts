import { encode } from 'cbor-x'

import { checkSigStructure, confirmIdentityAssertion, decodeSigStructure } from '../../../src/modules/cawg-signoff'

const leaf = new Uint8Array([1, 2, 3])
const root = new Uint8Array([4, 5, 6])

const assertionUrl = (label: string) => `self#jumbf=/c2pa/urn:c2pa:1234/c2pa.assertions/${label}`

interface SigOptions {
  sigType?: string
  x5chain?: Uint8Array | Uint8Array[]
  withProtected?: boolean
  alg?: number
  role?: string[]
  extra?: Record<string, unknown>
}

function signerPayload(labels: string[], options: SigOptions = {}) {
  return {
    sig_type: options.sigType ?? 'cawg.x509.cose',
    referenced_assertions: labels.map((label) => ({ url: assertionUrl(label), hash: new Uint8Array(32) })),
    ...(options.role ? { role: options.role } : {}),
    ...options.extra,
  }
}

function protectedHeader(options: SigOptions = {}) {
  const headers = new Map<number, unknown>([[1, options.alg ?? -8]])
  if (options.x5chain) headers.set(33, options.x5chain)
  return options.withProtected === false ? new Uint8Array() : new Uint8Array(encode(headers))
}

function sigStructure(labels: string[], options: SigOptions = {}) {
  const payload = encode(signerPayload(labels, options))
  const headers = new Map<number, unknown>([[1, options.alg ?? -8]])
  if (options.x5chain) headers.set(33, options.x5chain)
  const protectedBytes = options.withProtected === false ? new Uint8Array() : encode(headers)
  return new Uint8Array(encode(['Signature1', protectedBytes, new Uint8Array(), payload]))
}

const expect_ = (announced: string[], extra: Partial<Parameters<typeof checkSigStructure>[1]> = {}) => ({
  announced,
  roles: [] as string[],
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
  })

  test('refuses an x5chain that is not the chain sent', () => {
    const other = new Uint8Array([9, 9, 9])
    expect(check(sigStructure(['c2pa.hash.data'], { x5chain: [other] }), expect_([]))).toThrow('x5chain')
    expect(check(sigStructure(['c2pa.hash.data'], { x5chain: [leaf, other] }), expect_([]))).toThrow('x5chain')
    expect(check(sigStructure(['c2pa.hash.data'], { x5chain: [leaf, root, other] }), expect_([]))).toThrow('x5chain')
  })
})

describe('checkSigStructure: the identity assertion profile', () => {
  const check = (bytes: Uint8Array, expectations: ReturnType<typeof expect_>) => () =>
    checkSigStructure(decodeSigStructure(bytes), expectations)

  test('reads alg and role', () => {
    const info = decodeSigStructure(sigStructure(['c2pa.hash.data'], { role: ['cawg.creator'] }))
    expect(info.alg).toBe(-8)
    expect(info.roles).toEqual(['cawg.creator'])
  })

  test('refuses an alg other than EdDSA, or none', () => {
    expect(check(sigStructure(['c2pa.hash.data'], { alg: -7 }), expect_([]))).toThrow('not EdDSA')
    expect(check(sigStructure(['c2pa.hash.data'], { withProtected: false }), expect_([]))).toThrow('not EdDSA')
  })

  test('requires the roles shown, no more and no fewer', () => {
    const roles = { roles: ['cawg.creator'] }
    expect(check(sigStructure(['c2pa.hash.data'], { role: ['cawg.creator'] }), expect_([], roles))).not.toThrow()
    expect(check(sigStructure(['c2pa.hash.data'], { role: ['cawg.editor'] }), expect_([], roles))).toThrow('roles')
    expect(check(sigStructure(['c2pa.hash.data']), expect_([], roles))).toThrow('roles')
    expect(check(sigStructure(['c2pa.hash.data'], { role: ['cawg.creator'] }), expect_([]))).toThrow('roles')
  })

  test('refuses a label referenced twice', () => {
    expect(
      check(sigStructure(['c2pa.actions.v2', 'c2pa.actions.v2', 'c2pa.hash.data']), expect_(['c2pa.actions.v2']))
    ).toThrow('more than once')
  })

  test('refuses expected_* and other signer_payload fields', () => {
    expect(
      check(sigStructure(['c2pa.hash.data'], { extra: { expected_partial_claim: new Uint8Array(4) } }), expect_([]))
    ).toThrow('expected_partial_claim')
  })
})

describe('confirmIdentityAssertion', () => {
  const labels = ['c2pa.actions.v2', 'c2pa.hash.data']
  const options = { role: ['cawg.creator'], x5chain: [leaf, root] }
  const signature = new Uint8Array(64).fill(7)
  const info = () => decodeSigStructure(sigStructure(labels, options))

  /** A COSE_Sign1 (tag 18 by hand, as c2pa-rs writes it) and the assertion around it. */
  function assertion(
    change: {
      protected?: Uint8Array
      unprotected?: Record<string, unknown>
      payload?: unknown
      signature?: Uint8Array
      signerPayload?: unknown
      pad1?: Uint8Array
      pad2?: Uint8Array | null
      extra?: Record<string, unknown>
    } = {}
  ) {
    const body = encode([
      change.protected ?? protectedHeader(options),
      change.unprotected ?? {},
      change.payload === undefined ? null : change.payload,
      change.signature ?? signature,
    ])
    const cose = new Uint8Array([0xd2, ...body])
    // Key order differs from the Sig_structure's on purpose: maps compare by content.
    const payload = change.signerPayload ?? { role: options.role, ...signerPayload(labels) }
    return new Uint8Array(
      encode({
        signer_payload: payload,
        signature: cose,
        pad1: change.pad1 ?? new Uint8Array(16),
        ...(change.pad2 === null ? {} : { pad2: change.pad2 ?? new Uint8Array(3) }),
        ...change.extra,
      })
    )
  }

  test('confirms the assertion the wallet signed, with or without pad2', () => {
    expect(() => confirmIdentityAssertion(assertion(), info(), signature)).not.toThrow()
    expect(() => confirmIdentityAssertion(assertion({ pad2: null }), info(), signature)).not.toThrow()
  })

  test('allows a time-stamp in the unprotected header, nothing else', () => {
    const tst = { sigTst2: { tstTokens: [] } }
    expect(() => confirmIdentityAssertion(assertion({ unprotected: tst }), info(), signature)).not.toThrow()
    expect(() => confirmIdentityAssertion(assertion({ unprotected: { kid: 'x' } }), info(), signature)).toThrow(
      'unprotected'
    )
  })

  test('refuses another signer_payload, protected header or signature', () => {
    const other = signerPayload(['c2pa.hash.data'], options)
    expect(() => confirmIdentityAssertion(assertion({ signerPayload: other }), info(), signature)).toThrow(
      'signer_payload'
    )
    expect(() =>
      confirmIdentityAssertion(assertion({ protected: protectedHeader({ x5chain: [leaf] }) }), info(), signature)
    ).toThrow('protected header')
    expect(() => confirmIdentityAssertion(assertion(), info(), new Uint8Array(64))).toThrow('signature')
  })

  test('refuses an embedded payload, non-zero pads and extra fields', () => {
    expect(() => confirmIdentityAssertion(assertion({ payload: new Uint8Array(2) }), info(), signature)).toThrow(
      'detached'
    )
    expect(() => confirmIdentityAssertion(assertion({ pad1: new Uint8Array([0, 1]) }), info(), signature)).toThrow(
      'pad1'
    )
    expect(() => confirmIdentityAssertion(assertion({ extra: { note: 'x' } }), info(), signature)).toThrow('note')
  })

  test('refuses a signature that is not a tagged COSE_Sign1', () => {
    const untagged = encode({
      signer_payload: signerPayload(labels, options),
      signature: encode([1, 2]),
      pad1: new Uint8Array(1),
    })
    expect(() => confirmIdentityAssertion(new Uint8Array(untagged), info(), signature)).toThrow('COSE_Sign1')
  })
})

import { ed25519 } from '@noble/curves/ed25519.js'

import card from './citizen-card.json'

// As in Hermes: no crypto.subtle, no randomUUID. The libraries must run on what webcrypto.ts installs.
const nodeCrypto = globalThis.crypto
Object.defineProperty(globalThis, 'crypto', {
  configurable: true,
  value: { getRandomValues: (array: Uint8Array<ArrayBuffer>) => nodeCrypto.getRandomValues(array) },
})

/* eslint-disable @typescript-eslint/no-require-imports */
const { subtlePolyfill } =
  require('../../../src/modules/utopia-credentials/webcrypto') as typeof import('../../../src/modules/utopia-credentials/webcrypto')
const credentials =
  require('../../../src/modules/utopia-credentials/credentials') as typeof import('../../../src/modules/utopia-credentials/credentials')
const { createDocumentLoader } =
  require('../../../src/modules/utopia-credentials/documents') as typeof import('../../../src/modules/utopia-credentials/documents')
/* eslint-enable @typescript-eslint/no-require-imports */

const { deriveCredential, verifyBaseCredential, verifyCredential, signPresentation } = credentials
type Credential = import('../../../src/modules/utopia-credentials/credentials').Credential

const signed = card.credential as unknown as Credential
const did = signed.credentialSubject.id as string
const issuer = card.issuerDidDocument.id
const loader = createDocumentLoader({
  fetchContext: async (url) => {
    if (url !== card.contextUrl) throw new Error(`unexpected context ${url}`)
    return card.context
  },
})
const documentLoader: typeof loader = async (url) => {
  if (!url.startsWith(issuer)) return loader(url)
  const method = card.issuerDidDocument.verificationMethod.find((m) => m.id === url)
  const document = method ? { '@context': 'https://w3id.org/security/multikey/v1', ...method } : card.issuerDidDocument
  return { contextUrl: null, documentUrl: url, document }
}
const signer = {
  algorithm: 'Ed25519',
  id: `${did}#${did.slice('did:key:'.length)}`,
  sign: async ({ data }: { data: Uint8Array }) => ed25519.sign(data, new Uint8Array(32).fill(7)),
}
const number = () => deriveCredential(signed, ['/credentialSubject/citizen_number'], documentLoader)

test('the libraries run without the engine’s own crypto.subtle', () => {
  expect((globalThis.crypto.subtle as unknown as typeof subtlePolyfill).importKey).toBe(subtlePolyfill.importKey)
})

test('the issuer’s signature on a stored credential is checked', async () => {
  await expect(verifyBaseCredential(signed, documentLoader)).resolves.toBeUndefined()
  const changed = { ...signed, credentialSubject: { ...signed.credentialSubject, given_name: 'Eve' } }
  await expect(verifyBaseCredential(changed, documentLoader)).rejects.toThrow()
})

test('a derived credential shows the chosen claim and nothing else about the person', async () => {
  const derived = await number()
  expect(derived.credentialSubject).toEqual({ id: did, citizen_number: 'UT-12345678' })
  expect(JSON.stringify(derived)).not.toMatch(/Starling|1990|image\/png/)
  await expect(verifyCredential(derived, documentLoader)).resolves.toBeUndefined()
})

test('a changed claim, holder, expiry or issuer breaks a derived credential', async () => {
  const derived = await number()
  for (const change of [
    { credentialSubject: { ...derived.credentialSubject, citizen_number: 'UT-00000000' } },
    { credentialSubject: { ...derived.credentialSubject, id: 'did:key:z6MkThief' } },
    { validUntil: '2099-01-01T00:00:00Z' },
    { issuer: did },
  ]) {
    await expect(verifyCredential({ ...derived, ...change }, documentLoader)).rejects.toThrow()
  }
})

test('a presentation names its challenge and domain, and is signed by the holder', async () => {
  const presentation = await signPresentation({
    credentials: [await number()],
    signer,
    challenge: 'c-1',
    domain: 'id.utopia-world.dev',
    documentLoader,
  })
  expect(presentation.holder).toBe(did)
  expect(presentation.proof).toMatchObject({
    cryptosuite: 'eddsa-rdfc-2022',
    proofPurpose: 'authentication',
    challenge: 'c-1',
    domain: 'id.utopia-world.dev',
  })
})

describe('the crypto.subtle stand-in agrees with the real one', () => {
  const data = new TextEncoder().encode('utopia')
  const same = (a: ArrayBuffer, b: ArrayBuffer) => expect(Buffer.from(a).toString('hex')).toBe(Buffer.from(b).toString('hex'))

  test('digests', async () => {
    for (const name of ['SHA-256', 'SHA-384', 'SHA-512']) {
      same(await subtlePolyfill.digest(name, data), await nodeCrypto.subtle.digest(name, data))
    }
    await expect(subtlePolyfill.digest('SHA-1', data)).rejects.toThrow('not supported')
  })

  test('HMAC', async () => {
    const algorithm = { name: 'HMAC', hash: 'SHA-256' }
    const raw = new Uint8Array(32).fill(3)
    const ours = await subtlePolyfill.importKey('raw', raw, algorithm, true, ['sign'])
    const theirs = await nodeCrypto.subtle.importKey('raw', raw, algorithm, true, ['sign'])
    same(await subtlePolyfill.sign('HMAC', ours, data), await nodeCrypto.subtle.sign('HMAC', theirs, data))
    same(await subtlePolyfill.exportKey('raw', ours) as ArrayBuffer, raw.buffer)
  })

  test('P-256 signatures: accepted when right, refused when the data, signature or length is wrong', async () => {
    const algorithm = { name: 'ECDSA', namedCurve: 'P-256' }
    const verifying = { name: 'ECDSA', hash: { name: 'SHA-256' } }
    const pair = (await nodeCrypto.subtle.generateKey(algorithm, true, ['sign', 'verify'])) as { publicKey: CryptoKey; privateKey: CryptoKey }
    const spki = await nodeCrypto.subtle.exportKey('spki', pair.publicKey)
    const key = await subtlePolyfill.importKey('spki', spki, algorithm, true, ['verify'])
    const { x, y } = await nodeCrypto.subtle.exportKey('jwk', pair.publicKey)
    expect(await subtlePolyfill.exportKey('jwk', key)).toMatchObject({ kty: 'EC', crv: 'P-256', x, y })
    // About half of these have a high s
    for (let i = 0; i < 12; i++) {
      const signature = new Uint8Array(await nodeCrypto.subtle.sign(verifying, pair.privateKey, data))
      expect(await subtlePolyfill.verify(verifying, key, signature, data)).toBe(true)
      expect(await subtlePolyfill.verify(verifying, key, signature, new Uint8Array(6))).toBe(false)
      expect(await subtlePolyfill.verify(verifying, key, signature.slice(1), data)).toBe(false)
      signature[40] ^= 1
      expect(await subtlePolyfill.verify(verifying, key, signature, data)).toBe(false)
    }
  })

  test('a point that is not on the curve is refused', async () => {
    const spki = new Uint8Array(91).fill(1)
    spki[26] = 4
    await expect(
      subtlePolyfill.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify'])
    ).rejects.toThrow()
  })
})

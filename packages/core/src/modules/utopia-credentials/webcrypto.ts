// The few WebCrypto calls the Data Integrity libraries make, for JavaScript engines without them (Hermes):
// SHA-2 digests, HMAC-SHA-256, and checking ECDSA P-256 signatures, all with @noble. Nothing here holds or makes a
// private key: the wallet's own signatures come from Credo's key store.
//
// Import this before the libraries: they read globalThis.crypto when they load. Where crypto.subtle is complete
// (Node), it changes nothing.
import 'react-native-get-random-values'

import { p256 } from '@noble/curves/nist.js'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js'

type Bytes = ArrayBuffer | ArrayBufferView
type Algorithm = string | { name: string; namedCurve?: string; hash?: string | { name: string } }

class PolyfilledCryptoKey {
  public constructor(
    public readonly type: 'secret' | 'public',
    public readonly algorithm: { name: string; namedCurve?: string; hash?: { name: string } },
    public readonly extractable: boolean,
    public readonly usages: string[],
    public readonly raw: Uint8Array
  ) {}
}

const HASHES = { 'SHA-256': sha256, 'SHA-384': sha384, 'SHA-512': sha512 } as const
// The DER in front of a P-256 public key in a SubjectPublicKeyInfo: 26 bytes, whether the point is compressed or not
const P256_SPKI_PREFIX = 26

const bytesOf = (data: Bytes) =>
  ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data)
const bufferOf = (bytes: Uint8Array) => bytes.slice().buffer
const nameOf = (algorithm: Algorithm) => (typeof algorithm === 'string' ? algorithm : algorithm.name)
const hashOf = (algorithm: Algorithm) => {
  const hash = typeof algorithm === 'string' ? undefined : algorithm.hash
  return typeof hash === 'string' ? hash : hash?.name
}
const unsupported = (what: string) => new Error(`crypto.subtle: ${what} is not supported in this app`)

/** The implementation, exported so that tests can run the libraries on it where crypto.subtle exists. */
export const subtlePolyfill = {
  async digest(algorithm: Algorithm, data: Bytes) {
    const hash = HASHES[nameOf(algorithm).toUpperCase() as keyof typeof HASHES]
    if (!hash) throw unsupported(nameOf(algorithm))
    return bufferOf(hash(bytesOf(data)))
  },
  async importKey(format: string, data: Bytes, algorithm: Algorithm, extractable: boolean, usages: string[]) {
    if (format === 'raw' && nameOf(algorithm) === 'HMAC' && hashOf(algorithm) === 'SHA-256') {
      const hmacAlgorithm = { name: 'HMAC', hash: { name: 'SHA-256' } }
      return new PolyfilledCryptoKey('secret', hmacAlgorithm, extractable, usages, bytesOf(data).slice())
    }
    const curve = typeof algorithm === 'string' ? undefined : algorithm.namedCurve
    if (format === 'spki' && nameOf(algorithm) === 'ECDSA' && curve === 'P-256') {
      // fromBytes refuses anything that isn't a point on the curve
      const point = p256.Point.fromBytes(bytesOf(data).slice(P256_SPKI_PREFIX))
      const ecdsaAlgorithm = { name: 'ECDSA', namedCurve: 'P-256' }
      return new PolyfilledCryptoKey('public', ecdsaAlgorithm, extractable, usages, point.toBytes(false))
    }
    throw unsupported(`importing a ${nameOf(algorithm)} ${format} key`)
  },
  async exportKey(format: string, key: PolyfilledCryptoKey) {
    if (!key.extractable) throw new Error('the key is not extractable')
    if (format === 'raw') return bufferOf(key.raw)
    if (format === 'jwk' && key.algorithm.name === 'ECDSA') {
      const coordinate = (from: number) =>
        Buffer.from(key.raw.slice(from, from + 32))
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_')
          .replace(/=+$/, '')
      return { kty: 'EC', crv: 'P-256', x: coordinate(1), y: coordinate(33), ext: true, key_ops: key.usages }
    }
    throw unsupported(`exporting a ${key.algorithm.name} key as ${format}`)
  },
  async sign(algorithm: Algorithm, key: PolyfilledCryptoKey, data: Bytes) {
    if (nameOf(algorithm) !== 'HMAC' || key.algorithm.name !== 'HMAC') throw unsupported(`signing with ${nameOf(algorithm)}`)
    return bufferOf(hmac(sha256, key.raw, bytesOf(data)))
  },
  async verify(algorithm: Algorithm, key: PolyfilledCryptoKey, signature: Bytes, data: Bytes) {
    if (nameOf(algorithm) !== 'ECDSA' || key.algorithm.name !== 'ECDSA' || hashOf(algorithm) !== 'SHA-256') {
      throw unsupported(`verifying ${nameOf(algorithm)}`)
    }
    const bytes = bytesOf(signature)
    if (bytes.length !== 64) return false
    // WebCrypto signatures may have a high s, which noble refuses by default
    return p256.verify(bytes, bytesOf(data), key.raw, { prehash: true, lowS: false, format: 'compact' })
  },
}

const randomUUID = () => {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 0x0f) | 0x40
  b[8] = (b[8] & 0x3f) | 0x80
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

type Global = { crypto: Record<string, unknown>; CryptoKey?: unknown }

export function installWebCrypto(target = globalThis as unknown as Global) {
  const subtle = (target.crypto.subtle ?? {}) as Record<string, unknown>
  if (typeof subtle.importKey !== 'function') {
    // Credo's React Native package may have put a digest there: keep it
    Object.assign(target.crypto, { subtle: { ...subtlePolyfill, ...subtle }, CryptoKey: PolyfilledCryptoKey })
  }
  if (typeof target.crypto.randomUUID !== 'function') Object.assign(target.crypto, { randomUUID })
}

installWebCrypto()

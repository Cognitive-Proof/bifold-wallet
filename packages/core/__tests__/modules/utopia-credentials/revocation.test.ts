import { p256 } from '@noble/curves/nist.js'
import { gzip } from 'pako'

import card from './citizen-card.json'

// As in Hermes: see credentials.test.ts
const nodeCrypto = globalThis.crypto
Object.defineProperty(globalThis, 'crypto', {
  configurable: true,
  value: { getRandomValues: (array: Uint8Array<ArrayBuffer>) => nodeCrypto.getRandomValues(array) },
})

/* eslint-disable @typescript-eslint/no-require-imports */
const { UtopiaWallet } =
  require('../../../src/modules/utopia-credentials/UtopiaWallet') as typeof import('../../../src/modules/utopia-credentials/UtopiaWallet')
const { revocationEntry } =
  require('../../../src/modules/utopia-credentials/revocation') as typeof import('../../../src/modules/utopia-credentials/revocation')
const { DataIntegrityProof } = require('@digitalbazaar/data-integrity') as typeof import('@digitalbazaar/data-integrity')
const { cryptosuite } =
  require('@digitalbazaar/ecdsa-rdfc-2019-cryptosuite') as typeof import('@digitalbazaar/ecdsa-rdfc-2019-cryptosuite')
const { createDocumentLoader } =
  require('../../../src/modules/utopia-credentials/documents') as typeof import('../../../src/modules/utopia-credentials/documents')
const jsigs = require('jsonld-signatures') as typeof import('jsonld-signatures').default
const { base58 } = require('@scure/base') as { base58: { encode(bytes: Uint8Array): string } }
/* eslint-enable @typescript-eslint/no-require-imports */

type Json = Record<string, unknown>
type Record_ = { id: string; content: Json; tags: Json; getTags(): Json }

const issuer = 'did:web:citizens.utopia-world.dev'
const url = 'https://citizens.utopia-world.dev/status/1'
const INDEX = 7 // the card's
const type = 'https://citizens.utopia-world.dev/credentials/CitizenCard/v1'
const HOUR = 3_600_000
const at = (ms: number) => new Date(Date.now() + ms).toISOString()

const secret = new Uint8Array(32).fill(9)
const publicKeyMultibase = `z${base58.encode(new Uint8Array([0x80, 0x24, ...p256.getPublicKey(secret)]))}`
const didDocument = (did: string) => ({
  '@context': ['https://www.w3.org/ns/did/v1', 'https://w3id.org/security/multikey/v1'],
  id: did,
  verificationMethod: [{ id: `${did}#key-1`, type: 'Multikey', controller: did, publicKeyMultibase }],
  assertionMethod: [`${did}#key-1`],
})
const encoded = (revoked: number[]) => {
  const bits = new Uint8Array(16_384)
  for (const index of revoked) bits[index >> 3] |= 0x80 >> index % 8
  return `u${Buffer.from(gzip(bits)).toString('base64url')}`
}
const list = async (revoked: number[], change: Json = {}, subject: Json = {}, signedBy = issuer) =>
  (await jsigs.sign(
    {
      '@context': ['https://www.w3.org/ns/credentials/v2'],
      id: url,
      type: ['VerifiableCredential', 'BitstringStatusListCredential'],
      credentialSubject: {
        id: `${url}#list`,
        type: 'BitstringStatusList',
        statusPurpose: 'revocation',
        encodedList: encoded(revoked),
        ...subject,
      },
      issuer,
      validFrom: at(-HOUR),
      validUntil: at(HOUR),
      ...change,
    },
    {
      suite: new DataIntegrityProof({
        cryptosuite,
        signer: {
          algorithm: 'P-256',
          id: `${signedBy}#key-1`,
          sign: async ({ data }: { data: Uint8Array }) => p256.sign(data, secret, { format: 'compact' }),
        },
      } as never),
      purpose: new jsigs.purposes.AssertionProofPurpose(),
      documentLoader: createDocumentLoader({ fetchContext: async (u) => Promise.reject(new Error(u)) }),
    }
  )) as Json

let published: unknown
let requests: string[]
const wallet = () => {
  const store = new Map<string, Record_>()
  const add = (id: string, receivedAt: string) => {
    const content = { credential: card.credential, types: [type], receivedAt }
    const tags = { kind: 'utopia-credential' }
    store.set(id, { id, content, tags, getTags: () => tags })
  }
  add('c1', '2026-01-01')
  const records = {
    findById: async (id: string) => store.get(id) ?? null,
    findAllByQuery: async () => [...store.values()],
    update: async (record: Record_) => void store.set(record.id, record),
  }
  const context = { dependencyManager: { resolve: () => records } }
  return { add, store, wallet: new UtopiaWallet(context as never) }
}

let now: number
beforeEach(() => {
  now = Date.parse('2026-12-23T12:00:00Z')
  jest.spyOn(Date, 'now').mockImplementation(() => now)
  requests = []
  globalThis.fetch = jest.fn(async (input: string) => {
    requests.push(input)
    if (published instanceof Error) throw published
    const did = /^https:\/\/(.+)\/\.well-known\/did\.json$/.exec(input)?.[1]
    const body = did ? didDocument(`did:web:${did}`) : published
    return { ok: true, status: 200, text: async () => JSON.stringify(body) }
  }) as never
})

test('a revoked credential is found, and stays revoked without asking again', async () => {
  published = await list([INDEX])
  const { wallet: w } = wallet()
  expect((await w.checkRevocation('c1'))?.revokedAt).toBeTruthy()
  expect((await w.credential('c1'))?.revokedAt).toBeTruthy()

  published = new Error('offline')
  const asked = requests.length
  expect((await w.checkRevocation('c1'))?.revokedAt).toBeTruthy()
  expect(requests).toHaveLength(asked)
})

test('its neighbours’ revocation is not its own', async () => {
  published = await list([INDEX - 1, INDEX + 1, 0, 131_071])
  expect((await wallet().wallet.checkRevocation('c1'))?.revokedAt).toBeUndefined()
})

test('the request names the list, not the credential, and one answer serves all of an issuer’s credentials', async () => {
  published = await list([])
  const { add, wallet: w } = wallet()
  add('c2', '2026-02-01')
  await Promise.all([w.checkRevocation('c1'), w.checkRevocation('c2')])
  expect(requests.filter((r) => r.includes('/status/'))).toEqual([url])
})

test('a revocation shows once the list is a minute old', async () => {
  published = await list([])
  const { wallet: w } = wallet()
  expect((await w.checkRevocation('c1'))?.revokedAt).toBeUndefined()
  published = await list([INDEX])
  expect((await w.checkRevocation('c1'))?.revokedAt).toBeUndefined()
  now += 61_000
  expect((await w.checkRevocation('c1'))?.revokedAt).toBeTruthy()
})

describe('a list that cannot be trusted marks nothing', () => {
  const other = 'did:web:shop.example'
  const cases: [string, () => Promise<unknown>, string | RegExp][] = [
    ['unreachable', async () => new Error('offline'), 'offline'],
    [
      'changed after signing',
      async () => {
        const signed = await list([])
        return { ...signed, credentialSubject: { ...(signed.credentialSubject as Json), encodedList: encoded([INDEX]) } }
      },
      /signature|verif/i,
    ],
    ['by another issuer', () => list([INDEX], { issuer: other }, {}, other), 'another issuer'],
    ['signed by another', () => list([INDEX], {}, {}, other), 'not by the issuer'],
    ['another list', () => list([INDEX], { id: `${url}2` }), 'another one'],
    ['about suspension', () => list([INDEX], {}, { statusPurpose: 'suspension' }), 'not about revocation'],
    ['out of date', () => list([INDEX], { validUntil: at(-1000) }), 'not current'],
    ['unsigned', async () => ({ ...(await list([INDEX])), proof: undefined }), 'no proof'],
    ['not packed', () => list([INDEX], {}, { encodedList: 'uAAAA' }), 'Unreadable'],
    ['cut short', () => list([], {}, { encodedList: encoded([INDEX]).slice(0, 29) }), 'Unreadable'],
    ['too short for the credential', () => list([], {}, { encodedList: `u${Buffer.from(gzip(new Uint8Array(0))).toString('base64url')}` }), /Unreadable|no such/],
    [
      'far too large',
      () => list([], {}, { encodedList: `u${Buffer.from(gzip(new Uint8Array(5 * 1024 * 1024))).toString('base64url')}` }),
      'too large',
    ],
  ]
  test.each(cases)('%s', async (_, make, message) => {
    published = await make()
    const { wallet: w } = wallet()
    await expect(w.checkRevocation('c1')).rejects.toThrow(message)
    expect((await w.credential('c1'))?.revokedAt).toBeUndefined()

    // The failure isn't kept
    published = await list([INDEX])
    expect((await w.checkRevocation('c1'))?.revokedAt).toBeTruthy()
  })
})

test('a request gets a credential that is not revoked, also when a revoked one is newer', async () => {
  const query = [{ type, reason: 'Sign in', reveal: ['/credentialSubject/citizen_number'] }]
  const { add, store, wallet: w } = wallet()
  add('c2', '2026-02-01')
  const revoke = (id: string) => (store.get(id)!.content.revokedAt = at(0))
  expect((await w.preview(query))[0]).toMatchObject({ credentialId: 'c2' })
  revoke('c2')
  const [second] = await w.preview(query)
  expect(second.credentialId).toBe('c1')
  expect(second.revoked).toBeUndefined()
  // With nothing better, the person sees that it is revoked
  revoke('c1')
  expect((await w.preview(query))[0]).toMatchObject({ credentialId: 'c2', revoked: true })
})

test('a credential without a published status is left alone', async () => {
  expect(revocationEntry({})).toBeUndefined()
  expect(() => revocationEntry({ credentialStatus: { type: 'BitstringStatusListEntry', statusPurpose: 'revocation' } })).toThrow()
})

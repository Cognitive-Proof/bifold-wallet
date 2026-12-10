import { createHash } from 'node:crypto'

import {
  addProof,
  ed25519Jwk,
  isEd25519DidKey,
  privateTermsDigest,
  verifyProofs,
  walletKeySigner,
} from '../../../src/modules/cawg-signoff'
import { jcs } from '../../../src/modules/cawg-cert-enroll'
import { fakeAgentContext } from '../../helpers/cawgSignoff'

const { agentContext, newKey } = fakeAgentContext()
const alice = newKey('alice')
const bob = newKey('bob')

const credential = {
  '@context': ['https://www.w3.org/ns/credentials/v2'],
  type: ['VerifiableCredential'],
  issuer: alice.didKey,
  credentialSubject: { id: 'mailto:alice@example.com', note: 'été' },
}

describe('eddsa-jcs-2022 proofs', () => {
  test('a proof added by a key verifies, and the rest of the credential is unchanged', async () => {
    const signed = await addProof(credential, alice)
    const { proof, ...rest } = signed
    expect(rest).toEqual(credential)
    expect(proof).toEqual([
      expect.objectContaining({
        type: 'DataIntegrityProof',
        cryptosuite: 'eddsa-jcs-2022',
        verificationMethod: alice.kid,
        proofPurpose: 'assertionMethod',
        proofValue: expect.stringMatching(/^z/),
      }),
    ])
    expect(await verifyProofs(agentContext, signed)).toEqual([{ signer: alice.didKey, valid: true }])
  })

  test('proofs make a proof set, each over the credential without proofs', async () => {
    const both = await addProof(await addProof(credential, alice), bob)
    expect(await verifyProofs(agentContext, both)).toEqual([
      { signer: alice.didKey, valid: true },
      { signer: bob.didKey, valid: true },
    ])
  })

  test('a changed credential no longer verifies', async () => {
    const signed = await addProof(credential, alice)
    const changed = { ...signed, credentialSubject: { id: 'mailto:mallory@example.com' } }
    expect(await verifyProofs(agentContext, changed)).toEqual([{ signer: alice.didKey, valid: false }])
  })

  test('a proof naming another key, or another cryptosuite, does not verify', async () => {
    const signed = await addProof(credential, alice)
    const proof = (signed.proof as Record<string, unknown>[])[0]
    const otherKey = { ...signed, proof: [{ ...proof, verificationMethod: bob.kid }] }
    const otherSuite = { ...signed, proof: [{ ...proof, cryptosuite: 'eddsa-rdfc-2022' }] }
    expect((await verifyProofs(agentContext, otherKey))[0].valid).toBe(false)
    expect((await verifyProofs(agentContext, otherSuite))[0].valid).toBe(false)
  })

  test('the wallet key signer signs with the stored key', async () => {
    const signer = walletKeySigner(agentContext, 'alice', alice.didKey)
    const signed = await addProof(credential, signer)
    expect((await verifyProofs(agentContext, signed))[0].valid).toBe(true)
  })
})

describe('did:key', () => {
  test('an Ed25519 did:key or its verification method gives its public JWK', () => {
    expect(ed25519Jwk(alice.kid)).toEqual({ kty: 'OKP', crv: 'Ed25519', x: expect.any(String) })
    expect(isEd25519DidKey(alice.didKey)).toBe(true)
  })

  test('anything else is not an Ed25519 did:key', () => {
    expect(isEd25519DidKey('did:web:example.com')).toBe(false)
    expect(isEd25519DidKey('did:key:zQ3shokFTS3brHcDQrn82RUDfCZESWL1ZdCEJwekUDPQiYBme')).toBe(false)
    expect(isEd25519DidKey('')).toBe(false)
  })
})

describe('privateTermsDigest', () => {
  test('is base64(SHA-256(salt || JCS(agreement)))', () => {
    const salt = Buffer.from('0123456789abcdef').toString('base64')
    const agreement = { fee: 100, territory: 'worldwide' }
    const expected = createHash('sha256').update(Buffer.from(salt, 'base64')).update(jcs(agreement)).digest('base64')
    expect(privateTermsDigest(salt, agreement)).toBe(expected)
  })
})

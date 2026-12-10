import { createPublicKey, generateKeyPairSync, type KeyObject, sign, verify } from 'node:crypto'

import { type AgentContext, DidKey, Kms } from '@credo-ts/core'

import type { DidKeySigner } from '../../src/modules/cawg-signoff'

/** A key manager over Node's Ed25519: keys made with `newKey`, signing by key id, verifying by public JWK. */
export function fakeAgentContext() {
  const keys = new Map<string, KeyObject>()
  const kms = {
    sign: async ({ keyId, data }: { keyId: string; data: Uint8Array }) => {
      const key = keys.get(keyId)
      if (!key) throw new Error(`no key ${keyId}`)
      return { signature: new Uint8Array(sign(null, data, key)) }
    },
    verify: async ({
      key,
      data,
      signature,
    }: {
      key: { publicJwk: Kms.KmsJwkPublicOkp }
      data: Uint8Array
      signature: Uint8Array
    }) => {
      const publicKey = createPublicKey({ key: { ...key.publicJwk }, format: 'jwk' })
      return { verified: verify(null, data, publicKey, signature) }
    },
  }
  const agentContext = {
    dependencyManager: {
      resolve: (token: unknown) => {
        if (token === Kms.KeyManagementApi) return kms
        throw new Error('unexpected resolve')
      },
    },
  } as unknown as AgentContext

  /** A new Ed25519 key: its id, did:key and a signer. */
  const newKey = (keyId: string): DidKeySigner & { keyId: string } => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519')
    keys.set(keyId, privateKey)
    const x = publicKey.export({ format: 'jwk' }).x as string
    const didKey = new DidKey(Kms.PublicJwk.fromPublicJwk({ kty: 'OKP', crv: 'Ed25519', x })).did
    return {
      keyId,
      didKey,
      kid: `${didKey}#${didKey.slice('did:key:'.length)}`,
      sign: async (data) => new Uint8Array(sign(null, data, privateKey)),
    }
  }

  return { agentContext, newKey }
}

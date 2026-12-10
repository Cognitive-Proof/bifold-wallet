import { generateKeyPairSync, sign, verify } from 'node:crypto'

import {
  attachProof,
  certificateFingerprint,
  isCertEnrollInvitationUrl,
  jcs,
  keyFingerprint,
  pemCertificates,
  PRIOR_PROOF_ID,
  PROOF_ID,
  PROOF_STATEMENT_TYPE,
} from '../../../src/modules/cawg-cert-enroll'

const b64url = (data: string | Uint8Array) => Buffer.from(data).toString('base64url')

describe('jcs', () => {
  test('sorts object keys and writes values as JSON does', () => {
    expect(jcs({ b: [3, { z: null, a: true }], a: 'x', c: 1e21, d: 0.5 })).toBe(
      '{"a":"x","b":[3,{"a":true,"z":null}],"c":1e+21,"d":0.5}'
    )
  })

  test('sorts keys by UTF-16 code units and escapes strings', () => {
    expect(jcs({ é: 1, Z: 2, a: '"\n' })).toBe('{"Z":2,"a":"\\"\\n","é":1}')
  })

  test('leaves out undefined members', () => {
    expect(jcs({ a: undefined, b: 1 })).toBe('{"b":1}')
  })
})

describe('attachProof', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const signer = {
    kid: 'did:key:z6MkTest#z6MkTest',
    sign: async (data: Uint8Array) => new Uint8Array(sign(null, data, privateKey)),
  }
  const message = {
    id: 'resp-1',
    type: 'https://cawg.io/protocols/cawg-cert-enroll/1.0/response',
    thid: 'req-1',
    from: 'did:peer:wallet',
    to: ['did:peer:ca'],
    body: { nonce: 'n-1', code: '123456' },
  }

  test('signs a statement of the addressing and the body digest, with a detached EdDSA JWS', async () => {
    const proved = await attachProof(message, signer)
    const proof = proved.attachments?.find((a) => a.id === PROOF_ID)
    expect(proof?.media_type).toBe('application/json')
    const statement = proof?.data.json as Record<string, unknown>
    expect(statement).toEqual({
      type: PROOF_STATEMENT_TYPE,
      message: { id: 'resp-1', type: message.type, thid: 'req-1', from: 'did:peer:wallet', to: ['did:peer:ca'] },
      body_sha256: Buffer.from(require('node:crypto').createHash('sha256').update(jcs(message.body)).digest()).toString(
        'base64url'
      ),
      attachments_sha256: {},
    })

    const [header, payload, signature] = (proof?.data.jws as string).split('.')
    expect(payload).toBe('')
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'EdDSA', kid: signer.kid })
    const signingInput = Buffer.from(`${header}.${b64url(jcs(statement))}`)
    expect(verify(null, signingInput, publicKey, Buffer.from(signature, 'base64url'))).toBe(true)
  })

  test('a prior-proof signs the same statement as the proof', async () => {
    const proved = await attachProof(await attachProof(message, signer), signer, PRIOR_PROOF_ID)
    const [proof, prior] = [PROOF_ID, PRIOR_PROOF_ID].map((id) => proved.attachments?.find((a) => a.id === id))
    expect(prior?.data.json).toEqual(proof?.data.json)
  })

  test('covers the other attachments by digest', async () => {
    const data = { base64: 'AAEC' }
    const proved = await attachProof({ ...message, attachments: [{ id: 'csr', data }] }, signer)
    const statement = proved.attachments?.find((a) => a.id === PROOF_ID)?.data.json as {
      attachments_sha256: Record<string, string>
    }
    expect(Object.keys(statement.attachments_sha256)).toEqual(['csr'])
  })

  test('needs the addressing first', async () => {
    await expect(attachProof({ ...message, from: undefined }, signer)).rejects.toThrow('set from and to')
  })
})

describe('keyFingerprint', () => {
  test('is the 8 characters after did:key:z6Mk', () => {
    expect(keyFingerprint('did:key:z6MkvDqGT54cXesYGvABpF1UapVNwjCqRcafi4Px6Thv5T3Z')).toBe('vDqGT54c')
  })
})

describe('isCertEnrollInvitationUrl', () => {
  const invitation = (goalCode: string) => ({
    type: 'https://didcomm.org/out-of-band/2.0/invitation',
    id: 'inv-1',
    from: 'did:peer:2.example',
    body: { goal_code: goalCode, accept: ['didcomm/v2'] },
  })

  test('recognizes the goal code in an out-of-band 2.0 invitation (base64url, unpadded)', () => {
    const url = `http://localhost:4011/oob?_oob=${b64url(JSON.stringify(invitation('cawg.cert-enroll')))}`
    expect(isCertEnrollInvitationUrl(url)).toBe(true)
    expect(isCertEnrollInvitationUrl(`  ${url}\n`)).toBe(true)
  })

  test('recognizes padded base64 in an oob parameter', () => {
    const encoded = Buffer.from(JSON.stringify({ '@type': 'x', goal_code: 'cawg.cert-enroll' })).toString('base64')
    expect(isCertEnrollInvitationUrl(`https://ca.example/?oob=${encodeURIComponent(encoded)}`)).toBe(true)
  })

  test('other invitations and other text are not enrollment invitations', () => {
    expect(
      isCertEnrollInvitationUrl(`https://x.example?_oob=${b64url(JSON.stringify(invitation('aries.vc.issue')))}`)
    ).toBe(false)
    expect(isCertEnrollInvitationUrl('https://x.example?_oob=%%%')).toBe(false)
    expect(isCertEnrollInvitationUrl('not a url')).toBe(false)
    expect(isCertEnrollInvitationUrl('')).toBe(false)
  })
})

describe('pemCertificates and certificateFingerprint', () => {
  test('reads each certificate of a PEM chain, and fingerprints DER as base64url SHA-256', () => {
    const der = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5])]
    const pem = der
      .map((d) => `-----BEGIN CERTIFICATE-----\n${Buffer.from(d).toString('base64')}\n-----END CERTIFICATE-----\n`)
      .join('')
    expect(pemCertificates(pem)).toEqual(der)
    expect(certificateFingerprint(der[0])).toBe(
      require('node:crypto').createHash('sha256').update(der[0]).digest().toString('base64url')
    )
  })
})

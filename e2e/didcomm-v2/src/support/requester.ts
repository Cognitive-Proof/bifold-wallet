// A service that asks wallets for CAWG sign-offs (draft revision 3): credo-cawg's requester, its did:web on this
// machine, and as much of a C2PA library as makes something to sign.
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

import { CawgSignoffRequester, CawgSignoffRequesterModule, type SignoffSigner } from '@cognitive-proof/credo-cawg'
import { AskarModule } from '@credo-ts/askar'
import { Agent } from '@credo-ts/core'
import { DidCommModule, DidCommWsOutboundTransport } from '@credo-ts/didcomm'
import { agentDependencies, DidCommWsInboundTransport } from '@credo-ts/node'
import { askarNodeJS } from '@openwallet-foundation/askar-nodejs'
import { Encoder } from 'cbor-x'

import { freePort } from './agents'

/** Plain CBOR in its shortest form, as C2PA libraries write it: without these cbor-x tags maps and pads their lengths,
 *  which Open Wallet refuses. */
const cbor = new Encoder({ useRecords: false, useTag259ForMaps: false, variableMapSize: true })
const encode = (value: unknown) => cbor.encode(value)

const REGISTRY = 'cawg.registry'
const content = { registries: [{ url: 'https://film-registry.example/f/arqwmiAVdD' }] }

const sha256 = (bytes: Uint8Array) => new Uint8Array(createHash('sha256').update(bytes).digest())

const box = (type: string, ...parts: Uint8Array[]) => {
  const body = Buffer.concat(parts)
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length + 8)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}

/** The CBOR assertion's JUMBF superbox payload: what its hashed URI covers. */
function registryPayload() {
  const uuid = Buffer.from('63626f7200110010800000aa00389b71', 'hex')
  const description = box('jumd', uuid, Buffer.from([0x03]), Buffer.from(`${REGISTRY}\0`))
  return new Uint8Array(Buffer.concat([description, box('cbor', encode(content))]))
}

/** The Sig_structure of an identity assertion by `signer`, and the assertion once signed. */
function identityAssertion(signer: SignoffSigner, registry: Uint8Array, role: string[]) {
  const hashes = {
    'c2pa.actions.v2': new Uint8Array(32),
    [REGISTRY]: sha256(registry),
    'c2pa.hash.data': sha256(registry),
  }
  const payload = {
    referenced_assertions: Object.entries(hashes).map(([label, hash]) => ({
      url: `self#jumbf=/c2pa/urn:c2pa:1234/c2pa.assertions/${label}`,
      hash: Buffer.from(hash),
    })),
    sig_type: 'cawg.x509.cose',
    role,
  }
  const headers = new Map<number, unknown>([
    [1, -8],
    [33, signer.chain.map((der) => Buffer.from(der))],
  ])
  const protectedHeader = encode(headers)
  return {
    toBeSigned: new Uint8Array(encode(['Signature1', protectedHeader, Buffer.alloc(0), encode(payload)])),
    finish: (signature: Uint8Array) =>
      new Uint8Array(
        encode({
          signer_payload: payload,
          signature: Buffer.concat([Buffer.from([0xd2]), encode([protectedHeader, {}, null, Buffer.from(signature)])]),
          pad1: Buffer.alloc(16),
        })
      ),
  }
}

export async function startRequester(acceptedRoot: Uint8Array) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const web = createServer((_, res) => res.setHeader('content-type', 'application/json').end(JSON.stringify(document)))
  await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve))
  const host = `127.0.0.1:${(web.address() as AddressInfo).port}`
  const did = `did:web:${encodeURIComponent(host)}`
  const kid = `${did}#key-1`
  const document = {
    id: did,
    assertionMethod: [
      { id: kid, type: 'JsonWebKey2020', controller: did, publicKeyJwk: publicKey.export({ format: 'jwk' }) },
    ],
  }

  const port = await freePort()
  const agent = new Agent({
    // The CA's CRL is on this machine, over http
    config: { allowInsecureHttpUrls: true },
    dependencies: agentDependencies,
    modules: {
      askar: new AskarModule({
        askar: askarNodeJS,
        store: { id: `requester-${port}`, key: 'requester', database: { type: 'sqlite', config: { inMemory: true } } },
      }),
      didcomm: new DidCommModule({
        endpoints: [`ws://127.0.0.1:${port}`],
        didcommVersions: ['v2'],
        transports: {
          inbound: [new DidCommWsInboundTransport({ port })],
          outbound: [new DidCommWsOutboundTransport()],
        },
        connections: { autoAcceptConnections: true, autoCreateConnectionOnFirstMessage: true },
      }),
      cawg: new CawgSignoffRequesterModule(),
    },
  })
  await agent.initialize()

  const role = ['cawg.creator']
  const ask = () =>
    CawgSignoffRequester.create(agent.context, {
      label: 'Film Registry',
      goal: 'Sign a video',
      domain: `http://${host}`,
      purpose: 'Sign clip.jpg as “Tide Lines”',
      requesterDid: did,
      requesterKey: { kid, sign: async (data) => new Uint8Array(sign(null, data, privateKey)) },
      asset: { format: 'image/jpeg', sha256: Buffer.alloc(32, 9).toString('base64url') },
      thumbnail: new Uint8Array([0xff, 0xd8, 0xff]),
      assertions: [
        { label: 'c2pa.actions.v2', summary: 'Opened' },
        { label: REGISTRY, summary: 'Belongs to a film', content },
      ],
      role,
      acceptedRoots: [acceptedRoot],
    })

  /** The service's side of an exchange, to the end. `forge` returns an identity assertion with another signature. */
  const see = async (exchange: CawgSignoffRequester, { forge = false } = {}) => {
    try {
      await exchange.connected()
      const signer = await exchange.consent()
      const payload = registryPayload()
      const { toBeSigned, finish } = identityAssertion(signer, payload, role)
      const signature = await exchange.sign(toBeSigned, { [REGISTRY]: payload })
      const identity = finish(forge ? signature.map((b) => b ^ 1) : signature)
      await exchange.ack({ asset: new Uint8Array([1]), manifestLabel: 'urn:c2pa:1234', identity })
      return signer
    } catch (error) {
      await exchange.fail(error)
      throw error
    }
  }
  const stop = async () => {
    await agent.shutdown()
    web.close()
  }
  return { agent, host, did, ask, see, stop }
}

export type Requester = Awaited<ReturnType<typeof startRequester>>

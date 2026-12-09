// An issuer on the BCovrin test ledger, for trying a credential offer over DIDComm v2 by hand in the Bifold app.
// Run it next to `npm run peers` (whose mediator the app should already use):
//
//   npm run bcovrin-issuer
//
// On first run it registers an endorser DID on BCovrin test through the ledger's public /register endpoint,
// keeping the seed in BCOVRIN_SEED_FILE so later runs reuse that DID. Each run writes a fresh schema and
// credential definition (the issuer's wallet is in memory), prints an out-of-band 2.0 invitation, and offers
// a credential to every connection it completes. Control server on http://127.0.0.1:4998:
//   curl 127.0.0.1:4998/state                          connections and credential exchanges
//   curl -X POST 127.0.0.1:4998/offer                  offer another credential on the latest connection
//   curl -X POST 127.0.0.1:4998/proof                  ask the latest connection to prove a name and age >= 18
//
// BCOVRIN_AUTO_OFFER=false skips the offer on connect, for a wallet that already holds a card from this DID.
//   curl -X POST 127.0.0.1:4998/invitation             a new invitation
import { createPrivateKey, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'

import { AnonCredsModule } from '@credo-ts/anoncreds'
import {
  AnonCredsDidCommCredentialFormatService,
  AnonCredsDidCommProofFormatService,
} from '@credo-ts/anoncreds/didcomm'
import { AskarModule } from '@credo-ts/askar'
import { Agent, DidsModule, KeyDidResolver, PeerDidResolver, TypedArrayEncoder } from '@credo-ts/core'
import {
  DidCommAutoAcceptCredential,
  DidCommConnectionEventTypes,
  type DidCommConnectionStateChangedEvent,
  DidCommCredentialEventTypes,
  type DidCommCredentialStateChangedEvent,
  DidCommAutoAcceptProof,
  DidCommCredentialV2Protocol,
  DidCommProofEventTypes,
  type DidCommProofStateChangedEvent,
  DidCommProofV2Protocol,
  DidCommDidExchangeState,
  DidCommHttpOutboundTransport,
  DidCommModule,
  DidCommWsOutboundTransport,
} from '@credo-ts/didcomm'
import { IndyVdrIndyDidRegistrar, IndyVdrIndyDidResolver, IndyVdrModule } from '@credo-ts/indy-vdr'
import { IndyVdrAnonCredsRegistry } from '@credo-ts/indy-vdr/anoncreds'
import { agentDependencies, DidCommHttpInboundTransport } from '@credo-ts/node'
import { anoncredsNodeJS } from '@hyperledger/anoncreds-nodejs'
import { indyVdr } from '@hyperledger/indy-vdr-nodejs'
import { askarNodeJS } from '@openwallet-foundation/askar-nodejs'

import ledgers from '../../../packages/core/src/configs/ledgers/indy/ledgers.json' with { type: 'json' }
import { freePort } from './support/agents'

const CONTROL_PORT = Number(process.env.BCOVRIN_CONTROL_PORT ?? 4998)
const SEED_FILE = process.env.BCOVRIN_SEED_FILE
const INVITATION_FILE = process.env.BCOVRIN_INVITATION_FILE
const REGISTER_URL = 'http://test.bcovrin.vonx.io/register'

const log = (...args: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...args)

// The same BCovrin test genesis Bifold ships, so issuer and wallet read the same ledger
const bcovrin = ledgers.find((ledger) => ledger.indyNamespace === 'bcovrin:test')
if (!bcovrin) throw new Error('No bcovrin:test ledger in Bifold ledgers.json')

const seed = SEED_FILE && existsSync(SEED_FILE) ? readFileSync(SEED_FILE, 'utf8').trim() : randomBytes(16).toString('hex')
if (seed.length !== 32) throw new Error('The seed must be 32 characters')

const port = await freePort('BCOVRIN_PORT')
const issuer = new Agent({
  dependencies: agentDependencies,
  modules: {
    askar: new AskarModule({
      askar: askarNodeJS,
      store: {
        id: `bcovrin-issuer-${crypto.randomUUID()}`,
        key: 'bcovrin',
        // A file, not memory: an in-memory store is lost after a while in a long-running process
        database: {
          type: 'sqlite',
          config: { path: join(mkdtempSync(join(tmpdir(), 'bifold-bcovrin-')), 'issuer.sqlite') },
        },
      },
    }),
    indyVdr: new IndyVdrModule({
      indyVdr,
      networks: [
        {
          isProduction: false,
          indyNamespace: bcovrin.indyNamespace,
          genesisTransactions: bcovrin.genesisTransactions,
          connectOnStartup: true,
        },
      ],
    }),
    anoncreds: new AnonCredsModule({ anoncreds: anoncredsNodeJS, registries: [new IndyVdrAnonCredsRegistry()] }),
    dids: new DidsModule({
      resolvers: [new IndyVdrIndyDidResolver(), new PeerDidResolver(), new KeyDidResolver()],
      registrars: [new IndyVdrIndyDidRegistrar()],
    }),
    didcomm: new DidCommModule({
      endpoints: [`http://127.0.0.1:${port}`],
      didcommVersions: ['v1', 'v2'],
      transports: {
        inbound: [new DidCommHttpInboundTransport({ port })],
        outbound: [new DidCommHttpOutboundTransport(), new DidCommWsOutboundTransport()],
      },
      connections: { autoAcceptConnections: true, autoCreateConnectionOnFirstMessage: true },
      credentials: {
        autoAcceptCredentials: DidCommAutoAcceptCredential.ContentApproved,
        credentialProtocols: [
          new DidCommCredentialV2Protocol({ credentialFormats: [new AnonCredsDidCommCredentialFormatService()] }),
        ],
      },
      proofs: {
        autoAcceptProofs: DidCommAutoAcceptProof.ContentApproved,
        proofProtocols: [new DidCommProofV2Protocol({ proofFormats: [new AnonCredsDidCommProofFormatService()] })],
      },
    }),
  },
})
await issuer.initialize()

// The Ed25519 key behind the seed, imported into the issuer's KMS
const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(seed, 'utf8')])
const privateJwk = createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }).export({ format: 'jwk' })
const { keyId } = await issuer.kms.importKey({
  privateJwk: { kty: 'OKP', crv: 'Ed25519', x: privateJwk.x as string, d: privateJwk.d as string },
})

if (!(SEED_FILE && existsSync(SEED_FILE))) {
  log('Registering an endorser DID on BCovrin test')
  const response = await fetch(REGISTER_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ seed, role: 'ENDORSER', alias: 'bifold-didcomm-v2-simulator-issuer' }),
  })
  if (!response.ok) throw new Error(`BCovrin register: ${response.status} ${await response.text()}`)
  log('BCovrin register:', await response.text())
  if (SEED_FILE) writeFileSync(SEED_FILE, seed)
}

// The nym is the first 16 bytes of the verkey, base58
const verkey = Buffer.from(privateJwk.x as string, 'base64url')
const nym = TypedArrayEncoder.toBase58(verkey.subarray(0, 16))
const issuerId = `did:indy:${bcovrin.indyNamespace}:${nym}`
await issuer.dids.import({ did: issuerId, keys: [{ kmsKeyId: keyId, didDocumentRelativeKeyId: '#verkey' }], overwrite: true })
log('Issuer DID:', issuerId)

const endorser = { endorserMode: 'internal' as const, endorserDid: issuerId }
const { schemaState } = await issuer.modules.anoncreds.registerSchema({
  schema: { issuerId, name: 'Simulator Test Card', version: `1.${Math.floor(Date.now() / 1000)}`, attrNames: ['name', 'age'] },
  options: endorser,
})
if (schemaState.state !== 'finished') throw new Error(`Schema: ${JSON.stringify(schemaState)}`)
log('Schema:', schemaState.schemaId)
const { credentialDefinitionState } = await issuer.modules.anoncreds.registerCredentialDefinition({
  credentialDefinition: { issuerId, schemaId: schemaState.schemaId, tag: 'default' },
  options: { ...endorser, supportRevocation: false },
})
if (credentialDefinitionState.state !== 'finished') {
  throw new Error(`Credential definition: ${JSON.stringify(credentialDefinitionState)}`)
}
const credentialDefinitionId = credentialDefinitionState.credentialDefinitionId
log('Credential definition:', credentialDefinitionId)

let latestConnectionId: string | undefined

async function offer(connectionId: string) {
  const record = await issuer.modules.didcomm.credentials.offerCredential({
    connectionId,
    protocolVersion: 'v2',
    comment: 'A test card from the BCovrin simulator issuer',
    credentialFormats: {
      anoncreds: {
        credentialDefinitionId,
        attributes: [
          { name: 'name', value: 'Simulator Tester' },
          { name: 'age', value: '30' },
        ],
      },
    },
  })
  log(`offered credential ${record.id} on ${connectionId}`)
  return record
}

issuer.events.on<DidCommConnectionStateChangedEvent>(
  DidCommConnectionEventTypes.DidCommConnectionStateChanged,
  async ({ payload: { connectionRecord } }) => {
    log(`connection ${connectionRecord.id} -> ${connectionRecord.state} (${connectionRecord.didcommVersion ?? 'v1'})`)
    if (connectionRecord.state !== DidCommDidExchangeState.Completed) return
    latestConnectionId = connectionRecord.id
    if (process.env.BCOVRIN_AUTO_OFFER !== 'false') await offer(connectionRecord.id)
  }
)
// Restricted to this issuer DID rather than one credential definition, so a card from an earlier run counts
async function requestProof(connectionId: string) {
  const restrictions = [{ issuer_id: issuerId, schema_name: 'Simulator Test Card' }]
  const record = await issuer.modules.didcomm.proofs.requestProof({
    connectionId,
    protocolVersion: 'v2',
    comment: 'Prove your name and that you are an adult',
    proofFormats: {
      anoncreds: {
        name: 'Age check',
        version: '1.0',
        requested_attributes: { name: { name: 'name', restrictions } },
        requested_predicates: { adult: { name: 'age', p_type: '>=', p_value: 18, restrictions } },
      },
    },
  })
  log(`requested proof ${record.id} on ${connectionId}`)
  return record
}

issuer.events.on<DidCommProofStateChangedEvent>(
  DidCommProofEventTypes.ProofStateChanged,
  async ({ payload: { proofRecord } }) => {
    log(`proof ${proofRecord.id} -> ${proofRecord.state}${proofRecord.isVerified !== undefined ? ` (verified: ${proofRecord.isVerified})` : ''}`)
    if (proofRecord.state !== 'done') return
    const data = await issuer.modules.didcomm.proofs.getFormatData(proofRecord.id)
    const presentation = data.presentation?.anoncreds
    log('revealed:', JSON.stringify(presentation?.requested_proof))
  }
)

issuer.events.on<DidCommCredentialStateChangedEvent>(
  DidCommCredentialEventTypes.DidCommCredentialStateChanged,
  ({ payload: { credentialExchangeRecord } }) => log(`credential ${credentialExchangeRecord.id} -> ${credentialExchangeRecord.state}`)
)

async function invitation() {
  const { outOfBandInvitation } = await issuer.modules.didcomm.oob.createInvitation({
    didCommVersion: 'v2',
    label: 'BCovrin Simulator Issuer',
    goal: 'Get a test card from the BCovrin issuer over DIDComm v2',
    multiUseInvitation: true,
  })
  return outOfBandInvitation.toUrl({ domain: 'https://issuer.example' })
}

const firstInvitation = await invitation()
if (INVITATION_FILE) writeFileSync(INVITATION_FILE, firstInvitation)
log('Invitation (out-of-band 2.0):', firstInvitation)

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (req.method === 'GET' && url.pathname === '/state') {
      const connections = await issuer.modules.didcomm.connections.getAll()
      const credentials = await issuer.modules.didcomm.credentials.getAll()
      const proofs = await issuer.modules.didcomm.proofs.getAll()
      res.end(
        JSON.stringify(
          {
            issuerId,
            credentialDefinitionId,
            connections: connections.map((c) => ({ id: c.id, state: c.state, didcommVersion: c.didcommVersion })),
            credentials: credentials.map((c) => ({ id: c.id, connectionId: c.connectionId, state: c.state, protocolVersion: c.protocolVersion })),
            proofs: proofs.map((p) => ({ id: p.id, connectionId: p.connectionId, state: p.state, isVerified: p.isVerified })),
          },
          null,
          2
        )
      )
    } else if (req.method === 'POST' && url.pathname === '/offer') {
      const connectionId = url.searchParams.get('connection') ?? latestConnectionId
      if (!connectionId) throw new Error('No connection yet')
      res.end(`${(await offer(connectionId)).id}\n`)
    } else if (req.method === 'POST' && url.pathname === '/proof') {
      const connectionId = url.searchParams.get('connection') ?? latestConnectionId
      if (!connectionId) throw new Error('No connection yet')
      res.end(`${(await requestProof(connectionId)).id}\n`)
    } else if (req.method === 'POST' && url.pathname === '/invitation') {
      res.end(`${await invitation()}\n`)
    } else {
      res.statusCode = 404
      res.end('GET /state, POST /offer, POST /proof, POST /invitation\n')
    }
  } catch (error) {
    res.statusCode = 500
    res.end(`${(error as Error).message}\n`)
  }
}).listen(CONTROL_PORT, '127.0.0.1', () => log(`Control server on http://127.0.0.1:${CONTROL_PORT}`))

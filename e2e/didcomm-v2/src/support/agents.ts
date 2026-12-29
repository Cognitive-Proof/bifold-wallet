import { createServer } from 'node:net'
import { join } from 'node:path'

import { AnonCredsModule } from '@credo-ts/anoncreds'
import {
  AnonCredsDidCommCredentialFormatService,
  AnonCredsDidCommProofFormatService,
} from '@credo-ts/anoncreds/didcomm'
import { AskarModule } from '@credo-ts/askar'
import { Agent, ConsoleLogger, DidsModule, LogLevel, PeerDidResolver, KeyDidResolver } from '@credo-ts/core'
import {
  DidCommAutoAcceptCredential,
  DidCommAutoAcceptProof,
  DidCommCredentialV2Protocol,
  DidCommHttpOutboundTransport,
  DidCommMessageForwardingStrategy,
  DidCommModule,
  DidCommProofV2Protocol,
  type DidCommVersion,
  DidCommWsOutboundTransport,
} from '@credo-ts/didcomm'
import { CawgSignoffModule, CertEnrollModule } from '@cognitive-proof/credo-cawg'
import { agentDependencies, DidCommHttpInboundTransport, DidCommWsInboundTransport } from '@credo-ts/node'
import { anoncredsNodeJS } from '@hyperledger/anoncreds-nodejs'
import { askarNodeJS } from '@openwallet-foundation/askar-nodejs'

// Bifold's own code, loaded through ../../register.mjs
import { createLinkSecretIfRequired, getAgentModules } from '../../../../packages/core/src/utils/agent'
import type { SharedIndyRegistry } from './registry'
import { ServedTailsFileService } from './tails'

const logger = () =>
  new ConsoleLogger(process.env.CREDO_LOG ? LogLevel[process.env.CREDO_LOG as keyof typeof LogLevel] : LogLevel.Off)

/**
 * A free port, or the port in the environment variable `fixedPortVariable` when that is set. A fixed port lets an
 * Android emulator reach the agent through `adb reverse tcp:<port> tcp:<port>`.
 */
export async function freePort(fixedPortVariable?: string): Promise<number> {
  const fixed = fixedPortVariable ? process.env[fixedPortVariable] : undefined
  if (fixed) return Number(fixed)
  return new Promise((resolve) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })
}

/**
 * Each agent's store: in memory, or in a SQLite file under E2E_STORE_DIR when that is set. An in-memory SQLite
 * database lives only as long as its connection, and the pool replaces connections after a while, so a
 * process that runs for more than a few minutes (the simulator peers) needs files.
 */
const inMemoryAskar = (name: string) => {
  const id = `${name}-${crypto.randomUUID()}`
  const storeDir = process.env.E2E_STORE_DIR
  return new AskarModule({
    askar: askarNodeJS,
    store: {
      id,
      key: name,
      database: {
        type: 'sqlite',
        config: storeDir ? { path: join(storeDir, `${id.replaceAll(' ', '-')}.sqlite`) } : { inMemory: true },
      },
    },
  })
}

/**
 * A mediator like one a Bifold wallet is provisioned with: WebSocket inbound, speaking Coordinate Mediation 1.0
 * and, unless `versions` says otherwise, 2.0.
 *
 * How it forwards matters, and no single choice serves every wallet with a Credo 0.8 mediator:
 * - DirectDelivery (deliver over an open socket, queue otherwise) is what Bifold's implicit pickup from a
 *   Coordinate Mediation 1.0 mediator needs. But Credo then fails to queue a DIDComm v2 forward for a wallet
 *   that is offline, and the message is lost.
 * - QueueAndLiveModeDelivery serves Message Pickup 4.0 (Credo's choice with a Coordinate Mediation 2.0
 *   mediator), but not implicit pickup.
 * E2E_MEDIATOR_FORWARDING (a strategy name) overrides the choice, for example DirectDelivery to test a wallet
 * with DIDComm v2 off against a mediator that also speaks v2.
 */
export async function startMediator(
  versions: DidCommVersion[] = ['v1', 'v2'],
  messageForwardingStrategy = (process.env.E2E_MEDIATOR_FORWARDING as DidCommMessageForwardingStrategy | undefined) ??
    (versions.includes('v2')
      ? DidCommMessageForwardingStrategy.QueueAndLiveModeDelivery
      : DidCommMessageForwardingStrategy.DirectDelivery)
) {
  const port = await freePort('E2E_MEDIATOR_PORT')
  const endpoint = `ws://127.0.0.1:${port}`
  const agent = new Agent({
    config: { logger: logger() },
    dependencies: agentDependencies,
    modules: {
      askar: inMemoryAskar('mediator'),
      didcomm: new DidCommModule({
        endpoints: [endpoint],
        didcommVersions: versions,
        transports: {
          inbound: [new DidCommWsInboundTransport({ port })],
          outbound: [new DidCommWsOutboundTransport(), new DidCommHttpOutboundTransport()],
        },
        // Out-of-band 2.0 has no handshake: the inviter makes the connection when the first message arrives
        connections: { autoAcceptConnections: true, autoCreateConnectionOnFirstMessage: true },
        mediator: {
          autoAcceptMediationRequests: true,
          mediationProtocolVersions: versions,
          messageForwardingStrategy,
        },
      }),
    },
  })
  await agent.initialize()
  return agent
}

export type Mediator = Awaited<ReturnType<typeof startMediator>>

export async function mediatorInvitationUrl(mediator: Mediator, version: DidCommVersion) {
  const { outOfBandInvitation } = await mediator.didcomm.oob.createInvitation({
    didCommVersion: version,
    multiUseInvitation: true,
    goalCode: 'aries.vc.mediate',
  })
  return outOfBandInvitation.toUrl({ domain: 'https://mediator.example' })
}

/**
 * An issuer and verifier: HTTP inbound, AnonCreds over Issue Credential 2.0 and Present Proof 2.0, with
 * did:indy schemas and credential definitions in the shared registry.
 */
export async function startIssuer(name: string, registry: SharedIndyRegistry, versions: DidCommVersion[]) {
  const port = await freePort('E2E_ISSUER_PORT')
  const tailsFileService = new ServedTailsFileService()
  await tailsFileService.start()
  const agent = new Agent({
    config: { logger: logger() },
    dependencies: agentDependencies,
    modules: {
      askar: inMemoryAskar(name),
      anoncreds: new AnonCredsModule({ anoncreds: anoncredsNodeJS, registries: [registry], tailsFileService }),
      dids: new DidsModule({ resolvers: [new PeerDidResolver(), new KeyDidResolver()] }),
      didcomm: new DidCommModule({
        endpoints: [`http://127.0.0.1:${port}`],
        didcommVersions: versions,
        transports: {
          inbound: [new DidCommHttpInboundTransport({ port })],
          outbound: [new DidCommHttpOutboundTransport(), new DidCommWsOutboundTransport()],
        },
        // Out-of-band 2.0 has no handshake: the inviter makes the connection when the first message arrives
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
  await agent.initialize()
  const stop = async () => {
    await agent.shutdown()
    await tailsFileService.stop()
  }
  return Object.assign(agent, { stop, label: name })
}

export type Issuer = Awaited<ReturnType<typeof startIssuer>>

export interface WalletSecret {
  id: string
  key: string
  salt: string
}

export const newWalletSecret = (): WalletSecret => ({
  id: `bifold-${crypto.randomUUID()}`,
  key: 'e2e-key',
  salt: 'e2e',
})

/** A CA or requester on this machine serves plain HTTP, while its did:web and status lists are at https URLs. */
const localHttp = (url: string) => url.replace(/^https:(?=\/\/(localhost|127\.0\.0\.1)(:\d+)?\/)/, 'http:')

const localFetch: typeof fetch = (input, init) => fetch(typeof input === 'string' ? localHttp(input) : input, init)

/** did:web, also of a CA or requester on this machine: the CAWG modules resolve it over HTTPS only. */
async function resolveLocalDid(did: string) {
  const [, , host = '', ...path] = did.split(':').map(decodeURIComponent)
  const res = await localFetch(`https://${host}/${path.join('/') || '.well-known'}/did.json`)
  if (!res.ok) throw new Error(`${did} could not be resolved: ${res.status}`)
  return res.json()
}

/**
 * The wallet: Bifold's getAgentModules and the transports and link secret that useBifoldAgentSetup adds.
 * Two substitutions: a did:web or status list on this machine is fetched over HTTP, and the AnonCreds registries.
 * Bifold's Indy VDR registry would ask a real ledger, so the shared registry answers for the did:indy:e2e:test namespace.
 */
export async function startWallet(options: {
  walletSecret: WalletSecret
  mediatorInvitationUrl: string
  enableDidCommV2: boolean
  utopiaHosts?: Record<string, string>
  registry: SharedIndyRegistry
}) {
  const modules = getAgentModules({
    walletSecret: options.walletSecret,
    indyNetworks: [],
    mediatorInvitationUrl: options.mediatorInvitationUrl,
    enableDidCommV2: options.enableDidCommV2,
    utopiaHosts: options.utopiaHosts,
  })
  const agent = new Agent({
    config: { logger: logger(), autoUpdateStorageOnStartup: true },
    dependencies: { ...agentDependencies, fetch: localFetch },
    modules: {
      ...modules,
      ...(options.enableDidCommV2
        ? {
            cawgCertEnroll: new CertEnrollModule({ trust: { resolveDid: resolveLocalDid } }),
            cawgSignoff: new CawgSignoffModule({ trust: { resolveDid: resolveLocalDid } }),
          }
        : {}),
      anoncreds: new AnonCredsModule({ anoncreds: anoncredsNodeJS, registries: [options.registry] }),
    },
  })
  agent.modules.didcomm.registerOutboundTransport(new DidCommWsOutboundTransport())
  agent.modules.didcomm.registerOutboundTransport(new DidCommHttpOutboundTransport())
  await agent.initialize()
  await createLinkSecretIfRequired(agent as never)
  return agent
}

export type Wallet = Awaited<ReturnType<typeof startWallet>>

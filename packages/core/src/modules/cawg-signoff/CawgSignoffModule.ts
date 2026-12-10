// A Credo module for the wallet side of CAWG Sign-off 1.0 (DIDComm v2). It queues what the requester sends in an
// exchange, per connection; records `notice`s and revocations of the wallet's grants as they arrive; and sends the
// wallet's messages as complete v2 plaintexts over a WebSocket, so the `proof` covers exactly what is sent and the
// requester can answer later on the same socket. The exchange itself is in CawgSignoff.ts.
//
// No React Native imports here (see protocol.ts).
import { type AgentContext, type DependencyManager, EventEmitter, type Module, utils } from '@credo-ts/core'
import {
  type DidCommAttachment,
  DidCommConnectionService,
  type DidCommConnectionRecord,
  DidCommEventTypes,
  DidCommFeatureRegistry,
  DidCommMessage,
  type DidCommMessageHandler,
  DidCommMessageHandlerRegistry,
  type DidCommMessageProcessedEvent,
  DidCommMessageSender,
  DidCommProtocol,
  type DidCommV2PlaintextMessage,
  getOutboundDidCommMessageContext,
  parseMessageType,
  ReturnRouteTypes,
} from '@credo-ts/didcomm'

import { PROBLEM_REPORT_TYPE } from '../cawg-cert-enroll/protocol'
import { findGrants, type SignoffGrant, updateGrant } from './grants'
import {
  type AnnouncedAssertion,
  type AssetInfo,
  type DelegationRequest,
  SIGNOFF_PIURI,
  SIGNOFF_TYPES,
} from './protocol'

abstract class SignoffInboundMessage extends DidCommMessage {
  public constructor() {
    super()
    Object.assign(this, { supportedDidCommVersions: ['v2'] })
  }

  public attachment(id: string): DidCommAttachment | undefined {
    return this.appendedAttachments?.find((a) => a.id === id)
  }

  public json<T = unknown>(id: string): T | undefined {
    return this.attachment(id)?.data.json as T | undefined
  }
}

// Credo keeps a v2 body's fields on the inbound message instance, so these classes only type them (interfaces, as
// Babel can't strip `declare` fields).

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface SignoffRequestMessage {
  mode: string
  purpose: string
  requester_did: string
  challenge: string
  asset?: AssetInfo
  assertions?: AnnouncedAssertion[]
  role?: string[]
  x509?: { accepted_roots?: string[]; alg?: string[] }
  consent?: string
  delegation?: DelegationRequest
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SignoffRequestMessage extends SignoffInboundMessage {
  public static readonly type = parseMessageType(SIGNOFF_TYPES.request)
  public readonly type = SignoffRequestMessage.type.messageTypeUri
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface SignoffSignRequestMessage {
  alg: string
  to_be_signed: string
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SignoffSignRequestMessage extends SignoffInboundMessage {
  public static readonly type = parseMessageType(SIGNOFF_TYPES.signRequest)
  public readonly type = SignoffSignRequestMessage.type.messageTypeUri
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface SignoffAckMessage {
  status: string
  grant_id?: string
  manifest_label?: string
  asset_sha256?: string
  /** `signed`: the label of the identity assertion in the `identity` attachment. */
  identity_label?: string
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SignoffAckMessage extends SignoffInboundMessage {
  public static readonly type = parseMessageType(SIGNOFF_TYPES.ack)
  public readonly type = SignoffAckMessage.type.messageTypeUri
}

/** An asset was signed under a grant this wallet issued. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface SignoffNoticeMessage {
  grant_id: string
  asset_sha256: string
  manifest_label: string
  signed_at: string
  agent: string
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SignoffNoticeMessage extends SignoffInboundMessage {
  public static readonly type = parseMessageType(SIGNOFF_TYPES.notice)
  public readonly type = SignoffNoticeMessage.type.messageTypeUri
}

/** The requester revoked a grant this wallet issued. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface SignoffRevokeMessage {
  grant_id: string
  reason?: string
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SignoffRevokeMessage extends SignoffInboundMessage {
  public static readonly type = parseMessageType(SIGNOFF_TYPES.revoke)
  public readonly type = SignoffRevokeMessage.type.messageTypeUri
}

/** A message given as its complete v2 plaintext: Credo sends it as it is. */
class SignoffOutboundMessage extends DidCommMessage {
  public constructor(private readonly plaintext: DidCommV2PlaintextMessage) {
    super()
    Object.assign(this, { supportedDidCommVersions: ['v2'] })
    this.id = plaintext.id
    ;(this as { type: string }).type = plaintext.type
    // Credo keeps the WebSocket open only for a message that asks for return routing
    if (plaintext.return_route === 'all') this.setReturnRouting(ReturnRouteTypes.all)
  }

  public toV2Plaintext(): DidCommV2PlaintextMessage {
    return JSON.parse(JSON.stringify(this.plaintext)) as DidCommV2PlaintextMessage
  }
}

/** What the requester sent in an exchange, on a connection. */
export type SignoffReceived =
  | { kind: 'request'; message: SignoffRequestMessage }
  | { kind: 'sign-request'; message: SignoffSignRequestMessage }
  | { kind: 'ack'; message: SignoffAckMessage }
  | { kind: 'problem'; code: string; comment: string; threadId?: string }

export class SignoffTimeoutError extends Error {
  public constructor(ms: number) {
    super(`No answer from the requester in ${Math.round(ms / 1000)} s`)
  }
}

class Inbox {
  private readonly ready: SignoffReceived[] = []
  private readonly waiting: ((r: SignoffReceived) => void)[] = []

  public push(r: SignoffReceived) {
    const next = this.waiting.shift()
    if (next) next(r)
    else this.ready.push(r)
  }

  public next(ms: number): Promise<SignoffReceived> {
    const r = this.ready.shift()
    if (r) return Promise.resolve(r)
    return new Promise((resolve, reject) => {
      const take = (value: SignoffReceived) => {
        clearTimeout(timer)
        resolve(value)
      }
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(take), 1)
        reject(new SignoffTimeoutError(ms))
      }, ms)
      this.waiting.push(take)
    })
  }
}

/** Emitted (on the agent's event emitter) when a stored grant changes: a notice, or a revocation. */
export const SIGNOFF_GRANT_CHANGED_EVENT = 'CawgSignoffGrantChanged'
export interface SignoffGrantChangedEvent {
  type: typeof SIGNOFF_GRANT_CHANGED_EVENT
  payload: { grant: SignoffGrant; change: 'notice' | 'revoked' }
  metadata: { contextCorrelationId: string }
}

/** The requester sends its later messages only on the WebSocket the wallet opened, so the wallet sends on a
 *  WebSocket and asks for return routing. */
const WEBSOCKET_ONLY = { transportPriority: { schemes: ['wss', 'ws'], restrictive: true } }

const TRUST_PING = 'https://didcomm.org/trust-ping/2.0/ping'

/** How long after the agent starts the wallet reopens its grants' connections. */
const RECONNECT_DELAY_MS = 3_000

export class CawgSignoffModule implements Module {
  private readonly inboxes = new Map<string, Inbox>()
  // Bifold restarts an agent by calling initialize() on it again: handlers and listeners are added only once
  private readonly initialized = new WeakSet<object>()

  public register(dependencyManager: DependencyManager) {
    dependencyManager.registerInstance(CawgSignoffModule, this)
  }

  public async initialize(agentContext: AgentContext) {
    // The requester queues notices and revocations while the wallet's WebSocket is closed: reopen it for every active
    // grant once the agent is up, on every start (Bifold restarts an agent by initializing it again)
    setTimeout(() => {
      this.reconnectGrants(agentContext).catch((error: unknown) =>
        agentContext.config.logger.warn('CAWG Sign-off: could not reopen the grants’ connections', { error })
      )
    }, RECONNECT_DELAY_MS)

    if (this.initialized.has(agentContext.dependencyManager)) return
    this.initialized.add(agentContext.dependencyManager)
    const queue =
      (kind: 'request' | 'sign-request' | 'ack') =>
      async (ctx: { message: DidCommMessage; connection?: DidCommConnectionRecord }) => {
        if (ctx.connection) this.inbox(ctx.connection.id).push({ kind, message: ctx.message } as SignoffReceived)
        return undefined
      }
    const handlers: DidCommMessageHandler[] = [
      { supportedMessages: [SignoffRequestMessage], handle: queue('request') },
      { supportedMessages: [SignoffSignRequestMessage], handle: queue('sign-request') },
      {
        supportedMessages: [SignoffAckMessage],
        handle: async (ctx) => {
          if (!ctx.connection) return undefined
          // An ack outside an exchange answers a `revoke` (see revokeGrant); exchanges read it from the inbox too
          this.inbox(ctx.connection.id).push({ kind: 'ack', message: ctx.message as SignoffAckMessage })
          return undefined
        },
      },
      {
        supportedMessages: [SignoffNoticeMessage],
        handle: async (ctx) => {
          await this.recordNotice(ctx.agentContext, ctx.message as SignoffNoticeMessage)
          return undefined
        },
      },
      {
        supportedMessages: [SignoffRevokeMessage],
        handle: async (ctx) => {
          await this.recordRevoked(ctx.agentContext, ctx.message as SignoffRevokeMessage)
          return undefined
        },
      },
    ]
    agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry).registerMessageHandlers(handlers)
    agentContext.dependencyManager
      .resolve(DidCommFeatureRegistry)
      .register(new DidCommProtocol({ id: SIGNOFF_PIURI, roles: ['wallet', 'principal', 'agent'] }))

    // Problem reports go through Credo's own handler
    agentContext.dependencyManager
      .resolve(EventEmitter)
      .on<DidCommMessageProcessedEvent>(DidCommEventTypes.DidCommMessageProcessed, ({ payload }) => {
        const m = payload.message as DidCommMessage & {
          code?: string
          comment?: string
          description?: { code?: string; en?: string }
        }
        if (m.type !== PROBLEM_REPORT_TYPE || !payload.connection) return
        this.inbox(payload.connection.id).push({
          kind: 'problem',
          code: m.code ?? m.description?.code ?? 'unknown',
          comment: m.comment ?? m.description?.en ?? '',
          threadId: m.thread?.parentThreadId ?? m.threadId,
        })
      })
  }

  private inbox(connectionId: string) {
    let inbox = this.inboxes.get(connectionId)
    if (!inbox) {
      inbox = new Inbox()
      this.inboxes.set(connectionId, inbox)
    }
    return inbox
  }

  /** The requester's next message on `connectionId`, within `ms`. */
  public next(connectionId: string, ms: number): Promise<SignoffReceived> {
    return this.inbox(connectionId).next(ms)
  }

  /** Forgets a finished exchange's queue. */
  public close(connectionId: string) {
    this.inboxes.delete(connectionId)
  }

  /** Addresses `msg` to the requester on `connection`, lets `finish` add a proof (it must come last), and sends it
   *  on a WebSocket. Returns the message as sent. */
  public async send(
    agentContext: AgentContext,
    connection: DidCommConnectionRecord,
    msg: Omit<DidCommV2PlaintextMessage, 'id' | 'from' | 'to'> & { type: string; id?: string },
    finish?: (addressed: DidCommV2PlaintextMessage) => Promise<DidCommV2PlaintextMessage>
  ): Promise<DidCommV2PlaintextMessage> {
    if (!connection.did || !connection.theirDid) throw new Error('The connection to the requester has no DIDs')
    let addressed: DidCommV2PlaintextMessage = {
      id: utils.uuid(),
      created_time: Math.floor(Date.now() / 1000),
      return_route: 'all',
      ...msg,
      from: connection.did,
      to: [connection.theirDid],
    }
    if (finish) addressed = await finish(addressed)
    const outbound = await getOutboundDidCommMessageContext(agentContext, {
      connectionRecord: connection,
      message: new SignoffOutboundMessage(addressed),
    })
    await agentContext.dependencyManager.resolve(DidCommMessageSender).sendMessage(outbound, WEBSOCKET_ONLY)
    return addressed
  }

  /** Opens the WebSocket to the requester with a trust ping that asks for return routing; the requester then sends
   *  on it (the `request`, or queued notices). */
  public async openSocket(agentContext: AgentContext, connection: DidCommConnectionRecord) {
    await this.send(agentContext, connection, { type: TRUST_PING, body: { response_requested: true } })
  }

  /** Reopens the connection of every active grant, so the requester can deliver what it queued. */
  public async reconnectGrants(agentContext: AgentContext) {
    const connections = agentContext.dependencyManager.resolve(DidCommConnectionService)
    const active = (await findGrants(agentContext)).filter((g) => g.status === 'active')
    for (const connectionId of new Set(active.map((g) => g.connectionId))) {
      const connection = await connections.findById(agentContext, connectionId)
      if (connection) await this.openSocket(agentContext, connection).catch(() => undefined)
    }
  }

  private emit(agentContext: AgentContext, grant: SignoffGrant, change: 'notice' | 'revoked') {
    agentContext.dependencyManager.resolve(EventEmitter).emit<SignoffGrantChangedEvent>(agentContext, {
      type: SIGNOFF_GRANT_CHANGED_EVENT,
      payload: { grant, change },
    })
  }

  private async recordNotice(agentContext: AgentContext, notice: SignoffNoticeMessage) {
    const grant = await updateGrant(agentContext, notice.grant_id, (g) => ({
      ...g,
      notices: [
        ...g.notices.filter((n) => n.manifestLabel !== notice.manifest_label),
        {
          manifestLabel: notice.manifest_label,
          assetSha256: notice.asset_sha256,
          signedAt: notice.signed_at,
          agent: notice.agent,
          receivedAt: new Date().toISOString(),
        },
      ],
    }))
    if (grant) this.emit(agentContext, grant, 'notice')
    else agentContext.config.logger.warn(`CAWG Sign-off: notice for an unknown grant ${notice.grant_id}`)
  }

  private async recordRevoked(agentContext: AgentContext, revoke: SignoffRevokeMessage) {
    const grant = await updateGrant(agentContext, revoke.grant_id, (g) =>
      g.status === 'revoked'
        ? g
        : {
            ...g,
            status: 'revoked',
            revokedBy: 'requester',
            revokedReason: revoke.reason,
            revokedAt: new Date().toISOString(),
          }
    )
    if (grant) this.emit(agentContext, grant, 'revoked')
  }
}

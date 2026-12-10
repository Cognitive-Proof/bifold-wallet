// A Credo module for the wallet side of CAWG Certificate Enrollment 1.0 (DIDComm v2): it queues what the CA sends,
// per connection, and sends the wallet's messages as complete v2 plaintexts, so the `proof` covers exactly what is
// sent. The exchange itself is in CertEnrollment.ts.
//
// No React Native imports here (see protocol.ts).
import { type AgentContext, type DependencyManager, EventEmitter, type Module, utils } from '@credo-ts/core'
import {
  type DidCommAttachment,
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

import { CERT_ENROLL_PIURI, CERT_ENROLL_TYPES, PROBLEM_REPORT_TYPE } from './protocol'

abstract class CertEnrollInboundMessage extends DidCommMessage {
  public constructor() {
    super()
    Object.assign(this, { supportedDidCommVersions: ['v2'] })
  }

  public attachment(id: string): DidCommAttachment | undefined {
    return this.appendedAttachments?.find((a) => a.id === id)
  }
}

// Credo keeps a v2 body's fields on the inbound message instance, so these classes only type them.

// The body's fields, which Credo sets on the instance (an interface, as Babel can't strip `declare` fields)
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface CertEnrollChallengeMessage {
  nonce: string
  method: string
  alg?: string[]
  sent_to?: string
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class CertEnrollChallengeMessage extends CertEnrollInboundMessage {
  public static readonly type = parseMessageType(CERT_ENROLL_TYPES.challenge)
  public readonly type = CertEnrollChallengeMessage.type.messageTypeUri
}

// The body's fields, which Credo sets on the instance (an interface, as Babel can't strip `declare` fields)
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface CertEnrollStatusMessage {
  state: string
  fingerprint?: string
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class CertEnrollStatusMessage extends CertEnrollInboundMessage {
  public static readonly type = parseMessageType(CERT_ENROLL_TYPES.status)
  public readonly type = CertEnrollStatusMessage.type.messageTypeUri
}

// The body's fields, which Credo sets on the instance (an interface, as Babel can't strip `declare` fields)
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface CertEnrollIssueMessage {
  serial: string
  not_after: string
  assurance?: string
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class CertEnrollIssueMessage extends CertEnrollInboundMessage {
  public static readonly type = parseMessageType(CERT_ENROLL_TYPES.issue)
  public readonly type = CertEnrollIssueMessage.type.messageTypeUri
}

// The body's fields, which Credo sets on the instance (an interface, as Babel can't strip `declare` fields)
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export interface CertEnrollAckMessage {
  serial: string
  status?: string
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class CertEnrollAckMessage extends CertEnrollInboundMessage {
  public static readonly type = parseMessageType(CERT_ENROLL_TYPES.ack)
  public readonly type = CertEnrollAckMessage.type.messageTypeUri
}

/** A message given as its complete v2 plaintext: Credo sends it as it is. */
class CertEnrollOutboundMessage extends DidCommMessage {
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

/** What the CA sent on a connection. */
export type CertEnrollReceived =
  | { kind: 'challenge'; message: CertEnrollChallengeMessage }
  | { kind: 'status'; message: CertEnrollStatusMessage }
  | { kind: 'issue'; message: CertEnrollIssueMessage }
  | { kind: 'ack'; message: CertEnrollAckMessage }
  | { kind: 'problem'; code: string; comment: string }

class Inbox {
  private readonly ready: CertEnrollReceived[] = []
  private readonly waiting: ((r: CertEnrollReceived) => void)[] = []

  public push(r: CertEnrollReceived) {
    const next = this.waiting.shift()
    if (next) next(r)
    else this.ready.push(r)
  }

  public next(ms: number): Promise<CertEnrollReceived> {
    const r = this.ready.shift()
    if (r) return Promise.resolve(r)
    return new Promise((resolve, reject) => {
      const take = (value: CertEnrollReceived) => {
        clearTimeout(timer)
        resolve(value)
      }
      const timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(take), 1)
        reject(new CertEnrollTimeoutError(ms))
      }, ms)
      this.waiting.push(take)
    })
  }
}

export class CertEnrollTimeoutError extends Error {
  public constructor(ms: number) {
    super(`No answer from the certificate authority in ${Math.round(ms / 1000)} s`)
  }
}

/** The CA sends its later messages only on the WebSocket the wallet opened, so the wallet sends on a WebSocket and
 *  asks for return routing. */
const WEBSOCKET_ONLY = { transportPriority: { schemes: ['wss', 'ws'], restrictive: true } }

export class CertEnrollModule implements Module {
  private readonly inboxes = new Map<string, Inbox>()
  // Bifold restarts an agent by calling initialize() on it again: handlers and listeners are added only once
  private readonly initialized = new WeakSet<object>()

  public register(dependencyManager: DependencyManager) {
    dependencyManager.registerInstance(CertEnrollModule, this)
  }

  public async initialize(agentContext: AgentContext) {
    if (this.initialized.has(agentContext.dependencyManager)) return
    this.initialized.add(agentContext.dependencyManager)
    const queue =
      (kind: 'challenge' | 'status' | 'issue' | 'ack') =>
      async (ctx: { message: DidCommMessage; connection?: DidCommConnectionRecord }) => {
        if (ctx.connection) this.inbox(ctx.connection.id).push({ kind, message: ctx.message } as CertEnrollReceived)
        return undefined
      }
    const handlers: DidCommMessageHandler[] = [
      { supportedMessages: [CertEnrollChallengeMessage], handle: queue('challenge') },
      { supportedMessages: [CertEnrollStatusMessage], handle: queue('status') },
      { supportedMessages: [CertEnrollIssueMessage], handle: queue('issue') },
      { supportedMessages: [CertEnrollAckMessage], handle: queue('ack') },
    ]
    agentContext.dependencyManager.resolve(DidCommMessageHandlerRegistry).registerMessageHandlers(handlers)
    agentContext.dependencyManager
      .resolve(DidCommFeatureRegistry)
      .register(new DidCommProtocol({ id: CERT_ENROLL_PIURI, roles: ['applicant'] }))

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

  /** The CA's next message on `connectionId`, within `ms`. */
  public next(connectionId: string, ms: number): Promise<CertEnrollReceived> {
    return this.inbox(connectionId).next(ms)
  }

  /** Forgets a finished exchange. */
  public close(connectionId: string) {
    this.inboxes.delete(connectionId)
  }

  /** Addresses `msg` to the CA on `connection`, lets `finish` add proofs (they must come last), and sends it on a
   *  WebSocket. Returns the message as sent. */
  public async send(
    agentContext: AgentContext,
    connection: DidCommConnectionRecord,
    msg: Omit<DidCommV2PlaintextMessage, 'id' | 'from' | 'to'> & { type: string; id?: string },
    finish?: (addressed: DidCommV2PlaintextMessage) => Promise<DidCommV2PlaintextMessage>
  ): Promise<DidCommV2PlaintextMessage> {
    if (!connection.did || !connection.theirDid) throw new Error('The connection to the CA has no DIDs')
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
      message: new CertEnrollOutboundMessage(addressed),
    })
    await agentContext.dependencyManager.resolve(DidCommMessageSender).sendMessage(outbound, WEBSOCKET_ONLY)
    return addressed
  }
}

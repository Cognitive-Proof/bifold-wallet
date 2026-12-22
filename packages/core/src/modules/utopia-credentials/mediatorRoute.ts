// Being a client of a Cognitive-Proof DIDComm mediator (Cognitive-Proof/didcomm-mediator-durable-object). It differs
// from a Credo mediator in three ways:
//
// - An invitation enrolls the wallet with its first message, a trust ping that asks for the answer on the same request
//   (return_route: all).
// - It keeps routes for did:peer DIDs, in the form it can resolve, and wants proof that the wallet has the DID's key.
//   It answers a keylist-update with a challenge; the wallet sends the update again with a `proof`: a message
//   authcrypted by the new DID to the mediator (https://cognitive-proof.org/route-proof/1.0/add). Credo drops the
//   `challenge` when it parses the answer, so these two messages are sent and read here, with Credo's envelope code.
// - It refuses every control message without return_route: all. Credo's acknowledgement of a delivery doesn't ask for
//   it, and would be dropped: the same messages would come again at every poll.
//
// Only connections marked by provisionRouteProofMediator are treated this way. Every other mediator is Credo's.
import {
  type AgentContext,
  type BaseAgent,
  type DidDocument,
  didDocumentToNumAlgo4Did,
  DidsApi,
  getPublicJwkFromVerificationMethod,
  isShortFormDidPeer4,
  Kms,
  utils,
} from '@credo-ts/core'
import {
  type DidCommConnectionRecord,
  DidCommConnectionRepository,
  DidCommConnectionsApi,
  type DidCommMediationRecord,
  DidCommMediationRecipientApi,
  DidCommMediationRecipientService,
  DidCommMediationRepository,
  DidCommMediationState,
  DidCommMediatorPickupStrategy,
  type DidCommMessage,
  DidCommMessagePickupV4Protocol,
  DidCommMessageSender,
  DidCommOutboundMessageContext,
  DidCommRoutingService,
  type DidCommV2EncryptedMessage,
  DidCommV2EnvelopeService,
  type DidCommV2KeyAgreementJwk,
  type DidCommV2PlaintextMessage,
  ReturnRouteTypes,
} from '@credo-ts/didcomm'

export const ROUTE_PROOF_MEDIATOR_GOAL_CODE = 'request-mediate'
const ROUTE_PROOF_METADATA_KEY = '_bifold/routeProofMediator'
const GRANT_TIMEOUT_MS = 30_000
const KEYLIST_UPDATE = 'https://didcomm.org/coordinate-mediation/2.0/keylist-update'
const ROUTE_PROOF = 'https://cognitive-proof.org/route-proof/1.0/add'

type Json = Record<string, unknown>
const isMarked = (connection?: DidCommConnectionRecord | null) =>
  Boolean(connection?.metadata.get(ROUTE_PROOF_METADATA_KEY))

/** The long form of a did:peer:4 (the form the mediator resolves); any other DID as it is. */
async function routable(dids: DidsApi, did: string) {
  if (!isShortFormDidPeer4(did)) return did
  const { didDocument } = await dids.resolveCreatedDidDocumentWithKeys(did)
  return didDocumentToNumAlgo4Did(didDocument).longFormDid
}

function keyAgreements(document: DidDocument) {
  return (document.keyAgreement ?? []).flatMap((ref) => {
    const method = typeof ref === 'string' ? document.dereferenceVerificationMethod(ref) : ref
    const jwk = getPublicJwkFromVerificationMethod(method)
    return jwk.is(Kms.X25519PublicJwk) ? [{ jwk: jwk as DidCommV2KeyAgreementJwk, id: method.id }] : []
  })
}

/** The key agreement key of one of the wallet's DIDs, with its key store id. `did` is how the key's URL is written. */
async function ownKeyAgreement(dids: DidsApi, recordDid: string, did: string) {
  const { didDocument, keys } = await dids.resolveCreatedDidDocumentWithKeys(recordDid)
  for (const { jwk, id } of keyAgreements(didDocument)) {
    const key = keys?.find((k) => id.endsWith(k.didDocumentRelativeKeyId))
    if (!key) continue
    jwk.keyId = key.kmsKeyId
    return { key: jwk as DidCommV2KeyAgreementJwk & { keyId: string }, kid: `${did}#${id.split('#')[1]}` }
  }
  throw new Error(`No X25519 key of this wallet for ${recordDid}`)
}

async function mediatorOf(dids: DidsApi, did: string) {
  const { didDocument } = await dids.resolve(did)
  const [agreement] = didDocument ? keyAgreements(didDocument) : []
  if (!didDocument || !agreement) throw new Error(`Cannot reach the mediator ${did}: no X25519 key`)
  for (const { serviceEndpoint } of (didDocument.service ?? []) as { serviceEndpoint: unknown }[]) {
    const uri = typeof serviceEndpoint === 'string' ? serviceEndpoint : (serviceEndpoint as { uri?: string })?.uri
    if (uri?.startsWith('http')) {
      return { did, key: agreement.jwk, kid: agreement.id.startsWith('#') ? did + agreement.id : agreement.id, uri }
    }
  }
  throw new Error(`Cannot reach the mediator ${did}: no HTTP endpoint`)
}

function plaintext(type: string, from: string, to: string, body: Json) {
  const now = Math.floor(Date.now() / 1000)
  return {
    id: utils.uuid(),
    typ: 'application/didcomm-plain+json',
    type,
    from,
    to: [to],
    created_time: now,
    expires_time: now + 120,
    body,
  } as DidCommV2PlaintextMessage
}

/** Register `routeDid`, one of the wallet's DIDs, with its mediator: resolves once the mediator reports success. */
async function registerRoute(
  agentContext: AgentContext,
  connection: DidCommConnectionRecord,
  mediation: DidCommMediationRecord,
  routeDid: string
) {
  const dids = agentContext.dependencyManager.resolve(DidsApi)
  const envelope = agentContext.dependencyManager.resolve(DidCommV2EnvelopeService)
  const controller = connection.did
  const mediatorDid = mediation.routingDid ?? connection.theirDid
  if (!controller || !mediatorDid) throw new Error('The connection to the mediator is not ready')
  const route = await routable(dids, routeDid)
  const mediator = await mediatorOf(dids, mediatorDid)
  const ours = await ownKeyAgreement(dids, controller, controller)
  const recipients = [{ key: mediator.key, kid: mediator.kid }]

  type Update = { recipient_did: string; result?: string; challenge?: string }
  const update = async (proof?: unknown): Promise<Update | undefined> => {
    const updates = [{ recipient_did: route, action: 'add', ...(proof ? { proof } : {}) }]
    const message = { ...plaintext(KEYLIST_UPDATE, controller, mediator.did, { updates }), return_route: 'all' }
    const packed = await envelope.pack(agentContext, message as DidCommV2PlaintextMessage, {
      recipients,
      senderKey: ours.key,
      senderKeySkid: ours.kid,
    })
    const response = await agentContext.config.agentDependencies.fetch(mediator.uri, {
      method: 'POST',
      headers: { 'content-type': 'application/didcomm-encrypted+json' },
      body: JSON.stringify(packed),
    })
    if (response.status !== 200) throw new Error(`The mediator answered with HTTP ${response.status}`)
    const { plaintext: reply } = await envelope.unpack(
      agentContext,
      (await response.json()) as DidCommV2EncryptedMessage,
      {
        recipientKey: ours.key,
        matchedKid: ours.kid,
        resolveSenderKey: async (skid: string) => (skid === mediator.kid ? mediator.key : null),
      }
    )
    const body = reply.body as { updated?: Update[]; updates?: Update[] }
    return (body.updated ?? body.updates)?.find((u) => u.recipient_did === route)
  }

  const first = await update()
  if (first?.result === 'success' || first?.result === 'no_change') return
  if (!first?.challenge) throw new Error(`The mediator refused the route: ${first?.result ?? 'no answer'}`)
  // The route DID itself says which wallet it belongs to
  const routeKey = await ownKeyAgreement(dids, routeDid, route)
  const proof = await envelope.pack(
    agentContext,
    plaintext(ROUTE_PROOF, route, mediator.did, { controller, nonce: first.challenge }),
    { recipients, senderKey: routeKey.key, senderKeySkid: routeKey.kid }
  )
  const second = await update(proof)
  if (second?.result !== 'success') throw new Error(`The mediator refused the route proof: ${second?.result}`)
}

/**
 * Enroll with the mediator of a connection and ask it for mediation, unless that was done before. Credo's own
 * `provision` can't be used: with Bifold's pickup strategy (Implicit) it sends the request over a WebSocket only, and
 * this mediator takes requests over HTTPS.
 */
export async function provisionRouteProofMediator(
  agent: BaseAgent,
  connection: DidCommConnectionRecord
): Promise<DidCommMediationRecord> {
  const { context, dependencyManager } = agent
  const mediations = dependencyManager.resolve(DidCommMediationRepository)
  const earlier = await mediations.findSingleByQuery(context, { connectionId: connection.id })
  if (earlier?.isReady) return earlier
  // Left by an attempt that failed
  if (earlier) await mediations.delete(context, earlier)

  await dependencyManager
    .resolve(DidCommConnectionsApi)
    .sendPing(connection.id, { responseRequested: false, withReturnRouting: true })
  connection.metadata.set(ROUTE_PROOF_METADATA_KEY, { enrolled: true })
  await dependencyManager.resolve(DidCommConnectionRepository).update(context, connection)

  const { mediationRecord, message } = await dependencyManager
    .resolve(DidCommMediationRecipientService)
    .createRequestV2(context, connection)
  await dependencyManager
    .resolve(DidCommMessageSender)
    .sendMessage(new DidCommOutboundMessageContext(message, { agentContext: context, connection }))

  // The grant is in the answer to that request
  let mediation = await mediations.getById(context, mediationRecord.id)
  for (const end = Date.now() + GRANT_TIMEOUT_MS; !mediation.isReady; ) {
    if (mediation.state === DidCommMediationState.Denied) throw new Error('The mediator refused mediation')
    if (Date.now() > end) throw new Error('The mediator did not grant mediation in time')
    await new Promise((resolve) => setTimeout(resolve, 100))
    mediation = await mediations.getById(context, mediationRecord.id)
  }
  // Polled over HTTPS: its live mode needs a ticket Credo can't ask for
  mediation.pickupStrategy = DidCommMediatorPickupStrategy.PickUpV4
  await mediations.update(context, mediation)
  return mediation
}

/** Teach this agent's Credo to register routes with, and acknowledge deliveries from, the marked mediators. */
export function installRouteProofs(agentContext: AgentContext) {
  acknowledgeOnReturnRoute()
  const routing = agentContext.dependencyManager.resolve(DidCommRoutingService)
  const register = routing.registerRecipientDidForV2Routing.bind(routing)
  routing.registerRecipientDidForV2Routing = async (context, options, did) => {
    if (options.mediatorId) {
      const mediators = await context.dependencyManager.resolve(DidCommMediationRecipientApi).getMediators()
      const mediation = mediators.find((m) => m.id === options.mediatorId)
      const connection = mediation
        ? await context.dependencyManager.resolve(DidCommConnectionRepository).findById(context, mediation.connectionId)
        : undefined
      if (mediation && connection && isMarked(connection)) {
        return registerRoute(context, connection, mediation, did)
      }
    }
    return register(context, options, did)
  }
}

let acknowledging = false
function acknowledgeOnReturnRoute() {
  if (acknowledging) return
  acknowledging = true
  const protocol = DidCommMessagePickupV4Protocol.prototype as unknown as {
    processDelivery(context: { connection?: DidCommConnectionRecord }): Promise<DidCommMessage | undefined>
  }
  const processDelivery = protocol.processDelivery
  protocol.processDelivery = async function (context) {
    const reply = await processDelivery.call(this, context)
    if (isMarked(context.connection)) reply?.setReturnRouting(ReturnRouteTypes.all)
    return reply
  }
}

// Peers for trying DIDComm v2 by hand in the Bifold app on a simulator or emulator: a mediator speaking
// Coordinate Mediation 1.0 and 2.0, and an issuer that speaks DIDComm v1 and v2. The issuer greets each new
// connection and echoes chat messages back.
//
//   npm run peers
//
// It prints the mediator's invitations (paste one in the app first, to switch to this mediator): Coordinate
// Mediation 2.0, and 1.0 for a wallet with DIDComm v2 off (start the peers with E2E_MEDIATOR_FORWARDING=DirectDelivery
// for that wallet's implicit pickup). Then the issuer's. A control server on http://127.0.0.1:4999 lets you act as
// the issuer:
//   curl 127.0.0.1:4999/state                         connections and chat messages
//   curl -X POST 127.0.0.1:4999/send -d 'Hello'       send a chat message on the latest connection
//   curl -X POST 127.0.0.1:4999/invitation?v=v1       a new issuer invitation (v1 or v2)
//
// On an Android emulator 127.0.0.1 is the emulator itself. Give the peers fixed ports and map them:
//   E2E_MEDIATOR_PORT=5001 E2E_ISSUER_PORT=5002 npm run peers
//   adb reverse tcp:5001 tcp:5001 && adb reverse tcp:5002 tcp:5002
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'

import type { BaseEvent } from '@credo-ts/core'

import {
  type DidCommBasicMessageRecord,
  DidCommBasicMessageEventTypes,
  DidCommBasicMessageRole,
  DidCommConnectionEventTypes,
  type DidCommConnectionStateChangedEvent,
  DidCommDidExchangeState,
  type DidCommVersion,
} from '@credo-ts/didcomm'

import { mediatorInvitationUrl, startIssuer, startMediator } from './support/agents'
import { SharedIndyRegistry } from './support/registry'

const CONTROL_PORT = Number(process.env.PEERS_CONTROL_PORT ?? 4999)
const INVITATIONS_FILE = process.env.PEERS_INVITATIONS_FILE

// Stores in files: an in-memory store is lost after a while in a long-running process
process.env.E2E_STORE_DIR ??= mkdtempSync(join(tmpdir(), 'bifold-peers-'))

const mediator = await startMediator(['v1', 'v2'])
const issuer = await startIssuer('Simulator Issuer', new SharedIndyRegistry(), ['v1', 'v2'])

const log = (...args: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...args)

async function issuerInvitation(version: DidCommVersion) {
  const { outOfBandInvitation } = await issuer.modules.didcomm.oob.createInvitation({
    didCommVersion: version,
    label: issuer.label,
    goal: `Chat with the simulator issuer over DIDComm ${version}`,
    multiUseInvitation: true,
  })
  return outOfBandInvitation.toUrl({ domain: 'https://issuer.example' })
}

let latestConnectionId: string | undefined

issuer.events.on<DidCommConnectionStateChangedEvent>(
  DidCommConnectionEventTypes.DidCommConnectionStateChanged,
  async ({ payload: { connectionRecord } }) => {
    log(
      `issuer connection ${connectionRecord.id} -> ${connectionRecord.state} (${connectionRecord.didcommVersion ?? 'v1'})`
    )
    if (connectionRecord.state !== DidCommDidExchangeState.Completed) return
    latestConnectionId = connectionRecord.id
    await issuer.modules.didcomm.basicMessages.sendMessage(
      connectionRecord.id,
      `Hello from the simulator issuer over DIDComm ${connectionRecord.didcommVersion ?? 'v1'}`
    )
  }
)

const onBasicMessage = async (event: BaseEvent) => {
  const record = (event.payload as { basicMessageRecord: DidCommBasicMessageRecord }).basicMessageRecord
  log(`issuer ${record.role === DidCommBasicMessageRole.Receiver ? 'got' : 'sent'}: ${record.content}`)
  if (record.role !== DidCommBasicMessageRole.Receiver) return
  latestConnectionId = record.connectionId
  await issuer.modules.didcomm.basicMessages.sendMessage(record.connectionId, `Echo: ${record.content}`)
}
issuer.events.on(DidCommBasicMessageEventTypes.DidCommBasicMessageStateChanged, onBasicMessage)
issuer.events.on(DidCommBasicMessageEventTypes.DidCommBasicMessageV2StateChanged, onBasicMessage)

const invitations = {
  mediator: await mediatorInvitationUrl(mediator, 'v2'),
  mediatorV1: await mediatorInvitationUrl(mediator, 'v1'),
  issuerV2: await issuerInvitation('v2'),
  issuerV1: await issuerInvitation('v1'),
}
if (INVITATIONS_FILE) writeFileSync(INVITATIONS_FILE, JSON.stringify(invitations, null, 2))
log('Mediator invitation (Coordinate Mediation 2.0):', invitations.mediator)
log('Mediator invitation (Coordinate Mediation 1.0, for DIDComm v2 off):', invitations.mediatorV1)
log('Issuer invitation (out-of-band 2.0):', invitations.issuerV2)
log('Issuer invitation (out-of-band 1.1):', invitations.issuerV1)

const readBody = (req: import('node:http').IncomingMessage) =>
  new Promise<string>((resolve) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => resolve(body))
  })

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (req.method === 'GET' && url.pathname === '/state') {
      const connections = await issuer.modules.didcomm.connections.getAll()
      const messages = await issuer.modules.didcomm.basicMessages.findAllByQuery({})
      res.end(
        JSON.stringify(
          {
            connections: connections.map((c) => ({
              id: c.id,
              state: c.state,
              didcommVersion: c.didcommVersion,
              theirDid: c.theirDid,
            })),
            messages: messages
              .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
              .map((m) => ({ connectionId: m.connectionId, role: m.role, content: m.content, sentTime: m.sentTime })),
          },
          null,
          2
        )
      )
    } else if (req.method === 'POST' && url.pathname === '/send') {
      const connectionId = url.searchParams.get('connection') ?? latestConnectionId
      if (!connectionId) throw new Error('No connection yet')
      await issuer.modules.didcomm.basicMessages.sendMessage(connectionId, await readBody(req))
      res.end('sent\n')
    } else if (req.method === 'POST' && url.pathname === '/invitation') {
      res.end(`${await issuerInvitation((url.searchParams.get('v') ?? 'v2') as DidCommVersion)}\n`)
    } else {
      res.statusCode = 404
      res.end('GET /state, POST /send, POST /invitation?v=v2\n')
    }
  } catch (error) {
    res.statusCode = 500
    res.end(`${(error as Error).message}\n`)
  }
}).listen(CONTROL_PORT, '127.0.0.1', () => log(`Control server on http://127.0.0.1:${CONTROL_PORT}`))

import { DidCommBasicMessageRecord, DidCommConnectionRecord, DidCommCredentialExchangeRecord, DidCommProofExchangeRecord } from '@credo-ts/didcomm'
import { BifoldAgent } from './agent'

interface ConnectionWithMessages {
  conn: DidCommConnectionRecord
  msgs: (DidCommBasicMessageRecord | DidCommCredentialExchangeRecord | DidCommProofExchangeRecord)[]
}

interface ConnectionWithLatestMessage {
  conn: DidCommConnectionRecord
  latestMsg: DidCommBasicMessageRecord | DidCommCredentialExchangeRecord | DidCommProofExchangeRecord
}

/**
 * Function to fetch contacts (connections) in order of latest chat message without using hooks
 * @param agent - Credo agent
 * @returns ConnectionRecord[] sorted by most recent message
 */
export const fetchContactsByLatestMessage = async (
  agent: BifoldAgent,
  connections: DidCommConnectionRecord[]
): Promise<DidCommConnectionRecord[]> => {
  const connectionsWithMessages = await Promise.all<ConnectionWithMessages>(
    connections.map(
      async (conn: DidCommConnectionRecord): Promise<ConnectionWithMessages> => ({
        conn,
        msgs: [
          ...(await agent.modules.didcomm.basicMessages.findAllByQuery({ connectionId: conn.id })),
          ...(await agent.modules.didcomm.proofs.findAllByQuery({ connectionId: conn.id })),
          ...(await agent.modules.didcomm.credentials.findAllByQuery({ connectionId: conn.id })),
        ],
      })
    )
  )

  const connectionsWithLatestMessage: ConnectionWithLatestMessage[] = connectionsWithMessages.map((pair) => {
    return {
      conn: pair.conn,
      latestMsg: pair.msgs.reduce(
        (acc, cur) => {
          const accDate = acc.updatedAt || acc.createdAt
          const curDate = cur.updatedAt || cur.createdAt
          return accDate > curDate ? acc : cur
        },
        // Initial value if no messages exist for this connection is a placeholder with the date the connection was created
        { createdAt: pair.conn.createdAt } as DidCommBasicMessageRecord | DidCommCredentialExchangeRecord | DidCommProofExchangeRecord
      ),
    }
  })

  return connectionsWithLatestMessage
    .sort(
      (a, b) =>
        new Date(b.latestMsg.updatedAt || b.latestMsg.createdAt).valueOf() -
        new Date(a.latestMsg.updatedAt || a.latestMsg.createdAt).valueOf()
    )
    .map((pair) => pair.conn)
}

export function getConnectionName(
  connection: DidCommConnectionRecord | undefined,
  alternateContactNames: Record<string, string>
): string {
  const alternateName = connection?.id && alternateContactNames[connection.id]

  // A DIDComm v2 invitation has no label: Credo stores the invitation's goal as `theirLabel`, so an alias
  // is the better name, and the peer's DID the last resort before the record id.
  if (connection?.didcommVersion === 'v2') {
    return (
      alternateName || connection.alias || connection.theirLabel || shortenDid(connection.theirDid) || connection.id
    )
  }

  return alternateName || connection?.theirLabel || connection?.alias || connection?.id || ''
}

/**
 * Shortens a DID for display, for example `did:peer:4zQmXv…k7Lp`
 */
export function shortenDid(did?: string): string | undefined {
  if (!did) return undefined
  const separator = did.lastIndexOf(':')
  const method = did.slice(0, separator + 1)
  const identifier = did.slice(separator + 1)
  return identifier.length > 12 ? `${method}${identifier.slice(0, 6)}…${identifier.slice(-4)}` : did
}

/**
 * Removes a DIDComm connection. A DIDComm v2 connection is hung up first, so the peer learns that it's gone.
 */
export async function removeConnection(agent: BifoldAgent, connection: DidCommConnectionRecord): Promise<void> {
  const { connections } = agent.modules.didcomm
  if (connection.didcommVersion === 'v2') {
    await connections.hangup({ connectionId: connection.id, deleteAfterHangup: true })
    return
  }
  await connections.deleteById(connection.id)
}

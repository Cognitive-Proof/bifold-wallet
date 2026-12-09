import { parseDid } from '@credo-ts/core'
import type { DidCommHandshakeProtocol, DidCommOutOfBandRecord } from '@credo-ts/didcomm'

import type { BifoldAgent } from './agent'

// No React Native imports here: the DIDComm end-to-end tests (e2e/didcomm-v2) load this file under Node.

/**
 * Get a oob record and connection record from a URI using built-in Credo methods
 * @param uri a URI that is either a redirect URL or contains a base64 encoded connection invite in query params
 * @param agent an Agent instance
 * @param implicitInvitations a boolean to determine if implicit invitation behavior should be used
 * @param reuseConnection a boolean to determine if connection reuse should be allowed
 * @returns an object containing an OOB record and, if not connectionless, a connection record
 */
export const connectFromInvitation = async (
  uri: string,
  agent: BifoldAgent | undefined,
  implicitInvitations: boolean = false,
  reuseConnection: boolean = false
): Promise<DidCommOutOfBandRecord> => {
  const invitation = await agent?.modules.didcomm.oob.parseInvitation(uri)

  if (!invitation) {
    throw new Error('Could not parse invitation from URL')
  }

  // An out-of-band 2.0 invitation has no handshake protocols, so it is never an implicit invitation
  if (implicitInvitations && !invitation.v2Invitation) {
    try {
      if (invitation.getDidServices().length > 0) {
        const did = parseDid(invitation.getDidServices()[0])
        const record = await agent?.modules.didcomm.oob.receiveImplicitInvitation({
          did: did.did,
          label: invitation.label ?? '',
          handshakeProtocols: invitation.handshakeProtocols as DidCommHandshakeProtocol[] | undefined,
        })

        return record?.outOfBandRecord as DidCommOutOfBandRecord
      }
    } catch {
      // don't throw an error, will try to connect again below
    }
  }

  const record = await agent?.modules.didcomm.oob.receiveInvitation(invitation, {
    reuseConnection,
    label: 'didcomm-oob-invitation',
  })

  // An out-of-band 2.0 invitation has no handshake: the inviter makes its connection only when the wallet's
  // first message arrives. Send a trust ping, so the contact is connected on both sides.
  if (invitation.v2Invitation && record?.connectionRecord) {
    try {
      await agent?.modules.didcomm.connections.sendPing(record.connectionRecord.id, {})
    } catch (error) {
      agent?.config.logger.warn(`Trust ping after out-of-band 2.0 invitation failed: ${error}`)
    }
  }

  return record?.outOfBandRecord as DidCommOutOfBandRecord
}

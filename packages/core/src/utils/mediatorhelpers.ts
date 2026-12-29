import { Agent, AgentContext, JsonEncoder } from '@credo-ts/core'
import { DidCommMediationRecipientService, DidCommMediationRecord } from '@credo-ts/didcomm'

import { provisionRouteProofMediator, ROUTE_PROOF_MEDIATOR_GOAL_CODE } from '../modules/utopia-credentials/mediatorRoute'

/** A Cognitive-Proof mediator: an out-of-band 2.0 invitation to request mediation (see mediatorRoute.ts) */
const isRouteProofMediator = (invitation: { goalCode?: string; v2Invitation?: unknown }) =>
  Boolean(invitation.v2Invitation) && invitation.goalCode === ROUTE_PROOF_MEDIATOR_GOAL_CODE

export const isMediatorInvitation = async (agent: Agent, url: string): Promise<boolean> => {
  try {
    const invitation = await agent.modules.didcomm.oob.parseInvitation(url)
    if (!invitation) {
      return false
    }

    if (invitation.goalCode === 'aries.vc.mediate' || isRouteProofMediator(invitation)) {
      agent.config.logger.info(`Invitation is a mediator invitation with goal code: ${invitation.goalCode}`)
      return true
    }

    return false
  } catch (error) {
    agent.config.logger.error(`Invitation is not a mediator invitation.`, error as Error)
    return false
  }
}

const provisionMediationRecordFromMediatorUrl = async (
  agent: Agent,
  url: string
): Promise<DidCommMediationRecord | undefined> => {
  const { oob, connections, mediationRecipient } = agent.modules.didcomm
  try {
    const invitation = await oob.parseInvitation(url)
    if (!invitation) {
      agent.config.logger.error(`No invitation found in URL: ${url}`)
      return undefined
    }

    const outOfBandRecord = await oob.findByReceivedInvitationId(invitation.id)
    let [connection] = outOfBandRecord ? await connections.findAllByOutOfBandId(outOfBandRecord.id) : []

    // A connection that never completed is left from an earlier attempt that failed: waiting on it would only time
    // out, so start again from the invitation.
    if (connection && !connection.isReady && outOfBandRecord) {
      agent.config.logger.warn(`Mediator connection ${connection.id} never completed; connecting again`)
      await connections.deleteById(connection.id)
      await oob.deleteById(outOfBandRecord.id)
      connection = undefined
    }

    if (!connection) {
      // As Credo provisions its own mediator: the connection to a mediator is routed by no other mediator, and the
      // label must be a string (Credo 0.8 no longer fills one in, and refuses to send a request without it).
      const routing = await mediationRecipient.getRouting({ useDefaultMediator: false })
      const { connectionRecord: newConnection } = await oob.receiveInvitation(invitation, { label: '', routing })

      if (!newConnection) {
        agent.config.logger.error(`Failed to create connection from invitation: ${JSON.stringify(invitation, null, 2)}`)
        return
      }
      connection = newConnection
    }

    const result = connection.isReady ? connection : await connections.returnWhenIsConnected(connection.id)
    return isRouteProofMediator(invitation)
      ? provisionRouteProofMediator(agent, result)
      : mediationRecipient.provision(result)
  } catch (error) {
    agent.config.logger.error(`Failed to provision the mediator from its URL: ${error}`)
    return
  }
}

/**
 * Makes the mediator of `mediatorUrl` the default one, connecting to it and requesting mediation first if needed.
 *
 * @returns whether it is now the default mediator: false when it could not be reached or provisioned, and the
 * default mediator is then unchanged
 */
export const setMediationToDefault = async (agent: Agent, mediatorUrl: string): Promise<boolean> => {
  const mediationRecord = await provisionMediationRecordFromMediatorUrl(agent, mediatorUrl)
  if (!mediationRecord) {
    agent.config.logger.error(`Could not provision the mediator at ${mediatorUrl}`)
    return false
  }

  const currentDefault = await agent.modules.didcomm.mediationRecipient.findDefaultMediator()
  if (currentDefault?.id === mediationRecord.id) {
    agent.config.logger.info(`Default mediator already set: ${mediationRecord.id}`)
    return true
  }

  await agent.modules.didcomm.mediationRecipient.setDefaultMediator(mediationRecord)
  agent.config.logger.info(`setting default mediator with record: ${JSON.stringify(mediationRecord)}`)
  return true
}

/**
 * Whether a mediator URL holds an out-of-band 2.0 invitation (DIDComm v2), read from its `_oob` or `oob` parameter.
 * A URL that cannot be read is treated as not v2.
 */
export const isDidCommV2Invitation = (url: string): boolean => {
  try {
    const params = new URL(url).searchParams
    const encoded = params.get('_oob') ?? params.get('oob')
    if (!encoded) return false
    const decode = (): { type?: string; '@type'?: string } => {
      try {
        return JsonEncoder.fromBase64Url(encoded)
      } catch {
        return JsonEncoder.fromBase64(encoded)
      }
    }
    const invitation = decode()
    return (invitation.type ?? invitation['@type'] ?? '').includes('/out-of-band/2.')
  } catch {
    return false
  }
}

/**
 * The mediator to use when DIDComm v2 is off: the first of the wallet's mediators that is not a v2 invitation, or ''
 * (no mediator) when there is none.
 */
export const mediatorWithoutDidCommV2 = (mediatorUrls: string[]): string =>
  mediatorUrls.find((url) => url && !isDidCommV2Invitation(url)) ?? ''

/**
 * When DIDComm v2 is off, a default mediator reached over a v2 connection (Coordinate Mediation 2.0) cannot be used:
 * message pickup and keylist updates fail, so the wallet receives nothing and cannot add contacts. This makes
 * `fallbackMediatorUrl` the default mediator instead, or clears the default when it is '', and restarts message
 * pickup. Call it after the agent is initialized.
 *
 * @returns true when the default mediator was replaced
 */
export const replaceDidCommV2DefaultMediator = async (agent: Agent, fallbackMediatorUrl: string): Promise<boolean> => {
  const mediationRecipient = agent.modules.didcomm.mediationRecipient
  const mediatorConnection = await mediationRecipient.findDefaultMediatorConnection()
  if (mediatorConnection?.didcommVersion !== 'v2') return false

  agent.config.logger.warn(
    `DIDComm v2 is off but the default mediator (connection ${mediatorConnection.id}) needs it; ` +
      (fallbackMediatorUrl ? 'switching to a v1 mediator' : 'clearing the default mediator')
  )
  await mediationRecipient.stopMessagePickup()
  await agent.context.dependencyManager
    .resolve<DidCommMediationRecipientService>(DidCommMediationRecipientService)
    .clearDefaultMediator(agent.context as AgentContext)

  if (fallbackMediatorUrl) {
    await setMediationToDefault(agent, fallbackMediatorUrl)
    const defaultMediator = await mediationRecipient.findDefaultMediator()
    if (defaultMediator) {
      mediationRecipient.initiateMessagePickup(defaultMediator).catch((error: unknown) => {
        agent.config.logger.warn(`Error initiating message pickup with mediator ${defaultMediator.id}`, {
          error,
        })
      })
    }
  }

  return true
}

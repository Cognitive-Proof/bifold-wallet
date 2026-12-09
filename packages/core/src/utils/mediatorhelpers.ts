import { Agent, AgentContext, JsonEncoder } from '@credo-ts/core'
import { DidCommMediationRecipientService, DidCommMediationRecord } from '@credo-ts/didcomm'

export const isMediatorInvitation = async (agent: Agent, url: string): Promise<boolean> => {
  try {
    const invitation = await agent.modules.didcomm.oob.parseInvitation(url)
    if (!invitation) {
      return false
    }

    if (invitation.goalCode === 'aries.vc.mediate') {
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
  try {
    const invitation = await agent.modules.didcomm.oob.parseInvitation(url)
    if (!invitation) {
      agent.config.logger.error(`No invitation found in URL: ${url}`)
      return undefined
    }

    const outOfBandRecord = await agent.modules.didcomm.oob.findByReceivedInvitationId(invitation.id)
    let [connection] = outOfBandRecord
      ? await agent.modules.didcomm.connections.findAllByOutOfBandId(outOfBandRecord.id)
      : []

    if (!connection) {
      agent.config.logger.warn(`No connection found for out-of-band record: ${outOfBandRecord?.id}`)
      const invite = await agent.modules.didcomm.oob.parseInvitation(url)
      const { connectionRecord: newConnection } = await agent.modules.didcomm.oob.receiveInvitation(invite, {})

      if (!newConnection) {
        agent.config.logger.error(`Failed to create connection from invitation: ${JSON.stringify(invite, null, 2)}`)
        return
      }
      connection = newConnection
    }

    const result = connection.isReady
      ? connection
      : await agent.modules.didcomm.connections.returnWhenIsConnected(connection.id)
    return agent.modules.didcomm.mediationRecipient.provision(result)
  } catch (error) {
    agent.config.logger.error(`Failed to get connection ID from mediator URL: ${error}`)
    return
  }
}

export const setMediationToDefault = async (agent: Agent, mediatorUrl: string) => {
  const mediationRecord = await provisionMediationRecordFromMediatorUrl(agent, mediatorUrl)
  if (!mediationRecord) {
    agent.config.logger.error(`No connection record found for mediator URL: ${mediatorUrl}`)
    return
  }

  const currentDefault = await agent.modules.didcomm.mediationRecipient.findDefaultMediator()
  if (currentDefault?.connectionId === mediationRecord.id) {
    agent.config.logger.info(`Default mediator already set for connection ID: ${mediationRecord.id}`)
    return
  }

  await agent.modules.didcomm.mediationRecipient.setDefaultMediator(mediationRecord)
  agent.config.logger.info(`setting default mediator with record: ${JSON.stringify(mediationRecord)}`)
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

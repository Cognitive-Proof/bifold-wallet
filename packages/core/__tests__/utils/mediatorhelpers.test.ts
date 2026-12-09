import { Agent } from '@credo-ts/core'
import { DidCommMediationRecipientService } from '@credo-ts/didcomm'

import {
  isDidCommV2Invitation,
  mediatorWithoutDidCommV2,
  replaceDidCommV2DefaultMediator,
} from '../../src/utils/mediatorhelpers'

const base64 = (json: object) => Buffer.from(JSON.stringify(json)).toString('base64')
const base64Url = (json: object) => Buffer.from(JSON.stringify(json)).toString('base64url')

const v2Mediator = `https://mediator.example?_oob=${base64Url({
  typ: 'application/didcomm-plain+json',
  type: 'https://didcomm.org/out-of-band/2.0/invitation',
  id: 'v2',
})}`
const v1Mediator = `https://mediator.example?oob=${base64({
  '@type': 'https://didcomm.org/out-of-band/1.1/invitation',
  '@id': 'v1',
})}`
const legacyV1Mediator = `https://mediator.example?c_i=${base64({
  '@type': 'https://didcomm.org/connections/1.0/invitation',
})}`

describe('isDidCommV2Invitation', () => {
  test('an out-of-band 2.0 invitation is v2', () => {
    expect(isDidCommV2Invitation(v2Mediator)).toBe(true)
  })

  test('out-of-band 1.1 and connections 1.0 invitations are not v2', () => {
    expect(isDidCommV2Invitation(v1Mediator)).toBe(false)
    expect(isDidCommV2Invitation(legacyV1Mediator)).toBe(false)
  })

  test('an empty or unreadable URL is not v2', () => {
    expect(isDidCommV2Invitation('')).toBe(false)
    expect(isDidCommV2Invitation('not a url')).toBe(false)
    expect(isDidCommV2Invitation('https://mediator.example?_oob=%%%')).toBe(false)
  })
})

describe('mediatorWithoutDidCommV2', () => {
  test('picks the first mediator that is not v2', () => {
    expect(mediatorWithoutDidCommV2(['', v2Mediator, v1Mediator, legacyV1Mediator])).toBe(v1Mediator)
  })

  test('is empty (no mediator) when every mediator is v2 or empty', () => {
    expect(mediatorWithoutDidCommV2(['', v2Mediator])).toBe('')
    expect(mediatorWithoutDidCommV2([])).toBe('')
  })
})

describe('replaceDidCommV2DefaultMediator', () => {
  const v1Connection = { id: 'v1-connection', didcommVersion: 'v1', isReady: true }

  const makeAgent = (defaultMediatorConnection: { id: string; didcommVersion?: string } | null) => {
    const clearDefaultMediator = jest.fn()
    const v1Mediation = { id: 'v1-mediation', connectionId: v1Connection.id }
    let defaultMediation: object | null = defaultMediatorConnection ? { id: 'v2-mediation' } : null
    const mediationRecipient = {
      findDefaultMediatorConnection: jest.fn().mockResolvedValue(defaultMediatorConnection),
      stopMessagePickup: jest.fn().mockResolvedValue(undefined),
      provision: jest.fn().mockResolvedValue(v1Mediation),
      findDefaultMediator: jest.fn(async () => defaultMediation),
      setDefaultMediator: jest.fn(async (mediation: object) => {
        defaultMediation = mediation
      }),
      initiateMessagePickup: jest.fn().mockResolvedValue(undefined),
    }
    const agent = {
      config: { logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } },
      context: {
        dependencyManager: {
          resolve: jest.fn((token: unknown) =>
            token === DidCommMediationRecipientService ? { clearDefaultMediator } : undefined
          ),
        },
      },
      modules: {
        didcomm: {
          mediationRecipient,
          oob: {
            parseInvitation: jest.fn().mockResolvedValue({ id: 'v1' }),
            findByReceivedInvitationId: jest.fn().mockResolvedValue({ id: 'oob-v1' }),
          },
          connections: { findAllByOutOfBandId: jest.fn().mockResolvedValue([v1Connection]) },
        },
      },
    } as unknown as Agent
    return { agent, mediationRecipient, clearDefaultMediator, v1Mediation }
  }

  test('leaves a v1 default mediator alone', async () => {
    const { agent, mediationRecipient, clearDefaultMediator } = makeAgent({ id: 'm', didcommVersion: 'v1' })

    await expect(replaceDidCommV2DefaultMediator(agent, v1Mediator)).resolves.toBe(false)
    expect(mediationRecipient.stopMessagePickup).not.toHaveBeenCalled()
    expect(clearDefaultMediator).not.toHaveBeenCalled()
  })

  test('does nothing without a default mediator', async () => {
    const { agent, clearDefaultMediator } = makeAgent(null)

    await expect(replaceDidCommV2DefaultMediator(agent, v1Mediator)).resolves.toBe(false)
    expect(clearDefaultMediator).not.toHaveBeenCalled()
  })

  test('switches a v2 default mediator to the v1 fallback and restarts pickup', async () => {
    const { agent, mediationRecipient, clearDefaultMediator, v1Mediation } = makeAgent({
      id: 'm',
      didcommVersion: 'v2',
    })

    await expect(replaceDidCommV2DefaultMediator(agent, v1Mediator)).resolves.toBe(true)
    expect(mediationRecipient.stopMessagePickup).toHaveBeenCalled()
    expect(clearDefaultMediator).toHaveBeenCalled()
    expect(mediationRecipient.provision).toHaveBeenCalledWith(v1Connection)
    expect(mediationRecipient.setDefaultMediator).toHaveBeenCalledWith(v1Mediation)
    expect(mediationRecipient.initiateMessagePickup).toHaveBeenCalledWith(v1Mediation)
  })

  test('clears a v2 default mediator when there is no fallback', async () => {
    const { agent, mediationRecipient, clearDefaultMediator } = makeAgent({ id: 'm', didcommVersion: 'v2' })

    await expect(replaceDidCommV2DefaultMediator(agent, '')).resolves.toBe(true)
    expect(clearDefaultMediator).toHaveBeenCalled()
    expect(mediationRecipient.provision).not.toHaveBeenCalled()
    expect(mediationRecipient.initiateMessagePickup).not.toHaveBeenCalled()
  })
})

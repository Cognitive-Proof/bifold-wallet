jest.mock('@credo-ts/react-native', () => ({
  ...jest.requireActual('../../__mocks__/@credo-ts/react-native'),
  SecureEnvironmentKeyManagementService: class {
    public readonly backend = 'secureEnvironment'
  },
}))

import { getAgentModules } from '../../src/utils/agent'

const options = {
  walletSecret: { id: 'wallet', key: 'key', salt: 'salt' },
  indyNetworks: [],
  mediatorInvitationUrl: 'https://mediator.example.com?oob=abc',
}

describe('getAgentModules', () => {
  test('speaks only DIDComm v1 by default', () => {
    const modules = getAgentModules(options)

    expect(modules.didcomm.config.didcommVersions).toEqual(['v1'])
    expect(modules.didcomm.modules.mediationRecipient?.config.mediationProtocolVersions).toEqual(['v1'])
  })

  test('speaks DIDComm v1 and v2 when DIDComm v2 is enabled', () => {
    const modules = getAgentModules({ ...options, enableDidCommV2: true })

    expect(modules.didcomm.config.didcommVersions).toEqual(['v1', 'v2'])
    expect(modules.didcomm.modules.mediationRecipient?.config.mediationProtocolVersions).toEqual(['v1', 'v2'])
  })
})

// Stands in for @credo-ts/react-native under Node. The DIDComm flows never use the secure environment backend.
import { agentDependencies } from '@credo-ts/node'

export { agentDependencies }

export class SecureEnvironmentKeyManagementService {
  public readonly backend = 'secureEnvironment'

  public isOperationSupported() {
    return false
  }
}

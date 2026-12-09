import type { SecureEnvironmentCreateKeyOptions } from '@credo-ts/react-native'

/**
 * Options for keys created in the `secureEnvironment` KMS backend.
 *
 * Signing doesn't ask for user authentication: the wallet is already unlocked by its own PIN or biometrics.
 * The key must be in the device's trusted execution environment, and goes in StrongBox where the device has it.
 */
export const SECURE_ENVIRONMENT_KEY_OPTIONS: SecureEnvironmentCreateKeyOptions = {
  userAuthentication: false,
  minimumKeyStorage: 'trustedEnvironment',
}

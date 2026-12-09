// did:indy AnonCreds object identifiers, as defined by the did:indy method:
// did:indy:<namespace>:<namespace identifier>/anoncreds/v0/<object type>/...
const didIndyAnonCredsBase =
  /^did:indy:(?:[a-z][_a-z0-9-]*(?::[a-z][_a-z0-9-]*)?):([1-9A-HJ-NP-Za-km-z]{21,22})\/anoncreds\/v0/
const didIndySchemaIdRegex = new RegExp(`${didIndyAnonCredsBase.source}/SCHEMA/(.+)/([0-9.]+)$`)
const didIndyCredentialDefinitionIdRegex = new RegExp(`${didIndyAnonCredsBase.source}/CLAIM_DEF/([1-9][0-9]*)/(.+)$`)

/**
 * Returns the legacy (unqualified) Indy identifier of a did:indy schema or credential definition id,
 * or undefined for any other identifier.
 *
 * OCA bundle indexes may list either form, so both are matched. Credo 0.8 removed its own helper
 * (`getUnQualifiedDidIndyDid`) with the rest of its unqualified identifier support.
 */
export const getLegacyIndyIdentifier = (identifier: string): string | undefined => {
  const schema = identifier.match(didIndySchemaIdRegex)
  if (schema) {
    const [, namespaceIdentifier, schemaName, schemaVersion] = schema
    return `${namespaceIdentifier}:2:${schemaName}:${schemaVersion}`
  }

  const credentialDefinition = identifier.match(didIndyCredentialDefinitionIdRegex)
  if (credentialDefinition) {
    const [, namespaceIdentifier, schemaSeqNo, tag] = credentialDefinition
    return `${namespaceIdentifier}:3:CL:${schemaSeqNo}:${tag}`
  }

  return undefined
}

import { AnonCredsCredentialMetadataKey } from '@credo-ts/anoncreds'
import { DidCommCredentialExchangeRecord as CredentialRecord } from '@credo-ts/didcomm'
import type { Agent } from '@credo-ts/core'

import { credentialSchema } from './schema'
import { ensureCredentialMetadata, getEffectiveCredentialName } from './credential'
import { BifoldLogger } from '../services/logger'

// Indy schema and credential definition ids, in both the did:indy and the legacy (unqualified) form.
// Credo 0.8 parses only did:indy ids, but most credentials issued on Indy networks carry legacy ids.
const didIndyAnonCredsBase = 'did:indy:[a-z][_a-z0-9-]*(?::[a-z][_a-z0-9-]*)?:[1-9A-HJ-NP-Za-km-z]{21,22}/anoncreds/v0'
const indySchemaIdRegexes = [
  new RegExp(`^${didIndyAnonCredsBase}/SCHEMA/(.+)/([0-9.]+)$`),
  /^[a-zA-Z0-9]{21,22}:2:(.+):([0-9.]+)$/,
]
const indyCredentialDefinitionIdRegexes = [
  new RegExp(`^${didIndyAnonCredsBase}/CLAIM_DEF/[1-9][0-9]*/(.+)$`),
  /^[a-zA-Z0-9]{21,22}:3:CL:[1-9][0-9]*:(.+)$/,
]

const getIndySchemaName = (schemaId: string): string | undefined =>
  indySchemaIdRegexes.map((regex) => schemaId.match(regex)?.[1]).find((name) => name !== undefined)

const getIndyCredentialDefinitionTag = (credDefId: string): string | undefined =>
  indyCredentialDefinitionIdRegexes.map((regex) => credDefId.match(regex)?.[1]).find((tag) => tag !== undefined)

// Fallback default credential name when no other name is available
export const fallbackDefaultCredentialNameValue = 'Credential'

// Default credential definition tag value
export const defaultCredDefTag = 'default'

// Normalize incoming identifiers by trimming whitespace and converting empty strings to undefined
function normalizeId(id?: string): string | undefined {
  if (typeof id !== 'string') return undefined
  const trimmed = id.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

export async function getCredentialName(credDefId?: string, schemaId?: string): Promise<string> {
  const normalizedCredDefId = normalizeId(credDefId)
  const normalizedSchemaId = normalizeId(schemaId)
  return parseIndyCredDefId(normalizedCredDefId, normalizedSchemaId)
}

function parseIndyCredDefId(credDefId?: string, schemaId?: string): string {
  let name = fallbackDefaultCredentialNameValue
  if (credDefId) {
    try {
      name = getIndyCredentialDefinitionTag(credDefId) ?? name
    } catch {
      // If parsing fails, keep the default name
    }
  }
  if (
    name.toLowerCase() === defaultCredDefTag ||
    name.toLowerCase() === fallbackDefaultCredentialNameValue.toLowerCase()
  ) {
    if (schemaId) {
      try {
        name = getIndySchemaName(schemaId) ?? fallbackDefaultCredentialNameValue
      } catch {
        // If parsing fails, keep the default name
        name = fallbackDefaultCredentialNameValue
      }
    } else {
      name = fallbackDefaultCredentialNameValue
    }
  }
  return name
}

function credentialDefinition(credential: CredentialRecord): string | undefined {
  return credential.metadata.get(AnonCredsCredentialMetadataKey)?.credentialDefinitionId
}

export function getSchemaName(credential: CredentialRecord): string | undefined {
  const metadata = credential.metadata.get(AnonCredsCredentialMetadataKey)
  const schemaName = metadata?.schemaName
  return schemaName
}

export function getCredDefTag(credential: CredentialRecord): string | undefined {
  const metadata = credential.metadata.get(AnonCredsCredentialMetadataKey)
  const credDefTag = metadata?.credDefTag
  return credDefTag
}

export async function parsedCredDefNameFromCredential(
  credential: CredentialRecord,
  agent?: Agent,
  logger?: BifoldLogger
): Promise<string> {
  // Ensure metadata is cached if agent is provided
  if (agent) {
    try {
      await ensureCredentialMetadata(credential, agent, undefined, logger)
    } catch (error) {
      // If metadata restoration fails, we'll fall back to parsing IDs or default name
      logger?.warn('Failed to restore credential metadata in parsedCredDefNameFromCredential', {
        error: error as Error,
      })
    }
  }

  // Check if we have cached metadata
  const cachedSchemaName = getSchemaName(credential)

  if (cachedSchemaName) {
    // Use the priority waterfall logic (OCA name > credDefTag > schemaName > fallback)
    return getEffectiveCredentialName(credential)
  }

  // Fallback: parse the IDs if metadata is not cached and no agent to resolve
  const fallbackName = await getCredentialName(credentialDefinition(credential), credentialSchema(credential))
  return fallbackName
}

export async function parsedCredDefName(credentialDefinitionId: string, schemaId: string): Promise<string> {
  return getCredentialName(credentialDefinitionId, schemaId)
}

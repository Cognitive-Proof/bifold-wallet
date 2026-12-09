// An AnonCreds registry kept in memory and shared by every agent in the test process. It hands out
// did:indy identifiers, the only kind Credo 0.8 resolves for Indy, so the wallet sees what it would see
// from an Indy ledger without a ledger to write to.
// Adapted from Credo's InMemoryAnonCredsRegistry (Apache-2.0), packages/anoncreds/tests.
import type {
  AnonCredsCredentialDefinition,
  AnonCredsRegistry,
  AnonCredsRevocationRegistryDefinition,
  AnonCredsRevocationStatusList,
  AnonCredsSchema,
  GetCredentialDefinitionReturn,
  GetRevocationRegistryDefinitionReturn,
  GetRevocationStatusListReturn,
  GetSchemaReturn,
  RegisterCredentialDefinitionOptions,
  RegisterCredentialDefinitionReturn,
  RegisterRevocationRegistryDefinitionOptions,
  RegisterRevocationRegistryDefinitionReturn,
  RegisterRevocationStatusListOptions,
  RegisterRevocationStatusListReturn,
  RegisterSchemaOptions,
  RegisterSchemaReturn,
} from '@credo-ts/anoncreds'
import type { AgentContext } from '@credo-ts/core'

export const INDY_NAMESPACE = 'e2e:test'

const notFound = (what: string, id: string) => ({
  resolutionMetadata: { error: 'notFound', message: `${what} ${id} not found in the e2e registry` },
})

const namespaceOf = (id: string) => ({ didIndyNamespace: id.split(':')[2] + ':' + id.split(':')[3].split('/')[0] })

export class SharedIndyRegistry implements AnonCredsRegistry {
  public readonly methodName = 'indy'
  public readonly supportedIdentifier = new RegExp(`^did:indy:${INDY_NAMESPACE}:`)
  public readonly allowsCaching = false
  public readonly allowsLocalRecord = true

  private schemas = new Map<string, AnonCredsSchema>()
  private credentialDefinitions = new Map<string, AnonCredsCredentialDefinition>()
  private revocationRegistryDefinitions = new Map<string, AnonCredsRevocationRegistryDefinition>()
  private statusLists = new Map<string, AnonCredsRevocationStatusList[]>()
  private nextSeqNo = 10

  public getIdentifierVariants(identifier: string) {
    return [identifier]
  }

  public async getSchema(_: AgentContext, schemaId: string): Promise<GetSchemaReturn> {
    const schema = this.schemas.get(schemaId)
    if (!schema) return { ...notFound('Schema', schemaId), schemaId, schemaMetadata: {} }
    return { resolutionMetadata: {}, schema, schemaId, schemaMetadata: namespaceOf(schemaId) }
  }

  public async registerSchema(_: AgentContext, { schema }: RegisterSchemaOptions): Promise<RegisterSchemaReturn> {
    const schemaId = `${schema.issuerId}/anoncreds/v0/SCHEMA/${schema.name}/${schema.version}`
    this.schemas.set(schemaId, schema)
    this.seqNos.set(schemaId, this.nextSeqNo++)
    return { registrationMetadata: {}, schemaMetadata: {}, schemaState: { state: 'finished', schema, schemaId } }
  }

  private seqNos = new Map<string, number>()

  public async getCredentialDefinition(_: AgentContext, id: string): Promise<GetCredentialDefinitionReturn> {
    const credentialDefinition = this.credentialDefinitions.get(id)
    if (!credentialDefinition) {
      return { ...notFound('Credential definition', id), credentialDefinitionId: id, credentialDefinitionMetadata: {} }
    }
    return {
      resolutionMetadata: {},
      credentialDefinition,
      credentialDefinitionId: id,
      credentialDefinitionMetadata: namespaceOf(id),
    }
  }

  public async registerCredentialDefinition(
    _: AgentContext,
    { credentialDefinition }: RegisterCredentialDefinitionOptions
  ): Promise<RegisterCredentialDefinitionReturn> {
    const seqNo = this.seqNos.get(credentialDefinition.schemaId)
    if (seqNo === undefined) throw new Error(`Unknown schema ${credentialDefinition.schemaId}`)
    const credentialDefinitionId = `${credentialDefinition.issuerId}/anoncreds/v0/CLAIM_DEF/${seqNo}/${credentialDefinition.tag}`
    this.credentialDefinitions.set(credentialDefinitionId, credentialDefinition)
    return {
      registrationMetadata: {},
      credentialDefinitionMetadata: {},
      credentialDefinitionState: { state: 'finished', credentialDefinition, credentialDefinitionId },
    }
  }

  public async getRevocationRegistryDefinition(
    _: AgentContext,
    id: string
  ): Promise<GetRevocationRegistryDefinitionReturn> {
    const revocationRegistryDefinition = this.revocationRegistryDefinitions.get(id)
    if (!revocationRegistryDefinition) {
      return {
        ...notFound('Revocation registry definition', id),
        revocationRegistryDefinitionId: id,
        revocationRegistryDefinitionMetadata: {},
      }
    }
    return {
      resolutionMetadata: {},
      revocationRegistryDefinition,
      revocationRegistryDefinitionId: id,
      revocationRegistryDefinitionMetadata: namespaceOf(id),
    }
  }

  public async registerRevocationRegistryDefinition(
    _: AgentContext,
    { revocationRegistryDefinition }: RegisterRevocationRegistryDefinitionOptions
  ): Promise<RegisterRevocationRegistryDefinitionReturn> {
    const [seqNo, credentialDefinitionTag] = revocationRegistryDefinition.credDefId
      .split('/anoncreds/v0/CLAIM_DEF/')[1]
      .split('/')
    const revocationRegistryDefinitionId = `${revocationRegistryDefinition.issuerId}/anoncreds/v0/REV_REG_DEF/${seqNo}/${credentialDefinitionTag}/${revocationRegistryDefinition.tag}`
    this.revocationRegistryDefinitions.set(revocationRegistryDefinitionId, revocationRegistryDefinition)
    return {
      registrationMetadata: {},
      revocationRegistryDefinitionMetadata: {},
      revocationRegistryDefinitionState: {
        state: 'finished',
        revocationRegistryDefinition,
        revocationRegistryDefinitionId,
      },
    }
  }

  public async getRevocationStatusList(
    _: AgentContext,
    revocationRegistryId: string,
    timestamp: number
  ): Promise<GetRevocationStatusListReturn> {
    const lists = (this.statusLists.get(revocationRegistryId) ?? []).filter((list) => list.timestamp <= timestamp)
    const revocationStatusList = lists[lists.length - 1]
    if (!revocationStatusList) {
      return { ...notFound(`Status list at ${timestamp} for`, revocationRegistryId), revocationStatusListMetadata: {} }
    }
    return { resolutionMetadata: {}, revocationStatusList, revocationStatusListMetadata: {} }
  }

  public async registerRevocationStatusList(
    _: AgentContext,
    { revocationStatusList, options }: RegisterRevocationStatusListOptions
  ): Promise<RegisterRevocationStatusListReturn> {
    const lists = this.statusLists.get(revocationStatusList.revRegDefId) ?? []
    const timestamp = (options.timestamp as number | undefined) ?? Math.floor(Date.now() / 1000)
    const list = { ...revocationStatusList, timestamp }
    this.statusLists.set(revocationStatusList.revRegDefId, [...lists, list])
    return {
      registrationMetadata: {},
      revocationStatusListMetadata: {},
      revocationStatusListState: { state: 'finished', revocationStatusList: list },
    }
  }
}

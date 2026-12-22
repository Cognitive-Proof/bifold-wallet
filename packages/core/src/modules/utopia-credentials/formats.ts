// The utopia/…@v1 formats as Credo format services, for a wallet: it answers offers and requests, and never makes
// them. Nothing is answered by itself: the person decides, on the UtopiaExchange screen.
import { type AgentContext, JsonEncoder } from '@credo-ts/core'
import {
  DidCommAttachment,
  DidCommAttachmentData,
  type DidCommCredentialExchangeRecord,
  type DidCommCredentialFormat,
  type DidCommCredentialFormatService,
  DidCommCredentialFormatSpec,
  type DidCommProofExchangeRecord,
  type DidCommProofFormat,
  type DidCommProofFormatService,
  DidCommProofFormatSpec,
} from '@credo-ts/didcomm'

import type { Credential, Presentation, QueryItem } from './credentials'
import {
  FORMATS,
  type OfferData,
  type PresentationRequestData,
  UTOPIA_CREDENTIAL_TYPE,
  UTOPIA_METADATA_KEY,
} from './protocol'
import type { UtopiaWallet } from './UtopiaWallet'

export type WalletOf = (agentContext: AgentContext) => UtopiaWallet

const attach = (data: unknown, id: string) =>
  new DidCommAttachment({
    id,
    mimeType: 'application/json',
    data: new DidCommAttachmentData({ base64: JsonEncoder.toBase64(data as Record<string, unknown>) }),
  })
const read = <T>(attachment: DidCommAttachment): T => {
  const data = attachment.getDataAsJson<T>()
  if (data === null || typeof data !== 'object') throw new Error('The attachment is not a JSON object')
  return data
}
const requireText = (value: unknown, name: string) => {
  if (typeof value !== 'string' || !value) throw new Error(`The attachment has no ${name}`)
}
const unsupported = (what: string) => async (): Promise<never> => {
  throw new Error(`This wallet does not ${what}`)
}

/** A query must name types, say why, and point only into the credential's subject. */
export function checkQuery(query: unknown): asserts query is QueryItem[] {
  if (!Array.isArray(query) || !query.length) throw new Error('The request asks for nothing')
  for (const item of query as Partial<QueryItem>[]) {
    requireText(item?.type, 'credential type')
    requireText(item?.reason, 'reason')
    if (!Array.isArray(item.reveal)) throw new Error('reveal must be a list of JSON pointers')
    for (const pointer of item.reveal) {
      if (typeof pointer !== 'string' || !/^\/credentialSubject(\/[^/]+)+$/.test(pointer)) {
        throw new Error(`The request may only ask for claims about the holder, not ${JSON.stringify(pointer)}`)
      }
    }
  }
}

export type UtopiaSdVcFormat = DidCommCredentialFormat & {
  formatKey: 'utopiaSdVc'
  credentialRecordType: typeof UTOPIA_CREDENTIAL_TYPE
  credentialFormats: {
    createProposal: never
    acceptProposal: never
    createOffer: never
    acceptOffer: Record<string, never>
    createRequest: never
    acceptRequest: never
  }
  formatData: { proposal: never; offer: OfferData; request: Presentation; credential: Credential }
}

export class UtopiaSdVcFormatService implements DidCommCredentialFormatService<UtopiaSdVcFormat> {
  public readonly formatKey = 'utopiaSdVc' as const
  public readonly credentialRecordType = UTOPIA_CREDENTIAL_TYPE

  public constructor(private readonly walletOf: WalletOf) {}

  public createProposal = unsupported('propose credentials')
  public processProposal = unsupported('issue credentials')
  public acceptProposal = unsupported('issue credentials')
  public createOffer = unsupported('issue credentials')
  public createRequest = unsupported('request a credential without an offer')
  public processRequest = unsupported('issue credentials')
  public acceptRequest = unsupported('issue credentials')

  public async processOffer(
    _: AgentContext,
    options: { attachment: DidCommAttachment; credentialExchangeRecord: DidCommCredentialExchangeRecord }
  ) {
    const offer = read<OfferData>(options.attachment)
    requireText(offer.challenge, 'challenge')
    requireText(offer.domain, 'domain')
    if (offer.credential === null || typeof offer.credential !== 'object') {
      throw new Error('The offer has no credential')
    }
    options.credentialExchangeRecord.metadata.set(UTOPIA_METADATA_KEY, { format: FORMATS.offer })
  }

  public async acceptOffer(
    agentContext: AgentContext,
    options: { attachmentId?: string; offerAttachment: DidCommAttachment }
  ) {
    const format = new DidCommCredentialFormatSpec({ format: FORMATS.request, attachmentId: options.attachmentId })
    const request = await this.walletOf(agentContext).request(read<OfferData>(options.offerAttachment))
    return { format, attachment: attach(request, format.attachmentId) }
  }

  public async processCredential(
    agentContext: AgentContext,
    options: {
      attachment: DidCommAttachment
      credentialExchangeRecord: DidCommCredentialExchangeRecord
      offerAttachment: DidCommAttachment
    }
  ) {
    const credentialRecordId = await this.walletOf(agentContext).store(
      read<Credential>(options.attachment),
      read<OfferData>(options.offerAttachment)
    )
    options.credentialExchangeRecord.credentials.push({
      credentialRecordType: this.credentialRecordType,
      credentialRecordId,
    })
  }

  public async shouldAutoRespondToProposal() {
    return false
  }
  public async shouldAutoRespondToOffer() {
    return false
  }
  public async shouldAutoRespondToRequest() {
    return false
  }
  // processCredential has already refused anything wrong
  public async shouldAutoRespondToCredential() {
    return true
  }
  public async deleteCredentialById(agentContext: AgentContext, credentialId: string) {
    await this.walletOf(agentContext).remove(credentialId)
  }
  public supportsFormat(format: string) {
    return format === FORMATS.offer || format === FORMATS.request || format === FORMATS.credential
  }
}

export type UtopiaSdVpFormat = DidCommProofFormat & {
  formatKey: 'utopiaSdVp'
  proofFormats: {
    createProposal: never
    acceptProposal: never
    createRequest: never
    acceptRequest: Record<string, never>
    getCredentialsForRequest: { input: never; output: never }
    selectCredentialsForRequest: { input: never; output: never }
  }
  formatData: { proposal: never; request: PresentationRequestData; presentation: Presentation }
}

export class UtopiaSdVpFormatService implements DidCommProofFormatService<UtopiaSdVpFormat> {
  public readonly formatKey = 'utopiaSdVp' as const

  public constructor(private readonly walletOf: WalletOf) {}

  public createProposal = unsupported('propose presentations')
  public processProposal = unsupported('ask for presentations')
  public acceptProposal = unsupported('ask for presentations')
  public createRequest = unsupported('ask for presentations')
  public processPresentation = unsupported('ask for presentations')
  public getCredentialsForRequest = unsupported('select credentials this way')
  public selectCredentialsForRequest = unsupported('select credentials this way')

  public async processRequest(
    _: AgentContext,
    options: { attachment: DidCommAttachment; proofRecord: DidCommProofExchangeRecord }
  ) {
    const request = read<PresentationRequestData>(options.attachment)
    requireText(request.challenge, 'challenge')
    requireText(request.domain, 'domain')
    checkQuery(request.query)
    options.proofRecord.metadata.set(UTOPIA_METADATA_KEY, { format: FORMATS.presentationRequest })
  }

  public async acceptRequest(
    agentContext: AgentContext,
    options: { attachmentId?: string; requestAttachment: DidCommAttachment }
  ) {
    const format = new DidCommProofFormatSpec({ format: FORMATS.presentation, attachmentId: options.attachmentId })
    const request = read<PresentationRequestData>(options.requestAttachment)
    return { format, attachment: attach(await this.walletOf(agentContext).present(request), format.attachmentId) }
  }

  public async shouldAutoRespondToProposal() {
    return false
  }
  public async shouldAutoRespondToRequest() {
    return false
  }
  public async shouldAutoRespondToPresentation() {
    return false
  }
  public supportsFormat(format: string) {
    return format === FORMATS.presentationRequest || format === FORMATS.presentation
  }
}

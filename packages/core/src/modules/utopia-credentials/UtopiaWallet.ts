// What this wallet holds for Utopia services: one Ed25519 holder key (in Credo's key store, never exported), the
// credentials bound to it, and the issuers' JSON-LD contexts. Records are Credo generic records, so they are in the
// wallet's encrypted store.
//
// No React Native imports here: the end-to-end tests (e2e/didcomm-v2) load this under Node.
import { type AgentContext, GenericRecordsApi, Kms } from '@credo-ts/core'

import {
  atPointer,
  canonicalJson,
  type Credential,
  credentialTypeIds,
  deriveCredential,
  issuerOf,
  MANDATORY_POINTERS,
  type Presentation,
  type QueryItem,
  type Signer,
  signPresentation,
  verifyBaseCredential,
} from './credentials'
import { createDocumentLoader, didKeyDocument, type DocumentLoader, fetchJson, type HostMap } from './documents'
import type { OfferData, PresentationRequestData } from './protocol'

const HOLDER_RECORD = 'utopia-holder'
const CREDENTIAL_KIND = 'utopia-credential'

export type StoredCredential = { id: string; types: string[]; receivedAt: string; credential: Credential }

/** What answering one item of a request would disclose. */
export type Disclosure = {
  type: string
  reason: string
  /** The credential that would be used; none if the wallet has no usable one. */
  credentialId?: string
  issuer?: string
  /** The values asked for that the credential has, by JSON pointer. */
  reveals: Record<string, unknown>
  /** What was asked for and isn't there. */
  missing: string[]
}

const isCurrent = ({ credential }: StoredCredential) => {
  const from = Date.parse(String(credential.validFrom ?? ''))
  const until = Date.parse(String(credential.validUntil ?? ''))
  return !(from > Date.now()) && !(until < Date.now())
}

export class UtopiaWallet {
  private holder?: Promise<{ did: string; signer: Signer }>
  private readonly documentLoader: DocumentLoader

  public constructor(
    private readonly agentContext: AgentContext,
    hosts?: HostMap
  ) {
    this.documentLoader = createDocumentLoader({
      hosts,
      fetchContext: async (url) => {
        const id = `utopia-context:${url}`
        const known = await this.records.findById(id)
        if (known) return known.content
        const context = await fetchJson(url, hosts)
        await this.records.save({ id, content: context, tags: { kind: 'utopia-context' } })
        return context
      },
    })
  }

  private get records() {
    return this.agentContext.dependencyManager.resolve(GenericRecordsApi)
  }

  /** The DID every credential in this wallet is bound to, and its signer. Made once, at first use. */
  private getHolder() {
    this.holder ??= this.loadHolder().catch((error) => {
      this.holder = undefined
      throw error
    })
    return this.holder
  }

  private async loadHolder() {
    const kms = this.agentContext.dependencyManager.resolve(Kms.KeyManagementApi)
    let record = await this.records.findById(HOLDER_RECORD)
    if (!record) {
      const { keyId, publicJwk } = await kms.createKey({ type: { kty: 'OKP', crv: 'Ed25519' } })
      const did = `did:key:${Kms.PublicJwk.fromPublicJwk(publicJwk).fingerprint}`
      record = await this.records.save({ id: HOLDER_RECORD, content: { keyId, did }, tags: { kind: HOLDER_RECORD } })
    }
    const { keyId, did } = record.content as { keyId: string; did: string }
    // The key store refuses to sign if the key isn't the DID's
    const expectedPublicJwk = Kms.PublicJwk.fromFingerprint(did.slice('did:key:'.length)).toJson()
    const signer: Signer = {
      algorithm: 'Ed25519',
      id: (didKeyDocument(did).authentication as string[])[0],
      sign: async ({ data }) => {
        const { signature } = await kms.sign({ keyId, algorithm: 'EdDSA', data, expectedPublicJwk })
        return signature
      },
    }
    return { did, signer }
  }

  public async did() {
    return (await this.getHolder()).did
  }

  public async credentials(): Promise<StoredCredential[]> {
    const records = await this.records.findAllByQuery({ kind: CREDENTIAL_KIND })
    return records
      .map((r) => ({ id: r.id, ...(r.content as Omit<StoredCredential, 'id'>) }))
      .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
  }

  public async credential(id: string): Promise<StoredCredential | undefined> {
    const record = await this.records.findById(id)
    return record?.getTags().kind === CREDENTIAL_KIND
      ? { id, ...(record.content as Omit<StoredCredential, 'id'>) }
      : undefined
  }

  public async remove(id: string) {
    if (await this.credential(id)) await this.records.deleteById(id)
  }

  /** What answering `query` would disclose, from the newest current credential of each type. */
  public async preview(query: QueryItem[]): Promise<Disclosure[]> {
    const all = await this.credentials()
    return query.map(({ type, reason, reveal }) => {
      const found = all.find((c) => c.types.includes(type) && isCurrent(c))
      const values = reveal.map((pointer) => [pointer, atPointer(found?.credential, pointer)] as const)
      return {
        type,
        reason,
        ...(found ? { credentialId: found.id, issuer: issuerOf(found.credential) } : {}),
        reveals: Object.fromEntries(values.filter(([, value]) => value !== undefined)),
        missing: values.filter(([, value]) => value === undefined).map(([pointer]) => pointer),
      }
    })
  }

  // ---- For the format services ----

  /** Answer an offer: prove control of the DID the credential will be bound to. */
  public async request({ challenge, domain }: OfferData): Promise<Presentation> {
    const { signer } = await this.getHolder()
    return signPresentation({ signer, challenge, domain, documentLoader: this.documentLoader })
  }

  /** Keep a credential, if it is the one offered, bound to this wallet, and signed by its issuer. */
  public async store(credential: Credential, offer: OfferData): Promise<string> {
    const { id: subject, ...claims } = credential.credentialSubject
    if (subject !== (await this.did())) throw new Error('The credential is bound to another holder')
    const unsigned: Record<string, unknown> = { ...credential }
    delete unsigned.proof
    if (canonicalJson({ ...unsigned, credentialSubject: claims }) !== canonicalJson(offer.credential)) {
      throw new Error('The credential is not the one offered')
    }
    await verifyBaseCredential(credential, this.documentLoader)
    const record = await this.records.save({
      content: { credential, types: credentialTypeIds(credential), receivedAt: new Date().toISOString() },
      tags: { kind: CREDENTIAL_KIND },
    })
    return record.id
  }

  /** Answer a request with exactly what `preview` shows, and the fields every derived proof carries. */
  public async present({ query, challenge, domain }: PresentationRequestData): Promise<Presentation> {
    const { signer } = await this.getHolder()
    const derived: Credential[] = []
    for (const disclosure of await this.preview(query)) {
      const stored = disclosure.credentialId ? await this.credential(disclosure.credentialId) : undefined
      if (!stored) throw new Error(`No usable ${disclosure.type} in this wallet`)
      const pointers = Object.keys(disclosure.reveals).filter((p) => !MANDATORY_POINTERS.includes(p))
      derived.push(await deriveCredential(stored.credential, pointers, this.documentLoader))
    }
    return signPresentation({ credentials: derived, signer, challenge, domain, documentLoader: this.documentLoader })
  }
}

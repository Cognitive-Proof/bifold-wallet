// Where JSON-LD contexts and DID documents come from. The contexts the specifications define are pinned; an issuer's
// own context is fetched over https once and then kept (see UtopiaWallet).
import { named as credentialsContexts } from '@digitalbazaar/credentials-context'
import { contexts as dataIntegrityContexts } from '@digitalbazaar/data-integrity-context'
import { contexts as multikeyContexts } from '@digitalbazaar/multikey-context'

export type Json = Record<string, unknown>
export type DocumentLoader = (url: string) => Promise<{ contextUrl: null; documentUrl: string; document: unknown }>
/** Published hosts served somewhere else, for tests: `{ 'citizens.utopia-world.dev': 'http://localhost:4101' }`. */
export type HostMap = Record<string, string>

export const VC_V2 = 'https://www.w3.org/ns/credentials/v2'
const MULTIKEY = 'https://w3id.org/security/multikey/v1'
const FETCH_TIMEOUT_MS = 15_000
const MAX_DOCUMENT_CHARS = 1_000_000

const PINNED = new Map<string, unknown>([
  ...[...credentialsContexts.values()].map((c): [string, unknown] => [c.id, c.context]),
  ...dataIntegrityContexts,
  ...multikeyContexts,
])

const LOCAL_HOST = /^(localhost|127\.0\.0\.1)(:\d+)?$/

/** The URL of a did:web's document: https, except for a service on this device or simulator. */
export function didWebUrl(did: string): string {
  const [host, ...path] = did.slice('did:web:'.length).split(':').map(decodeURIComponent)
  if (!host || !/^[A-Za-z0-9.-]+(:\d+)?$/.test(host)) throw new Error(`Not a did:web: ${did}`)
  return `${LOCAL_HOST.test(host) ? 'http' : 'https'}://${host}${path.length ? `/${path.join('/')}` : '/.well-known'}/did.json`
}

export async function fetchJson(url: string, hosts: HostMap = {}, timeoutMs = FETCH_TIMEOUT_MS): Promise<Json> {
  const [, scheme, host, rest] = /^(https?):\/\/([^/?#]+)(.*)$/.exec(url) ?? []
  const elsewhere = host ? hosts[host] : undefined
  if (!elsewhere && scheme !== 'https' && !(host && LOCAL_HOST.test(host))) {
    throw new Error(`Refusing to fetch ${url} without https`)
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(elsewhere ? elsewhere + rest : url, {
      signal: controller.signal,
      headers: { accept: 'application/ld+json, application/json' },
    })
    if (!response.ok) throw new Error(`${url} answered ${response.status}`)
    const text = await response.text()
    if (text.length > MAX_DOCUMENT_CHARS) throw new Error(`${url} is too large`)
    return JSON.parse(text) as Json
  } finally {
    clearTimeout(timer)
  }
}

/** The controller document of an Ed25519 did:key. */
export function didKeyDocument(did: string): Json {
  const key = did.slice('did:key:'.length)
  if (!/^did:key:z6Mk[1-9A-HJ-NP-Za-km-z]+$/.test(did)) throw new Error(`Not an Ed25519 did:key: ${did}`)
  const id = `${did}#${key}`
  return {
    '@context': ['https://www.w3.org/ns/did/v1', MULTIKEY],
    id: did,
    verificationMethod: [{ id, type: 'Multikey', controller: did, publicKeyMultibase: key }],
    authentication: [id],
    assertionMethod: [id],
  }
}

export function createDocumentLoader(options: {
  fetchContext: (url: string) => Promise<unknown>
  hosts?: HostMap
}): DocumentLoader {
  const didDocuments = new Map<string, Json>()
  return async (url) => {
    const found = (document: unknown) => ({ contextUrl: null, documentUrl: url, document })
    if (PINNED.has(url)) return found(PINNED.get(url))
    if (url.startsWith('did:')) {
      const did = url.split('#')[0]
      let document = didDocuments.get(did)
      if (!document) {
        if (did.startsWith('did:key:')) document = didKeyDocument(did)
        else if (did.startsWith('did:web:')) document = await fetchJson(didWebUrl(did), options.hosts)
        if (!document || document.id !== did) throw new Error(`Cannot resolve ${did}`)
        didDocuments.set(did, document)
      }
      if (url === did) return found(document)
      const methods = (document.verificationMethod ?? []) as Json[]
      const method = methods.find((m) => m.id === url || `${did}${String(m.id)}` === url)
      if (!method) throw new Error(`${did} has no ${url}`)
      return found({ '@context': MULTIKEY, ...method })
    }
    if (url.startsWith('https://')) return found(await options.fetchContext(url))
    throw new Error(`Unknown JSON-LD context: ${url}`)
  }
}

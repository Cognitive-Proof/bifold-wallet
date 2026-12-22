// How a Utopia credential reads on screen. Claims are shown under the names the issuer gave them: nothing is hidden,
// and nothing is renamed to look better than it is.
import { credentialTypeIds, issuerOf } from './credentials'
import type { Json } from './documents'

const words = (name: string) => name.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** `https://citizens.utopia-world.dev/credentials/CitizenCard/v1` → `Citizen Card` */
export const typeName = (typeId: string) => words(/\/credentials\/([^/]+)\/v\d+$/.exec(typeId)?.[1] ?? typeId)

export const credentialName = (credential: Json) => {
  const [typeId] = credentialTypeIds(credential)
  if (typeId) return typeName(typeId)
  const types = ([] as unknown[]).concat(credential.type ?? []).filter((t) => t !== 'VerifiableCredential')
  return words(String(types[0] ?? 'Credential').replace(/Credential$/, ''))
}

/** The issuer's domain: what its did:web proves, unlike a name it gives itself. */
export const issuerName = (credential: Json) => {
  const did = issuerOf(credential) ?? ''
  return did.startsWith('did:web:') ? decodeURIComponent(did.slice('did:web:'.length).split(':')[0]) : did
}

/** `/credentialSubject/citizen_number` → `Citizen number` */
export const claimLabel = (pointer: string) =>
  pointer
    .split('/')
    .slice(2)
    .map((part) => sentence(words(part.replace(/~1/g, '/').replace(/~0/g, '~'))))
    .join(' · ')

export const isPicture = (value: unknown): value is string =>
  typeof value === 'string' && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value)

export type Claim = { pointer: string; value: unknown }

/** Every single value under `value`, with its pointer. */
export function claimsOf(value: unknown, pointer: string): Claim[] {
  if (value === null || typeof value !== 'object') return [{ pointer, value }]
  if (Array.isArray(value) && value.every((v) => v === null || typeof v !== 'object')) {
    return [{ pointer, value: value.join(', ') }]
  }
  return Object.entries(value as Json).flatMap(([key, v]) =>
    claimsOf(v, `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`)
  )
}

/** The claims about the holder, without the holder's own DID. */
export const subjectClaims = (credential: Json) => {
  const claims = { ...(credential.credentialSubject as Json | undefined) }
  delete claims.id
  return claimsOf(claims, '/credentialSubject')
}

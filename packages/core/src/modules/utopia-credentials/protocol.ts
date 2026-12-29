// The utopia/…@v1 attachment formats for Issue Credential 2.0 and Present Proof 2.0 (docs/phase-4-contracts.md in
// utopia-world), and how an invitation to such an exchange is recognised.
import { JsonEncoder } from '@credo-ts/core'

import type { Json } from './documents'
import type { QueryItem } from './credentials'

export const FORMATS = {
  offer: 'utopia/sd-vc-offer@v1',
  request: 'utopia/sd-vc-request@v1',
  credential: 'utopia/sd-vc@v1',
  presentationRequest: 'utopia/sd-vp-request@v1',
  presentation: 'utopia/sd-vp@v1',
} as const

/** `credentialRecordType` of a credential exchange whose credential is in the UtopiaWallet. */
export const UTOPIA_CREDENTIAL_TYPE = 'UtopiaCredential'
/** Metadata on the exchange records of these formats, so that Bifold's own screens can tell them apart. */
export const UTOPIA_METADATA_KEY = '_bifold/utopiaExchange'

export type OfferData = { credential: Json; challenge: string; domain: string }
export type PresentationRequestData = { query: QueryItem[]; challenge: string; domain: string }

type WithMetadata = { metadata: { get(key: string): unknown } }
export const isUtopiaExchange = (record: unknown) =>
  Boolean((record as Partial<WithMetadata> | undefined)?.metadata?.get?.(UTOPIA_METADATA_KEY))

const GOAL_CODES = ['issue-vc', 'request-proof']

type Invitation = { type?: string; body?: { goal_code?: string; goal?: string } }
function invitationOf(url: string): Invitation | undefined {
  const encoded = /[?&]_oob=([^&#]+)/.exec(url.trim())?.[1]
  if (!encoded) return undefined
  try {
    return JsonEncoder.fromBase64Url(decodeURIComponent(encoded)) as Invitation
  } catch {
    return undefined
  }
}

/**
 * Whether `url` is a DIDComm v2 invitation to receive or show a credential. The goal codes are the general ones, so
 * another issuer's credential may follow: UtopiaExchange.start then says so, and Bifold's own screens take over.
 */
export const isCredentialExchangeInvitationUrl = (url: string) => {
  const invitation = invitationOf(url)
  return (
    invitation?.type === 'https://didcomm.org/out-of-band/2.0/invitation' &&
    GOAL_CODES.includes(invitation.body?.goal_code ?? '')
  )
}
export const invitationGoal = (url: string) => invitationOf(url)?.body?.goal

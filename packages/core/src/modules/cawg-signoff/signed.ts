// Sign-offs this wallet signed and confirmed (`direct` and `delegated` modes), kept as generic records so the person
// can see what their signature went into after the exchange ends (identity assertion profile, "Wallet confirmation").
//
// No React Native imports here (see protocol.ts).
import { type AgentContext, GenericRecordsApi } from '@credo-ts/core'

import type { Json } from './protocol'

export const SIGNOFF_SIGNED_RECORD_TYPE = 'cawg-signoff-signed'

export interface SignedAsset {
  /** The `request` id. */
  requestId: string
  mode: 'direct' | 'delegated'
  requesterDid: string
  purpose: string
  /** The asset as announced: title, format, the original upload's hash. */
  title?: string
  format?: string
  /** From `ack`: the new manifest and the signed asset's hash (base64url SHA-256). */
  manifestLabel?: string
  assetSha256?: string
  /** The identity assertion's label in that manifest, and what it covers. */
  identityLabel: string
  roles: string[]
  referenced: string[]
  /** The certificate that signed. */
  email: string
  didKey: string
  /** `delegated` mode: whose grant. */
  principal?: string
  grantId?: string
  signedAt: string
}

const records = (agentContext: AgentContext) => agentContext.dependencyManager.resolve(GenericRecordsApi)

export async function saveSignedAsset(agentContext: AgentContext, signed: SignedAsset) {
  await records(agentContext).save({
    content: { ...signed } as unknown as Json & Record<string, never>,
    tags: { type: SIGNOFF_SIGNED_RECORD_TYPE, requestId: signed.requestId },
  })
}

/** Newest first. */
export async function findSignedAssets(agentContext: AgentContext): Promise<SignedAsset[]> {
  const found = await records(agentContext).findAllByQuery({ type: SIGNOFF_SIGNED_RECORD_TYPE })
  return found.map((r) => r.content as unknown as SignedAsset).sort((a, b) => b.signedAt.localeCompare(a.signedAt))
}

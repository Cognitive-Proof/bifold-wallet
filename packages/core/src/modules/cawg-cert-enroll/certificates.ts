// The issued certificate: the checks a wallet makes before acking it, and where it is kept.
//
// No React Native imports here (see protocol.ts).
import {
  type AgentContext,
  GenericRecordsApi,
  Hasher,
  type Kms,
  TypedArrayEncoder,
  X509Api,
  X509Certificate,
  X509KeyUsage,
  type X509RevocationCheckResult,
  X509ValidationError,
} from '@credo-ts/core'

import { EKU_DOCUMENT_SIGNING } from './protocol'

/** A CAWG certificate the wallet holds, kept as a generic record. */
export interface CawgCertificate {
  serial: string
  /** The leaf first, then the root, as PEM. */
  chainPem: string
  /** The certified key, in the wallet's key store. */
  keyId: string
  didKey: string
  email: string
  notAfter: string
  assurance?: string
  /** The proofing method the CA used. */
  method: string
  /** base64url(SHA-256(DER)) of the root. */
  rootFingerprint: string
  /** When the wallet accepted it (ISO 8601). */
  issuedAt: string
}

export const CAWG_CERTIFICATE_RECORD_TYPE = 'cawg-certificate'

/** The certificates in a PEM chain, as DER. */
export function pemCertificates(pem: string): Uint8Array[] {
  return [...pem.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/g)].map((m) =>
    TypedArrayEncoder.fromBase64(m[1].replace(/\s+/g, ''))
  )
}

/** base64url(SHA-256(DER)): how a root is pinned. */
export const certificateFingerprint = (der: Uint8Array) => TypedArrayEncoder.toBase64Url(Hasher.hash(der, 'sha-256'))

export interface ChainExpectations {
  /** The key the certificate must certify. */
  publicJwk: Kms.PublicJwk
  /** The email the certificate must name. */
  email: string
  /** Root fingerprints the wallet trusts. */
  acceptedRoots: string[]
}

export class CertificateChainError extends Error {}

/**
 * The checks before `ack`: the chain builds to a trusted root and is in date; the leaf certifies the wallet's key,
 * has digitalSignature and the documentSigning EKU, is not a CA, and names the email. Returns the root's
 * fingerprint; throws a CertificateChainError with the reason otherwise.
 */
export async function checkIssuedChain(
  agentContext: AgentContext,
  chainPem: string,
  expect: ChainExpectations
): Promise<string> {
  const ders = pemCertificates(chainPem)
  if (ders.length < 2)
    throw new CertificateChainError(`The chain has ${ders.length} certificate(s), not a leaf and a root`)
  const root = ders[ders.length - 1]
  const rootFingerprint = certificateFingerprint(root)
  if (!expect.acceptedRoots.includes(rootFingerprint)) {
    throw new CertificateChainError(
      `The certificate authority's root (${rootFingerprint}) is not one this wallet trusts`
    )
  }
  try {
    await agentContext.dependencyManager
      .resolve(X509Api)
      .validateCertificateChain({ certificateChain: ders, trustedCertificates: [root] })
  } catch (error) {
    // Revocation is Credo's last check, so when only it failed the chain is otherwise valid. The CA issued this
    // certificate a moment ago, so its CRL can say little; and refusing the certificate makes the CA revoke it.
    // A CRL that lists it as revoked is still refused; one that can't be used (unreachable, or a thisUpdate a few
    // seconds ahead of this device's clock) is not. Verifiers check revocation when the certificate is used.
    const revocation =
      error instanceof X509ValidationError
        ? (error.validationResult.validations.revocationStatus as X509RevocationCheckResult | undefined)
        : undefined
    if (!revocation || revocation.isValid || revocation.isRevoked) {
      throw new CertificateChainError(`The certificate chain is not valid: ${(error as Error).message}`)
    }
  }

  const leaf = X509Certificate.fromRawCertificate(ders[0])
  if (!leaf.publicJwk.equals(expect.publicJwk))
    throw new CertificateChainError("The certificate is not for this wallet's key")
  if (!leaf.keyUsage?.includes(X509KeyUsage.DigitalSignature)) {
    throw new CertificateChainError('The certificate does not allow digital signatures')
  }
  if (!leaf.extendedKeyUsage.map(String).includes(EKU_DOCUMENT_SIGNING)) {
    throw new CertificateChainError('The certificate is not for document signing')
  }
  if (leaf.isCertificateAuthority) throw new CertificateChainError('The certificate is a CA certificate')
  const emails = leaf.subjectAlternativeNames.filter((n) => n.type === 'email').map((n) => n.value)
  if (emails.length !== 1 || emails[0].toLowerCase() !== expect.email.toLowerCase()) {
    throw new CertificateChainError(`The certificate names ${emails.join(', ') || 'no email'}, not ${expect.email}`)
  }
  return rootFingerprint
}

export async function saveCawgCertificate(agentContext: AgentContext, certificate: CawgCertificate) {
  await agentContext.dependencyManager.resolve(GenericRecordsApi).save({
    content: { ...certificate },
    tags: { type: CAWG_CERTIFICATE_RECORD_TYPE, serial: certificate.serial, email: certificate.email },
  })
}

export async function findCawgCertificates(agentContext: AgentContext): Promise<CawgCertificate[]> {
  const records = await agentContext.dependencyManager
    .resolve(GenericRecordsApi)
    .findAllByQuery({ type: CAWG_CERTIFICATE_RECORD_TYPE })
  return records.map((r) => r.content as unknown as CawgCertificate)
}

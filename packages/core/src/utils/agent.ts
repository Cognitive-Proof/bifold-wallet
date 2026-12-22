import { AnonCredsModule } from '@credo-ts/anoncreds'
import {
  AnonCredsDidCommCredentialFormatService,
  AnonCredsDidCommProofFormatService,
  AnonCredsLinkSecretBindingProvider,
} from '@credo-ts/anoncreds/didcomm'

import { AskarKeyManagementService, AskarModule } from '@credo-ts/askar'
import {
  Agent,
  DcqlModule,
  DidsModule,
  JwkDidResolver,
  KeyDidResolver,
  Kms,
  PeerDidResolver,
  WebDidResolver,
  X509Module,
} from '@credo-ts/core'

import {
  DidCommAutoAcceptCredential,
  DidCommAutoAcceptProof,
  DidCommCredentialV2Protocol,
  DidCommDataIntegrityCredentialFormatService,
  DidCommProofV2Protocol,
  DidCommDifPresentationExchangeProofFormatService,
  DidCommModule,
  DidCommMediatorPickupStrategy,
  type DidCommVersion,
} from '@credo-ts/didcomm'

import { IndyVdrModule, IndyVdrPoolConfig } from '@credo-ts/indy-vdr'
import { IndyVdrAnonCredsRegistry } from '@credo-ts/indy-vdr/anoncreds'
import { WebVhDidResolver } from '@credo-ts/webvh'
import { WebVhAnonCredsRegistry } from '@credo-ts/webvh/anoncreds'
import { useAgent } from '@bifold/react-hooks'
import { OpenId4VcModule } from '@credo-ts/openid4vc'
import { SecureEnvironmentKeyManagementService } from '@credo-ts/react-native'
import { anoncreds } from '@hyperledger/anoncreds-react-native'
import { askar } from '@openwallet-foundation/askar-react-native'
import { indyVdr } from '@hyperledger/indy-vdr-react-native'
import Config from 'react-native-config'
import { CertEnrollModule } from '../modules/cawg-cert-enroll/CertEnrollModule'
import { CawgSignoffModule } from '../modules/cawg-signoff/CawgSignoffModule'
import { UtopiaCredentialsModule } from '../modules/utopia-credentials/UtopiaCredentialsModule'
import { WalletSecret } from '../types/security'

interface GetAgentModulesOptions {
  walletSecret: WalletSecret
  indyNetworks: IndyVdrPoolConfig[]
  mediatorInvitationUrl?: string
  enableDidCommV2?: boolean
  utopiaHosts?: Record<string, string>
  txnCache?: { capacity: number; expiryOffsetMs: number; path?: string }
}

export type BifoldAgentModules = ReturnType<typeof getAgentModules>

export type BifoldAgent = Agent<BifoldAgentModules>

const mdocTrustedCertificate = Config.MDOC_TRUSTED_CERTIFICATE_BASE64

/**
 * Constructs the modules to be used in the agent setup
 * @param indyNetworks
 * @param mediatorInvitationUrl determine which mediator to use
 * @param enableDidCommV2 speak DIDComm v2 next to DIDComm v1
 * @param utopiaHosts published Utopia hosts served elsewhere, for tests
 * @param txnCache optional local cache config for indyvdr
 * @returns modules to be used in agent setup
 */
export function getAgentModules({
  walletSecret,
  indyNetworks,
  mediatorInvitationUrl,
  enableDidCommV2 = false,
  utopiaHosts,
  txnCache,
}: GetAgentModulesOptions) {
  const didcommVersions: DidCommVersion[] = enableDidCommV2 ? ['v1', 'v2'] : ['v1']

  // Selective-disclosure credentials from Utopia services come over DIDComm v2 only
  const utopia = enableDidCommV2 ? new UtopiaCredentialsModule({ hosts: utopiaHosts }) : undefined

  if (txnCache) {
    // TODO: Not a function?
    // indyVdr.setLedgerTxnCache({
    //   capacity: txnCache.capacity,
    //   expiry_offset_ms: txnCache.expiryOffsetMs,
    //   path: txnCache.path,
    // })
  }

  return {
    askar: new AskarModule({
      enableKms: false,
      askar,
      store: { id: walletSecret.id, key: walletSecret.key },
    }),
    kms: new Kms.KeyManagementModule({
      backends: [new AskarKeyManagementService(), new SecureEnvironmentKeyManagementService()],
      defaultBackend: 'askar',
    }),
    anoncreds: new AnonCredsModule({
      anoncreds,
      registries: [new IndyVdrAnonCredsRegistry(), new WebVhAnonCredsRegistry()],
    }),
    indyVdr: new IndyVdrModule({
      indyVdr,
      networks: indyNetworks as [IndyVdrPoolConfig],
    }),
    didcomm: new DidCommModule({
      didcommVersions,
      connections: {
        autoAcceptConnections: true,
      },
      credentials: {
        autoAcceptCredentials: DidCommAutoAcceptCredential.ContentApproved,
        credentialProtocols: [
          new DidCommCredentialV2Protocol({
            credentialFormats: [
              new AnonCredsDidCommCredentialFormatService(),
              new DidCommDataIntegrityCredentialFormatService({
                linkSecretBinding: new AnonCredsLinkSecretBindingProvider(),
              }),
              ...(utopia ? [utopia.credentialFormat] : []),
            ],
          }),
        ],
      },
      proofs: {
        autoAcceptProofs: DidCommAutoAcceptProof.ContentApproved,
        proofProtocols: [
          new DidCommProofV2Protocol({
            proofFormats: [
              new AnonCredsDidCommProofFormatService(),
              new DidCommDifPresentationExchangeProofFormatService(),
              ...(utopia ? [utopia.proofFormat] : []),
            ],
          }),
        ],
      },
      mediationRecipient: {
        mediatorInvitationUrl: mediatorInvitationUrl,
        // Credo uses Message Pickup 4.0 in live mode instead for a Coordinate Mediation 2.0 mediator
        mediatorPickupStrategy: DidCommMediatorPickupStrategy.Implicit,
        mediationProtocolVersions: didcommVersions,
      },
    }),
    // CAWG Certificate Enrollment 1.0 runs over DIDComm v2
    ...(enableDidCommV2 ? { cawgCertEnroll: new CertEnrollModule(), cawgSignoff: new CawgSignoffModule() } : {}),
    ...(utopia ? { utopiaCredentials: utopia } : {}),
    dcql: new DcqlModule(),
    openid4vc: new OpenId4VcModule(),
    ...(mdocTrustedCertificate
      ? {
          x509: new X509Module({
            trustedCertificates: [mdocTrustedCertificate],
          }),
        }
      : {}),
    dids: new DidsModule({
      resolvers: [
        new WebVhDidResolver(),
        new WebDidResolver(),
        new JwkDidResolver(),
        new KeyDidResolver(),
        new PeerDidResolver(),
      ],
    }),
  }
}

interface MyAgentContextInterface {
  loading: boolean
  agent: BifoldAgent
}

export const useAppAgent = useAgent as () => MyAgentContextInterface

export const createLinkSecretIfRequired = async (agent: BifoldAgent) => {
  // If we don't have any link secrets yet, we will create a
  // default link secret that will be used for all anoncreds
  // credential requests.
  const linkSecretIds = await agent.modules.anoncreds.getLinkSecretIds()
  if (linkSecretIds.length === 0) {
    await agent.modules.anoncreds.createLinkSecret({
      setAsDefault: true,
    })
  }
}

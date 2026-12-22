import { useAgent } from '@bifold/react-hooks'
import type { DidCommCredentialExchangeRecord } from '@credo-ts/didcomm'
import { useEffect, useState } from 'react'

import { walletOf } from '../UtopiaExchange'
import type { StoredCredential } from '../UtopiaWallet'

/** The stored credential of a finished Utopia exchange; null when it is no longer in the wallet. */
export function useUtopiaCredential(exchange?: DidCommCredentialExchangeRecord) {
  const { agent } = useAgent()
  const id = exchange?.credentials[0]?.credentialRecordId
  const [stored, setStored] = useState<StoredCredential | null | undefined>(undefined)

  useEffect(() => {
    let current = true
    if (!agent || !id) return
    Promise.resolve()
      .then(() => walletOf(agent).credential(id))
      // Without DIDComm v2 the module isn't there, and the card can't be read
      .catch(() => undefined)
      .then((found) => current && setStored(found ?? null))
    return () => {
      current = false
    }
  }, [agent, id])
  return stored
}

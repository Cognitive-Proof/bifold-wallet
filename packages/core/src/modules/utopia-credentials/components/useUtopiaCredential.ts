import { useAgent } from '@bifold/react-hooks'
import type { DidCommCredentialExchangeRecord } from '@credo-ts/didcomm'
import { NavigationContext } from '@react-navigation/native'
import { useContext, useEffect, useState } from 'react'
import { AppState } from 'react-native'

import { walletOf } from '../UtopiaExchange'
import type { StoredCredential } from '../UtopiaWallet'

type Found = {
  /** null when it is no longer in the wallet */
  stored?: StoredCredential | null
  /** Its issuer could not be asked whether it has revoked it */
  unchecked?: boolean
}

/**
 * The stored credential of a finished Utopia exchange. It is shown at once; whether its issuer has revoked it is asked
 * behind that, again each time the screen or the app comes to the front.
 */
export function useUtopiaCredential(exchange?: DidCommCredentialExchangeRecord): Found {
  const { agent } = useAgent()
  const navigation = useContext(NavigationContext)
  const id = exchange?.credentials[0]?.credentialRecordId
  const [found, setFound] = useState<Found>({})

  useEffect(() => {
    let current = true
    const show = (next: Found) => current && setFound(next)
    if (!agent || !id) return

    const load = async () => {
      let stored: StoredCredential | undefined
      try {
        stored = await walletOf(agent).credential(id)
      } catch {
        // Without DIDComm v2 the module isn't there, and the card can't be read
      }
      if (!stored) return void show({ stored: null })
      show({ stored })
      try {
        show({ stored: (await walletOf(agent).checkRevocation(id)) ?? null })
      } catch {
        show({ stored, unchecked: true })
      }
    }
    load()
    const unfocus = navigation?.addListener('focus', load)
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') load()
    })
    return () => {
      current = false
      unfocus?.()
      appState.remove()
    }
  }, [agent, id, navigation])
  return found
}

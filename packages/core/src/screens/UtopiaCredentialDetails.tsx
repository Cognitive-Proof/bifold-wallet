// A Utopia credential in full: everything the issuer signed about the person, who issued it and until when.
import { useAgent } from '@bifold/react-hooks'
import type { DidCommCredentialExchangeRecord } from '@credo-ts/didcomm'
import { useNavigation } from '@react-navigation/native'
import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import Button, { ButtonType } from '../components/buttons/Button'
import InfoBox, { InfoBoxType } from '../components/misc/InfoBox'
import CommonRemoveModal from '../components/modals/CommonRemoveModal'
import { ThemedText } from '../components/texts/ThemedText'
import { TOKENS, useServices } from '../container-api'
import { useTheme } from '../contexts/theme'
import { issuerName, subjectClaims } from '../modules/utopia-credentials'
import UtopiaCard, { ClaimList } from '../modules/utopia-credentials/components/UtopiaCard'
import { useUtopiaCredential } from '../modules/utopia-credentials/components/useUtopiaCredential'
import type { BifoldAgent } from '../utils/agent'
import { ModalUsage } from '../types/remove'
import { testIdWithKey } from '../utils/testable'

const date = (value: unknown) => (value ? new Date(String(value)).toLocaleDateString() : '')

const UtopiaCredentialDetails: React.FC<{ exchange: DidCommCredentialExchangeRecord }> = ({ exchange }) => {
  const { t } = useTranslation()
  const { agent } = useAgent()
  const navigation = useNavigation()
  const { ColorPalette } = useTheme()
  const [logger] = useServices([TOKENS.UTIL_LOGGER])
  const [removing, setRemoving] = useState(false)
  const { stored, unchecked } = useUtopiaCredential(exchange)

  const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: ColorPalette.brand.primaryBackground },
    content: { padding: 20, gap: 20 },
    centered: { paddingVertical: 48 },
  })

  const remove = async () => {
    try {
      await (agent as unknown as BifoldAgent).modules.didcomm.credentials.deleteById(exchange.id, {
        deleteAssociatedCredentials: true,
        deleteAssociatedDidCommMessages: true,
      })
      navigation.goBack()
    } catch (error) {
      logger.error('Could not remove the Utopia credential', error as Error)
    } finally {
      setRemoving(false)
    }
  }

  const body = () => {
    if (stored === undefined) {
      return <ActivityIndicator style={styles.centered} size="large" color={ColorPalette.brand.primary} />
    }
    if (stored === null) {
      return (
        <InfoBox
          notificationType={InfoBoxType.Error}
          title={t('UtopiaCredentials.Unreadable')}
          description={t('UtopiaCredentials.NeedsDidCommV2')}
        />
      )
    }
    const { credential } = stored
    return (
      <>
        <UtopiaCard credential={credential} revoked={Boolean(stored.revokedAt)} />
        {stored.revokedAt ? (
          <InfoBox
            notificationType={InfoBoxType.Error}
            title={t('CredentialDetails.CredentialRevokedMessageTitle')}
            description={t('CredentialDetails.CredentialRevokedMessageBody')}
          />
        ) : null}
        <ClaimList claims={subjectClaims(credential)} />
        <View>
          <ThemedText variant="caption">
            {t('UtopiaCredentials.IssuedBy', { issuer: issuerName(credential), interpolation: { escapeValue: false } })}
          </ThemedText>
          <ThemedText variant="caption">
            {t('UtopiaCredentials.Valid', {
              from: date(credential.validFrom),
              until: date(credential.validUntil),
              interpolation: { escapeValue: false },
            })}
          </ThemedText>
          {unchecked ? (
            <ThemedText variant="caption" testID={testIdWithKey('UtopiaRevocationUnknown')}>
              {t('UtopiaCredentials.RevocationUnknown', {
                issuer: issuerName(credential),
                interpolation: { escapeValue: false },
              })}
            </ThemedText>
          ) : null}
        </View>
      </>
    )
  }

  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <ScrollView contentContainerStyle={styles.content}>
        {body()}
        <Button
          title={t('CredentialDetails.RemoveFromWallet')}
          accessibilityLabel={t('CredentialDetails.RemoveFromWallet')}
          testID={testIdWithKey('RemoveFromWallet')}
          buttonType={ButtonType.Critical}
          onPress={() => setRemoving(true)}
        />
      </ScrollView>
      <CommonRemoveModal
        usage={ModalUsage.CredentialRemove}
        visible={removing}
        onSubmit={remove}
        onCancel={() => setRemoving(false)}
      />
    </SafeAreaView>
  )
}

export default UtopiaCredentialDetails

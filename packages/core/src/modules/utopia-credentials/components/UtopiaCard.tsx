import React from 'react'
import { useTranslation } from 'react-i18next'
import { Image, StyleSheet, View } from 'react-native'

import { ThemedText } from '../../../components/texts/ThemedText'
import { useTheme } from '../../../contexts/theme'
import { testIdWithKey } from '../../../utils/testable'
import { type Claim, claimLabel, credentialName, isPicture, issuerName, subjectClaims } from '../display'
import type { Json } from '../documents'

/** Claims in full: a label, and the value or the picture itself. */
export const ClaimList: React.FC<{ claims: Claim[] }> = ({ claims }) => {
  const styles = StyleSheet.create({
    list: { gap: 12 },
    picture: { width: 96, height: 120, borderRadius: 6, marginTop: 4 },
  })
  return (
    <View style={styles.list}>
      {claims.map(({ pointer, value }) => (
        <View key={pointer} testID={testIdWithKey(`Claim-${pointer.split('/').pop()}`)}>
          <ThemedText variant="caption">{claimLabel(pointer)}</ThemedText>
          {isPicture(value) ? (
            <Image
              source={{ uri: value }}
              style={styles.picture}
              resizeMode="cover"
              accessibilityLabel={claimLabel(pointer)}
            />
          ) : (
            <ThemedText variant="bold">{String(value)}</ThemedText>
          )}
        </View>
      ))}
    </View>
  )
}

/** A credential at a glance: what it is, who issued it, whose it is, and whether it was revoked. */
const UtopiaCard: React.FC<{ credential: Json; revoked?: boolean }> = ({ credential, revoked }) => {
  const { t } = useTranslation()
  const { ColorPalette } = useTheme()
  const claims = subjectClaims(credential)
  const picture = claims.find((c) => isPicture(c.value))?.value as string | undefined
  const subject = (credential.credentialSubject ?? {}) as Json
  const person = [subject.given_name, subject.family_name].filter((n) => typeof n === 'string').join(' ')

  const styles = StyleSheet.create({
    card: {
      flexDirection: 'row',
      gap: 16,
      minHeight: 130,
      padding: 16,
      borderRadius: 12,
      backgroundColor: revoked ? ColorPalette.grayscale.mediumGrey : ColorPalette.brand.primary,
    },
    text: { flex: 1, justifyContent: 'space-between', gap: 8 },
    revoked: {
      alignSelf: 'flex-start',
      marginTop: 8,
      paddingHorizontal: 10,
      paddingVertical: 2,
      borderRadius: 6,
      backgroundColor: ColorPalette.semantic.error,
    },
    onCard: { color: ColorPalette.grayscale.white },
    picture: { width: 78, height: 98, borderRadius: 6 },
  })
  return (
    <View style={styles.card} testID={testIdWithKey('UtopiaCard')}>
      <View style={styles.text}>
        <View>
          <ThemedText variant="headingFour" style={styles.onCard}>
            {credentialName(credential)}
          </ThemedText>
          <ThemedText variant="caption" style={styles.onCard}>
            {issuerName(credential)}
          </ThemedText>
          {revoked ? (
            <View style={styles.revoked} testID={testIdWithKey('UtopiaCardRevoked')}>
              <ThemedText variant="bold" style={styles.onCard}>
                {t('CredentialDetails.Revoked')}
              </ThemedText>
            </View>
          ) : null}
        </View>
        {person ? (
          <ThemedText variant="bold" style={styles.onCard}>
            {person}
          </ThemedText>
        ) : null}
      </View>
      {picture ? <Image source={{ uri: picture }} style={styles.picture} resizeMode="cover" /> : null}
    </View>
  )
}

export default UtopiaCard

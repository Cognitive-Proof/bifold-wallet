// What this wallet signed under CAWG Sign-off (each identity assertion it confirmed), and the delegations it granted:
// who may sign for the person, for what and until when, what was signed under each grant (did-com-o-tron's notices),
// and a way to revoke a grant.
import { useAgent } from '@bifold/react-hooks'
import React, { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import Button, { ButtonType } from '../components/buttons/Button'
import InfoBox, { InfoBoxType } from '../components/misc/InfoBox'
import { ThemedText } from '../components/texts/ThemedText'
import { TOKENS, useServices } from '../container-api'
import { useTheme } from '../contexts/theme'
import {
  CawgSignoffModule,
  findGrants,
  findSignedAssets,
  revokeGrant,
  SIGNOFF_GRANT_CHANGED_EVENT,
  type SignoffGrant,
  type SignoffGrantChangedEvent,
  type SignedAsset,
} from '@cognitive-proof/credo-cawg'
import { testIdWithKey } from '../utils/testable'
import { shortDid } from './CawgSignoff'

const formatDate = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '')

const CawgSignoffGrants: React.FC = () => {
  const { t } = useTranslation()
  const { agent } = useAgent()
  const { ColorPalette } = useTheme()
  const [logger] = useServices([TOKENS.UTIL_LOGGER])
  const [grants, setGrants] = useState<SignoffGrant[] | undefined>(undefined)
  const [signed, setSigned] = useState<SignedAsset[]>([])
  const [revoking, setRevoking] = useState<string | undefined>(undefined)
  const [error, setError] = useState<string | undefined>(undefined)

  const available = Object.values(agent?.dependencyManager.registeredModules ?? {}).some(
    (module) => module instanceof CawgSignoffModule
  )

  const load = useCallback(async () => {
    if (!agent || !available) return
    setGrants(await findGrants(agent.context))
    setSigned(await findSignedAssets(agent.context))
  }, [agent, available])

  useEffect(() => {
    if (!agent || !available) return
    load().catch((e) => logger.error('CAWG Sign-off: could not read the grants', e as Error))
    // Opening this screen also collects notices did-com-o-tron queued while the app was closed
    agent.dependencyManager
      .resolve(CawgSignoffModule)
      .reconnectGrants(agent.context)
      .catch(() => undefined)
    const listener = () => {
      load().catch(() => undefined)
    }
    agent.events.on<SignoffGrantChangedEvent>(SIGNOFF_GRANT_CHANGED_EVENT, listener)
    return () => agent.events.off<SignoffGrantChangedEvent>(SIGNOFF_GRANT_CHANGED_EVENT, listener)
  }, [agent, available, load, logger])

  const revoke = async (grant: SignoffGrant) => {
    if (!agent) return
    setRevoking(grant.grantId)
    setError(undefined)
    try {
      await revokeGrant(agent.context, grant.grantId, 'revoked from the wallet')
      await load()
    } catch (e) {
      logger.error('CAWG Sign-off: revoking failed', e as Error)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setRevoking(undefined)
    }
  }

  const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: ColorPalette.brand.primaryBackground },
    content: { padding: 20, gap: 16 },
    card: { borderWidth: 1, borderColor: ColorPalette.grayscale.mediumGrey, borderRadius: 8, padding: 12, gap: 6 },
    notice: { paddingLeft: 8, borderLeftWidth: 2, borderLeftColor: ColorPalette.brand.primary },
    centered: { alignItems: 'center', paddingVertical: 24 },
  })

  const status = (grant: SignoffGrant) => {
    if (grant.status === 'revoked') {
      return grant.revokedBy === 'requester'
        ? t('CawgSignoff.RevokedByRequester', {
            date: formatDate(grant.revokedAt),
            interpolation: { escapeValue: false },
          })
        : t('CawgSignoff.RevokedByYou', { date: formatDate(grant.revokedAt), interpolation: { escapeValue: false } })
    }
    if (grant.status === 'pending') return t('CawgSignoff.Pending')
    if (grant.status === 'failed') return t('CawgSignoff.Failed')
    return Date.parse(grant.validUntil) < Date.now() ? t('CawgSignoff.Expired') : t('CawgSignoff.Active')
  }

  const signedCard = (s: SignedAsset) => (
    <View key={s.requestId} style={styles.card} testID={testIdWithKey(`CawgSigned-${s.requestId}`)}>
      <ThemedText variant="bold">{s.purpose}</ThemedText>
      <ThemedText variant="caption">
        {t('CawgSignoff.Requester')}: {shortDid(s.requesterDid)}
      </ThemedText>
      {s.principal ? (
        <ThemedText variant="caption">
          {t('CawgSignoff.Principal')}: {s.principal}
        </ThemedText>
      ) : null}
      <ThemedText variant="caption">
        {t('CawgSignoff.SigningAs')}: {s.email}
      </ThemedText>
      <ThemedText variant="caption">
        {t('CawgSignoff.SignedCovers', {
          label: s.identityLabel,
          covers: s.referenced.join(', '),
          interpolation: { escapeValue: false },
        })}
      </ThemedText>
      {s.roles.length ? (
        <ThemedText variant="caption">
          {t('CawgSignoff.Roles')}: {s.roles.join(', ')}
        </ThemedText>
      ) : null}
      <ThemedText variant="caption">{formatDate(s.signedAt)}</ThemedText>
      {s.manifestLabel ? <ThemedText variant="caption">{s.manifestLabel}</ThemedText> : null}
      <ThemedText variant="labelSubtitle" testID={testIdWithKey('CawgSignedStatus')}>
        {t('CawgSignoff.Confirmed')}
      </ThemedText>
    </View>
  )

  const card = (grant: SignoffGrant) => (
    <View key={grant.grantId} style={styles.card} testID={testIdWithKey(`CawgGrant-${grant.grantId}`)}>
      <ThemedText variant="bold">{grant.scope.production}</ThemedText>
      <ThemedText variant="caption">
        {t('CawgSignoff.Uses')}: {grant.scope.uses.join(', ')} ({grant.scope.domain})
      </ThemedText>
      <ThemedText variant="caption">
        {t('CawgSignoff.Agent')}: {shortDid(grant.agent)}
      </ThemedText>
      <ThemedText variant="caption">
        {formatDate(grant.validFrom)} – {formatDate(grant.validUntil)}
      </ThemedText>
      <ThemedText variant="labelSubtitle" testID={testIdWithKey('CawgGrantStatus')}>
        {status(grant)}
      </ThemedText>
      {grant.revokedReason ? <ThemedText variant="caption">{grant.revokedReason}</ThemedText> : null}
      <ThemedText variant="labelTitle">
        {t('CawgSignoff.Notices', { count: grant.notices.length, interpolation: { escapeValue: false } })}
      </ThemedText>
      {grant.notices.map((n) => (
        <View key={n.manifestLabel} style={styles.notice}>
          <ThemedText variant="caption">{formatDate(n.signedAt)}</ThemedText>
          <ThemedText variant="caption">{n.manifestLabel}</ThemedText>
        </View>
      ))}
      {grant.status === 'active' ? (
        <Button
          title={t('CawgSignoff.Revoke')}
          accessibilityLabel={t('CawgSignoff.Revoke')}
          testID={testIdWithKey('CawgGrantRevoke')}
          buttonType={ButtonType.Secondary}
          onPress={() => revoke(grant)}
          disabled={revoking !== undefined}
        >
          {revoking === grant.grantId ? <ActivityIndicator color={ColorPalette.brand.primary} /> : null}
        </Button>
      ) : null}
    </View>
  )

  const body = () => {
    if (!available) {
      return (
        <InfoBox
          notificationType={InfoBoxType.Info}
          title={t('CawgSignoff.GrantsTitle')}
          description={t('CawgSignoff.NeedsDidCommV2')}
        />
      )
    }
    if (!grants) {
      return (
        <View style={styles.centered}>
          <ActivityIndicator color={ColorPalette.brand.primary} />
        </View>
      )
    }
    return (
      <>
        <ThemedText variant="headingFour">{t('CawgSignoff.SignedSection')}</ThemedText>
        {signed.length ? signed.map(signedCard) : <ThemedText>{t('CawgSignoff.NoSigned')}</ThemedText>}
        <ThemedText variant="headingFour">{t('CawgSignoff.GrantsSection')}</ThemedText>
        {grants.length ? grants.map(card) : <ThemedText>{t('CawgSignoff.NoGrants')}</ThemedText>}
      </>
    )
  }

  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <ScrollView contentContainerStyle={styles.content}>
        <ThemedText>{t('CawgSignoff.GrantsIntro')}</ThemedText>
        {error ? (
          <InfoBox notificationType={InfoBoxType.Error} title={t('CawgSignoff.RevokeFailed')} description={error} />
        ) : null}
        {body()}
      </ScrollView>
    </SafeAreaView>
  )
}

export default CawgSignoffGrants

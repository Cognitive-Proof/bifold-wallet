// A Utopia service offers a credential, or asks to see some. This screen shows all of it before the person answers:
// every claim offered, or every value that would be disclosed, to which domain, and why. The exchange is
// UtopiaExchange (modules/utopia-credentials). Leaving without answering declines.
import { useAgent } from '@bifold/react-hooks'
import { StackScreenProps } from '@react-navigation/stack'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, ScrollView, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import Button, { ButtonType } from '../components/buttons/Button'
import InfoBox, { InfoBoxType } from '../components/misc/InfoBox'
import { ThemedText } from '../components/texts/ThemedText'
import { TOKENS, useServices } from '../container-api'
import { useTheme } from '../contexts/theme'
import {
  claimLabel,
  claimsOf,
  type Disclosure,
  type ExchangeOutcome,
  issuerName,
  type OfferView,
  OtherExchange,
  type RequestView,
  subjectClaims,
  typeName,
  UtopiaCredentialsModule,
  UtopiaExchange as Exchange,
  UtopiaExchangeRefused,
} from '../modules/utopia-credentials'
import UtopiaCard, { ClaimList } from '../modules/utopia-credentials/components/UtopiaCard'
import { DeliveryStackParams, Screens } from '../types/navigators'
import type { BifoldAgent } from '../utils/agent'
import { testIdWithKey } from '../utils/testable'

type UtopiaExchangeProps = StackScreenProps<DeliveryStackParams, Screens.UtopiaExchange>

type State =
  | { view: 'working'; message: string }
  | { view: 'review'; exchange: Exchange }
  | { view: 'done'; outcome: ExchangeOutcome; domain: string }
  | { view: 'declined' }
  | { view: 'error'; title: string; message: string }

const UtopiaExchange: React.FC<UtopiaExchangeProps> = ({ navigation, route }) => {
  const { invitationUrl } = route.params
  const { t } = useTranslation()
  const { agent } = useAgent()
  const { ColorPalette } = useTheme()
  const [logger] = useServices([TOKENS.UTIL_LOGGER])
  const [state, setState] = useState<State>({ view: 'working', message: t('UtopiaCredentials.Connecting') })
  const exchange = useRef<Exchange | undefined>(undefined)
  const leaving = useRef(new AbortController())
  const started = useRef(false)

  // The module is registered only with DIDComm v2 on (getAgentModules)
  const available = Object.values(agent?.dependencyManager.registeredModules ?? {}).some(
    (module) => module instanceof UtopiaCredentialsModule
  )

  const show = useCallback((next: State) => {
    if (!leaving.current.signal.aborted) setState(next)
  }, [])

  const review = useCallback(
    (next: Exchange) => {
      // Gone before it could be shown
      if (leaving.current.signal.aborted) return void next.decline().catch(() => undefined)
      exchange.current = next
      show({ view: 'review', exchange: next })
    },
    [show]
  )

  const fail = useCallback(
    (error: unknown) => {
      if (leaving.current.signal.aborted) return
      logger.error('Utopia credential exchange failed', error as Error)
      show({
        view: 'error',
        title: error instanceof UtopiaExchangeRefused ? t('UtopiaCredentials.Refused') : t('UtopiaCredentials.Failed'),
        message: error instanceof Error ? error.message : String(error),
      })
    },
    [logger, show, t]
  )

  useEffect(() => {
    if (!agent || !available || started.current) return
    started.current = true
    Exchange.start(agent as unknown as BifoldAgent, invitationUrl, leaving.current.signal).then(review, (error) => {
      if (error instanceof OtherExchange) navigation.replace(Screens.Connection, { oobRecordId: error.oobRecordId })
      else fail(error)
    })
  }, [agent, available, invitationUrl, navigation, review, fail])

  useEffect(() => {
    const controller = leaving.current
    return () => {
      controller.abort()
      exchange.current?.decline().catch(() => undefined)
    }
  }, [])

  const accept = async (current: Exchange) => {
    show({ view: 'working', message: t('UtopiaCredentials.Working') })
    // A hospital checks a card, then offers the result on the same connection
    current.next(leaving.current.signal).then(review, () => undefined)
    try {
      const outcome = await current.accept()
      // What came next may already be on screen
      if (exchange.current === current) show({ view: 'done', outcome, domain: current.view.domain })
    } catch (error) {
      if (exchange.current === current) fail(error)
    }
  }

  const decline = async (current: Exchange) => {
    show({ view: 'working', message: t('UtopiaCredentials.Working') })
    try {
      await current.decline()
      show({ view: 'declined' })
    } catch (error) {
      fail(error)
    }
  }

  const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: ColorPalette.brand.primaryBackground },
    content: { padding: 20, gap: 20 },
    box: { borderWidth: 1, borderColor: ColorPalette.grayscale.mediumGrey, borderRadius: 8, padding: 14, gap: 12 },
    centered: { alignItems: 'center', gap: 16, paddingVertical: 48 },
    heading: { gap: 6 },
  })
  // Text from outside is shown as it is
  const raw = { interpolation: { escapeValue: false } }

  const offer = ({ credential, domain, goal }: OfferView) => (
    <>
      <View style={styles.heading}>
        <ThemedText variant="headingThree" testID={testIdWithKey('UtopiaHeading')}>
          {t('UtopiaCredentials.OfferTitle', { domain, ...raw })}
        </ThemedText>
        {goal ? <ThemedText>{goal}</ThemedText> : null}
      </View>
      <UtopiaCard credential={credential} />
      {issuerName(credential) !== domain ? (
        <InfoBox
          notificationType={InfoBoxType.Warn}
          title={t('UtopiaCredentials.OtherIssuer')}
          description={t('UtopiaCredentials.OtherIssuerDescription', { issuer: issuerName(credential), domain, ...raw })}
        />
      ) : null}
      <ClaimList claims={subjectClaims(credential)} />
    </>
  )

  const disclosure = (item: Disclosure) => (
    <View key={item.type} style={styles.box} testID={testIdWithKey('UtopiaDisclosure')}>
      <ThemedText variant="headingFour">{typeName(item.type)}</ThemedText>
      <ThemedText>{t('UtopiaCredentials.Reason', { reason: item.reason, ...raw })}</ThemedText>
      {item.credentialId ? (
        <>
          {item.revoked ? (
            <ThemedText variant="bold" testID={testIdWithKey('UtopiaDisclosureRevoked')}>
              {t('CredentialDetails.CredentialRevokedMessageTitle')}
            </ThemedText>
          ) : null}
          <ClaimList claims={Object.entries(item.reveals).flatMap(([pointer, value]) => claimsOf(value, pointer))} />
          {item.missing.length ? (
            <ThemedText variant="caption">
              {t('UtopiaCredentials.NotOnCard', { claims: item.missing.map(claimLabel).join(', '), ...raw })}
            </ThemedText>
          ) : null}
        </>
      ) : (
        <View testID={testIdWithKey('UtopiaNoCredential')}>
          <ThemedText variant="bold">
            {t('UtopiaCredentials.NoCredential', { type: typeName(item.type), ...raw })}
          </ThemedText>
          <ThemedText>{t('UtopiaCredentials.NoCredentialDescription')}</ThemedText>
        </View>
      )}
    </View>
  )

  const request = ({ disclosures, domain, goal }: RequestView) => (
    <>
      <View style={styles.heading}>
        <ThemedText variant="headingThree" testID={testIdWithKey('UtopiaHeading')}>
          {t('UtopiaCredentials.RequestTitle', { domain, ...raw })}
        </ThemedText>
        {goal ? <ThemedText>{goal}</ThemedText> : null}
      </View>
      {disclosures.map(disclosure)}
      <ThemedText variant="caption">{t('UtopiaCredentials.AlwaysShared')}</ThemedText>
    </>
  )

  const body = () => {
    if (!available) {
      return (
        <InfoBox
          notificationType={InfoBoxType.Error}
          title={t('UtopiaCredentials.Failed')}
          description={t('UtopiaCredentials.NeedsDidCommV2')}
        />
      )
    }
    switch (state.view) {
      case 'working':
        return (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color={ColorPalette.brand.primary} />
            <ThemedText testID={testIdWithKey('UtopiaWorking')}>{state.message}</ThemedText>
            <ThemedText variant="caption">{t('UtopiaCredentials.MayTakeAMinute')}</ThemedText>
          </View>
        )
      case 'review': {
        const { exchange: current } = state
        const { view } = current
        const yes = view.kind === 'offer' ? t('UtopiaCredentials.AddToWallet') : t('UtopiaCredentials.Share')
        return (
          <>
            {view.kind === 'offer' ? offer(view) : request(view)}
            {current.canAccept ? (
              <Button
                title={yes}
                accessibilityLabel={yes}
                testID={testIdWithKey('UtopiaAccept')}
                buttonType={ButtonType.Primary}
                onPress={() => accept(current)}
              />
            ) : null}
            <Button
              title={t('Global.Decline')}
              accessibilityLabel={t('Global.Decline')}
              testID={testIdWithKey('UtopiaDecline')}
              buttonType={ButtonType.Secondary}
              onPress={() => decline(current)}
            />
          </>
        )
      }
      case 'done':
        return state.outcome.type === 'received' ? (
          <>
            <InfoBox
              notificationType={InfoBoxType.Success}
              title={t('UtopiaCredentials.Received')}
              description={t('UtopiaCredentials.ReceivedDescription')}
            />
            <UtopiaCard credential={state.outcome.credential.credential} />
          </>
        ) : (
          <InfoBox
            notificationType={InfoBoxType.Success}
            title={t('UtopiaCredentials.Presented')}
            description={t('UtopiaCredentials.PresentedDescription', { domain: state.domain, ...raw })}
          />
        )
      case 'declined':
        return (
          <InfoBox
            notificationType={InfoBoxType.Info}
            title={t('UtopiaCredentials.Declined')}
            description={t('UtopiaCredentials.DeclinedDescription')}
          />
        )
      case 'error':
        return (
          <>
            <InfoBox notificationType={InfoBoxType.Error} title={state.title} description={state.message} />
            <ThemedText variant="caption">{t('UtopiaCredentials.StartAgain')}</ThemedText>
          </>
        )
    }
  }

  const finished = !available || ['done', 'declined', 'error'].includes(state.view)
  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <ScrollView contentContainerStyle={styles.content}>
        {body()}
        {finished ? (
          <Button
            title={t('Global.Done')}
            accessibilityLabel={t('Global.Done')}
            testID={testIdWithKey('UtopiaDone')}
            buttonType={ButtonType.Primary}
            onPress={() => navigation.getParent()?.goBack()}
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  )
}

export default UtopiaExchange

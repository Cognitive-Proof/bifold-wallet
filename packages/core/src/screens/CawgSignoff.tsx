// CAWG Sign-off: did-com-o-tron asks the person to sign off on an asset (direct), to let an agent sign for them
// (delegate), or, when this wallet is that agent, to take the delegation (accept) or sign for its principal
// (delegated). The exchange and its checks are CawgSignoff (@cognitive-proof/credo-cawg); this screen shows what is
// asked, honestly and in full, and keeps the app open until the requester acks: it answers only on the WebSocket the
// wallet opened.
import { useAgent } from '@bifold/react-hooks'
import { StackScreenProps } from '@react-navigation/stack'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, Image, ScrollView, StyleSheet, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import Button, { ButtonType } from '../components/buttons/Button'
import InfoBox, { InfoBoxType } from '../components/misc/InfoBox'
import { ThemedText } from '../components/texts/ThemedText'
import { TOKENS, useServices } from '../container-api'
import { useTheme } from '../contexts/theme'
import {
  CawgSignoff as SignoffExchange,
  CawgSignoffModule,
  registryUrls,
  type SignoffMode,
  type SignoffOutcome,
  type SignoffStep,
  SignoffError,
} from '@cognitive-proof/credo-cawg'
import { DeliveryStackParams, Screens } from '../types/navigators'
import { testIdWithKey } from '../utils/testable'

type CawgSignoffProps = StackScreenProps<DeliveryStackParams, Screens.CawgSignoff>

/** An exchange this screen can show in full. The module refuses the others (`identify`, `cosign` and ZCAP delegations)
 *  unless its `accept` option names them, which getAgentModules doesn't do. */
type ShownExchange = SignoffExchange & { mode: Exclude<SignoffMode, 'identify' | 'cosign'> }

const canShow = (exchange: SignoffExchange): exchange is ShownExchange =>
  exchange.mode !== 'identify' && exchange.mode !== 'cosign' && !exchange.request.zcap

type State =
  | { view: 'working'; message: string }
  | { view: 'review'; exchange: ShownExchange }
  | { view: 'done'; outcome: SignoffOutcome }
  | { view: 'error'; title: string; message: string }

type Json = Record<string, unknown>

export const shortDid = (did: string) => (did.length > 32 ? `${did.slice(0, 20)}…${did.slice(-8)}` : did)

/** Terms as readable lines: `key: value`, nested objects indented, arrays joined. */
export function termLines(value: unknown, indent = ''): string[] {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) {
    return value.every((v) => typeof v !== 'object')
      ? [`${indent}${value.join(', ')}`]
      : value.flatMap((v) => termLines(v, indent))
  }
  if (typeof value !== 'object') return [`${indent}${String(value)}`]
  return Object.entries(value as Json).flatMap(([key, v]) =>
    v !== null && typeof v === 'object' && !(Array.isArray(v) && v.every((x) => typeof x !== 'object'))
      ? [`${indent}${key}:`, ...termLines(v, `${indent}  `)]
      : [`${indent}${key}: ${Array.isArray(v) ? v.join(', ') : String(v)}`]
  )
}

const formatDate = (iso?: string) => (iso ? new Date(iso).toLocaleString() : '')

const CawgSignoff: React.FC<CawgSignoffProps> = ({ navigation, route }) => {
  const { invitationUrl } = route.params
  const { t } = useTranslation()
  const { agent } = useAgent()
  const { ColorPalette } = useTheme()
  const [logger] = useServices([TOKENS.UTIL_LOGGER])
  const [state, setState] = useState<State>({ view: 'working', message: t('CawgSignoff.Connecting') })
  const exchange = useRef<SignoffExchange | undefined>(undefined)
  const mounted = useRef(true)
  const started = useRef(false)

  // The module is registered only with DIDComm v2 on (getAgentModules)
  const available = Object.values(agent?.dependencyManager.registeredModules ?? {}).some(
    (module) => module instanceof CawgSignoffModule
  )

  const show = useCallback((next: State) => mounted.current && setState(next), [])

  const fail = useCallback(
    (error: unknown) => {
      logger.error('CAWG Sign-off failed', error as Error)
      const refused = error instanceof SignoffError && error.refused
      show({
        view: 'error',
        title: refused ? t('CawgSignoff.RefusedTitle') : t('CawgSignoff.ErrorTitle'),
        message: error instanceof Error ? error.message : t('CawgSignoff.GenericError'),
      })
    },
    [logger, show, t]
  )

  useEffect(() => {
    if (!agent || !available || started.current) return
    started.current = true
    SignoffExchange.start(agent.context, { invitationUrl })
      .then((started) => {
        exchange.current = started
        // Nobody may approve what isn't shown
        if (!canShow(started)) {
          started.cancel()
          exchange.current = undefined
          throw new Error(t('CawgSignoff.GenericError'))
        }
        show({ view: 'review', exchange: started })
      })
      .catch(fail)
  }, [agent, available, invitationUrl, show, fail, t])

  // Leaving without answering ends the exchange
  useEffect(
    () => () => {
      mounted.current = false
      exchange.current?.cancel()
    },
    []
  )

  const stepMessage = (step: SignoffStep) =>
    ({
      'consent-sent': t('CawgSignoff.WaitingForSignRequest'),
      signing: t('CawgSignoff.Signing'),
      'signature-sent': t('CawgSignoff.WaitingForAck'),
      'grant-sent': t('CawgSignoff.WaitingForAck'),
      'acceptance-sent': t('CawgSignoff.WaitingForAck'),
    })[step]

  const approve = async () => {
    const current = exchange.current
    if (!current) return
    show({ view: 'working', message: t('CawgSignoff.Sending') })
    try {
      const outcome = await current.approve((step) => show({ view: 'working', message: stepMessage(step) }))
      show({ view: 'done', outcome })
    } catch (error) {
      fail(error)
    }
  }

  const decline = async () => {
    const current = exchange.current
    if (!current) return
    show({ view: 'working', message: t('CawgSignoff.Sending') })
    try {
      show({ view: 'done', outcome: await current.decline() })
    } catch (error) {
      fail(error)
    }
  }

  const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: ColorPalette.brand.primaryBackground },
    content: { padding: 20, gap: 16 },
    section: { gap: 6 },
    thumbnail: {
      width: '100%',
      aspectRatio: 4 / 3,
      resizeMode: 'contain',
      backgroundColor: ColorPalette.grayscale.lightGrey,
    },
    box: {
      borderWidth: 1,
      borderColor: ColorPalette.grayscale.mediumGrey,
      borderRadius: 8,
      padding: 12,
      gap: 4,
    },
    mono: { fontFamily: 'monospace' },
    centered: { alignItems: 'center', gap: 16, paddingVertical: 24 },
  })

  const close = () => navigation.getParent()?.goBack()

  const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
    <View style={styles.section}>
      <ThemedText variant="labelTitle">{title}</ThemedText>
      {children}
    </View>
  )

  const Lines: React.FC<{ lines: string[]; testID?: string }> = ({ lines, testID }) => (
    <View style={styles.box} testID={testID}>
      {lines.map((line, i) => (
        <ThemedText key={i} variant="caption">
          {line}
        </ThemedText>
      ))}
    </View>
  )

  const review = (current: ShownExchange) => {
    const request = current.request
    const consentSubject = (request.consent?.credentialSubject ?? {}) as Json
    const delegationSubject = (request.delegation?.credentialSubject ?? {}) as Json
    const scope = request.delegationRequest?.scope
    const heading = {
      direct: t('CawgSignoff.DirectTitle'),
      delegate: t('CawgSignoff.DelegateTitle'),
      delegated: t('CawgSignoff.DelegatedTitle', {
        principal: request.delegationRequest?.principal?.replace(/^mailto:/, ''),
        interpolation: { escapeValue: false },
      }),
      accept: t('CawgSignoff.AcceptTitle', {
        principal: request.delegationRequest?.principal?.replace(/^mailto:/, ''),
        interpolation: { escapeValue: false },
      }),
    }[current.mode]
    // The library checked that a `cawg.registry` assertion lists its registries
    const covers = request.assertions.flatMap((a) => [
      `${a.summary} (${a.label})`,
      ...(a.label === 'cawg.registry' ? registryUrls(a.content).map((url) => `  ${url}`) : []),
    ])
    const approveLabel = {
      direct: t('CawgSignoff.Approve'),
      delegated: t('CawgSignoff.Approve'),
      delegate: t('CawgSignoff.ApproveGrant'),
      accept: t('CawgSignoff.ApproveAccept'),
    }[current.mode]
    return (
      <>
        <ThemedText variant="headingThree" testID={testIdWithKey('CawgSignoffHeading')}>
          {heading}
        </ThemedText>
        <ThemedText testID={testIdWithKey('CawgSignoffPurpose')}>{request.purpose}</ThemedText>

        <Section title={t('CawgSignoff.Requester')}>
          <ThemedText testID={testIdWithKey('CawgSignoffRequester')}>{current.requester}</ThemedText>
          <ThemedText variant="caption" style={styles.mono}>
            {request.requesterDid}
          </ThemedText>
        </Section>

        {request.thumbnail ? (
          <Image
            testID={testIdWithKey('CawgSignoffThumbnail')}
            accessibilityLabel={t('CawgSignoff.Thumbnail')}
            style={styles.thumbnail}
            source={{ uri: `data:${request.thumbnail.mediaType};base64,${request.thumbnail.base64}` }}
          />
        ) : null}
        {request.asset ? (
          <ThemedText variant="caption" style={styles.mono}>
            {t('CawgSignoff.AssetHash', { hash: request.asset.sha256, interpolation: { escapeValue: false } })}
          </ThemedText>
        ) : null}
        {request.asset && current.assurance === 'preview' ? (
          <ThemedText variant="caption" testID={testIdWithKey('CawgSignoffPreview')}>
            {t('CawgSignoff.PreviewOnly')}
          </ThemedText>
        ) : null}

        {request.assertions.length ? (
          <Section title={t('CawgSignoff.Assertions')}>
            <Lines
              testID={testIdWithKey('CawgSignoffAssertions')}
              lines={covers}
            />
          </Section>
        ) : null}
        {request.role.length ? (
          <Section title={t('CawgSignoff.Roles')}>
            <ThemedText>{request.role.join(', ')}</ThemedText>
          </Section>
        ) : null}

        {request.consent ? (
          <Section title={t('CawgSignoff.ConsentTerms')}>
            <Lines testID={testIdWithKey('CawgSignoffConsent')} lines={termLines(consentSubject.consent ?? {})} />
          </Section>
        ) : null}
        {request.agreement ? (
          <Section title={t('CawgSignoff.PrivateAgreement')}>
            <ThemedText variant="caption">{t('CawgSignoff.PrivateAgreementChecked')}</ThemedText>
            <Lines testID={testIdWithKey('CawgSignoffAgreement')} lines={termLines(request.agreement.agreement)} />
          </Section>
        ) : null}

        {scope ? (
          <Section title={current.mode === 'delegate' ? t('CawgSignoff.Grant') : t('CawgSignoff.UnderDelegation')}>
            <Lines
              testID={testIdWithKey('CawgSignoffScope')}
              lines={[
                `${t('CawgSignoff.Domain')}: ${scope.domain}`,
                `${t('CawgSignoff.Production')}: ${scope.production}`,
                `${t('CawgSignoff.Uses')}: ${scope.uses.join(', ')}`,
                ...(current.mode === 'delegate'
                  ? [
                      `${t('CawgSignoff.Agent')}: ${shortDid(request.delegationRequest?.agent ?? '')}`,
                      `${t('CawgSignoff.From')}: ${formatDate(request.delegationRequest?.valid_from)}`,
                      `${t('CawgSignoff.Until')}: ${formatDate(current.grantUsableUntil)}`,
                    ]
                  : [
                      `${t('CawgSignoff.Until')}: ${formatDate(String(request.delegation?.validUntil ?? ''))}`,
                      `${t('CawgSignoff.Principal')}: ${String(delegationSubject.principal ?? '')}`,
                    ]),
              ]}
            />
          </Section>
        ) : null}

        <Section title={t('CawgSignoff.SigningAs')}>
          <ThemedText testID={testIdWithKey('CawgSignoffSigner')}>{current.certificate.email}</ThemedText>
        </Section>

        <Button
          title={approveLabel}
          accessibilityLabel={approveLabel}
          testID={testIdWithKey('CawgSignoffApprove')}
          buttonType={ButtonType.Primary}
          onPress={approve}
        />
        <Button
          title={t('CawgSignoff.Decline')}
          accessibilityLabel={t('CawgSignoff.Decline')}
          testID={testIdWithKey('CawgSignoffDecline')}
          buttonType={ButtonType.Secondary}
          onPress={decline}
        />
      </>
    )
  }

  const outcome = (done: SignoffOutcome) => {
    if (done.status === 'declined') {
      return (
        <InfoBox
          notificationType={InfoBoxType.Info}
          title={t('CawgSignoff.DeclinedTitle')}
          description={t('CawgSignoff.DeclinedDescription')}
        />
      )
    }
    if (done.status === 'granted') {
      return (
        <InfoBox
          notificationType={InfoBoxType.Success}
          title={t('CawgSignoff.GrantedTitle')}
          description={t('CawgSignoff.GrantedDescription', {
            production: done.grant.scope.production,
            date: formatDate(done.grant.validUntil),
            interpolation: { escapeValue: false },
          })}
        />
      )
    }
    if (done.status === 'pending') {
      return (
        <InfoBox
          notificationType={InfoBoxType.Info}
          title={t('CawgSignoff.PendingTitle')}
          description={t('CawgSignoff.PendingDescription')}
        />
      )
    }
    if (done.status === 'accepted') {
      return (
        <InfoBox
          notificationType={InfoBoxType.Success}
          title={t('CawgSignoff.AcceptedTitle')}
          description={t('CawgSignoff.AcceptedDescription')}
        />
      )
    }
    // The other outcomes are of requests that `canShow` keeps out
    if (done.status !== 'signed') return null
    return (
      <InfoBox
        notificationType={InfoBoxType.Success}
        title={t('CawgSignoff.SignedTitle')}
        description={t('CawgSignoff.SignedDescription', {
          manifest: done.manifestLabel ?? '',
          interpolation: { escapeValue: false },
        })}
      />
    )
  }

  const body = () => {
    if (!available) {
      return (
        <InfoBox
          notificationType={InfoBoxType.Error}
          title={t('CawgSignoff.ErrorTitle')}
          description={t('CawgSignoff.NeedsDidCommV2')}
        />
      )
    }
    switch (state.view) {
      case 'working':
        return (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color={ColorPalette.brand.primary} />
            <ThemedText testID={testIdWithKey('CawgSignoffWorking')}>{state.message}</ThemedText>
          </View>
        )
      case 'review':
        return review(state.exchange)
      case 'done':
        return outcome(state.outcome)
      case 'error':
        return (
          <>
            <InfoBox notificationType={InfoBoxType.Error} title={state.title} description={state.message} />
            <ThemedText variant="caption">{t('CawgSignoff.StartAgain')}</ThemedText>
          </>
        )
    }
  }

  const finished = state.view === 'done' || state.view === 'error' || !available
  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <ScrollView contentContainerStyle={styles.content}>
        {body()}
        {finished ? (
          <Button
            title={t('Global.Done')}
            accessibilityLabel={t('Global.Done')}
            testID={testIdWithKey('CawgSignoffDone')}
            buttonType={ButtonType.Primary}
            onPress={close}
          />
        ) : state.view === 'working' ? (
          <ThemedText variant="caption">{t('CawgSignoff.KeepOpen')}</ThemedText>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  )
}

export default CawgSignoff

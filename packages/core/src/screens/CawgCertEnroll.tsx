// CAWG certificate enrollment: gets a signing certificate for the person's email from a certificate authority,
// over DIDComm v2. The exchange is CertEnrollment (@cognitive-proof/credo-cawg); this screen asks for the email,
// whether to go on with the CA (which proved its domain), and the emailed code, or shows the fingerprint to confirm on
// the CA's website. It keeps the app open meanwhile: the CA answers only on the WebSocket the wallet opened.
//
// The email with the code names the CA and the fingerprint of the key it is for. The person confirms that they are the
// ones shown here before the code is sent: otherwise somebody else may be asking for a certificate with their address.
import { useAgent } from '@bifold/react-hooks'
import { StackScreenProps } from '@react-navigation/stack'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ActivityIndicator, ScrollView, StyleSheet, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'

import Button, { ButtonType } from '../components/buttons/Button'
import CheckBoxRow from '../components/inputs/CheckBoxRow'
import InfoBox, { InfoBoxType } from '../components/misc/InfoBox'
import { ThemedText } from '../components/texts/ThemedText'
import { TOKENS, useServices } from '../container-api'
import { useTheme } from '../contexts/theme'
import {
  type CawgCertificate,
  CertEnrollError,
  CertEnrollment,
  CertEnrollModule,
  type CertEnrollStep,
} from '@cognitive-proof/credo-cawg'
import { DeliveryStackParams, Screens } from '../types/navigators'
import { testIdWithKey } from '../utils/testable'

type CawgCertEnrollProps = StackScreenProps<DeliveryStackParams, Screens.CawgCertEnroll>

type State =
  | { view: 'email' }
  | { view: 'working'; message: string }
  | { view: 'approve-ca'; ca: string }
  | { view: 'code'; ca: string; fingerprint: string; sentTo: string; retry?: string }
  | { view: 'confirm'; ca: string; fingerprint: string }
  | { view: 'issued'; certificate: CawgCertificate }
  | { view: 'mismatch' }
  | { view: 'error'; message: string }

/** A code as it is sent: the CA emails six digits, or 26 letters and digits (base32) after several requests. */
export const cleanCode = (text: string) => text.replace(/[\s-]+/g, '').toUpperCase()
export const isCode = (code: string) => /^(\d{6}|[A-Z2-7]{26})$/.test(code)

const CawgCertEnroll: React.FC<CawgCertEnrollProps> = ({ navigation, route }) => {
  const { invitationUrl } = route.params
  const { t } = useTranslation()
  const { agent } = useAgent()
  const { ColorPalette, TextTheme } = useTheme()
  const [logger, config] = useServices([TOKENS.UTIL_LOGGER, TOKENS.CONFIG])
  const [state, setState] = useState<State>({ view: 'email' })
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [matchesEmail, setMatchesEmail] = useState(false)
  const enrollment = useRef<CertEnrollment | undefined>(undefined)
  const mounted = useRef(true)

  const acceptedRoots = config.cawgAcceptedRoots ?? []
  // The module is registered only with DIDComm v2 on (getAgentModules)
  const available = Object.values(agent?.dependencyManager.registeredModules ?? {}).some(
    (module) => module instanceof CertEnrollModule
  )

  // The connection to the CA and an unused key are removed when the person leaves
  useEffect(
    () => () => {
      mounted.current = false
      enrollment.current?.close().catch((error) => logger.warn(`CAWG enrollment: closing failed: ${error}`))
    },
    [logger]
  )

  const show = useCallback((next: State) => mounted.current && setState(next), [])

  const fail = useCallback(
    (error: unknown) => {
      logger.error('CAWG enrollment failed', error as Error)
      const message =
        error instanceof CertEnrollError || error instanceof Error ? error.message : t('CawgCertEnroll.GenericError')
      show({ view: 'error', message })
    },
    [logger, show, t]
  )

  const showStep = useCallback(
    async (step: CertEnrollStep) => {
      if (step.step === 'approve-ca') {
        show({ view: 'approve-ca', ca: step.ca })
      } else if (step.step === 'code') {
        setCode('')
        show({
          view: 'code',
          ca: step.ca,
          fingerprint: step.fingerprint,
          sentTo: step.sentTo,
          retry: step.retry,
        })
      } else if (step.step === 'issued') {
        show({ view: 'issued', certificate: step.certificate })
      } else {
        show({ view: 'confirm', ca: step.ca, fingerprint: step.fingerprint })
        // The person confirms on the website; the CA then sends the certificate
        const next = await enrollment.current!.waitForIssue()
        await showStep(next)
      }
    },
    [show]
  )

  const start = async () => {
    if (!agent) return
    show({ view: 'working', message: t('CawgCertEnroll.Connecting') })
    try {
      const started = await CertEnrollment.start(agent.context, { invitationUrl, email, acceptedRoots })
      enrollment.current = started.enrollment
      await showStep(started.step)
    } catch (error) {
      fail(error)
    }
  }

  const approveCa = async () => {
    show({ view: 'working', message: t('CawgCertEnroll.Connecting') })
    try {
      await showStep(await enrollment.current!.approveCa())
    } catch (error) {
      fail(error)
    }
  }

  /** Tells the CA that the person won't go on, and ends the exchange. */
  const decline = async () => {
    const current = enrollment.current
    enrollment.current = undefined
    try {
      await current?.decline()
    } catch (error) {
      logger.warn(`CAWG enrollment: declining failed: ${error}`)
    }
    await current?.close().catch((error) => logger.warn(`CAWG enrollment: closing failed: ${error}`))
  }

  const declineCa = () => {
    decline()
    close()
  }

  const reportMismatch = () => {
    decline()
    show({ view: 'mismatch' })
  }

  const submitCode = async () => {
    if (!matchesEmail) return
    show({ view: 'working', message: t('CawgCertEnroll.Checking') })
    try {
      await showStep(await enrollment.current!.submitCode(cleanCode(code), { matchesEmail: true }))
    } catch (error) {
      fail(error)
    }
  }

  const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: ColorPalette.brand.primaryBackground },
    content: { padding: 20, gap: 16 },
    input: {
      ...TextTheme.normal,
      borderColor: ColorPalette.grayscale.darkGrey,
      borderWidth: 1,
      borderRadius: 5,
      backgroundColor: ColorPalette.grayscale.lightGrey,
      color: ColorPalette.grayscale.black,
      padding: 12,
    },
    codeInput: { fontSize: 24, letterSpacing: 2, textAlign: 'center' },
    fingerprintBox: {
      gap: 8,
      borderWidth: 2,
      borderColor: ColorPalette.brand.primary,
      borderRadius: 8,
      padding: 16,
    },
    fingerprint: { fontSize: 22, fontWeight: 'bold', fontFamily: 'monospace' },
    centered: { alignItems: 'center', gap: 16, paddingVertical: 24 },
  })

  const close = () => navigation.getParent()?.goBack()

  /** The CA's domain and the fingerprint of this wallet's key: what the email and the CA's website must show too. */
  const identity = (ca: string, fingerprint: string) => (
    <View style={styles.fingerprintBox}>
      <ThemedText variant="labelTitle">{t('CawgCertEnroll.Authority')}</ThemedText>
      <ThemedText variant="bold" testID={testIdWithKey('CawgAuthority')}>
        {ca}
      </ThemedText>
      <ThemedText variant="labelTitle">{t('CawgCertEnroll.Fingerprint')}</ThemedText>
      <ThemedText
        style={styles.fingerprint}
        accessibilityLabel={fingerprint.split('').join(' ')}
        testID={testIdWithKey('CawgFingerprint')}
      >
        {fingerprint}
      </ThemedText>
    </View>
  )

  const body = () => {
    if (!available) {
      return (
        <InfoBox
          notificationType={InfoBoxType.Error}
          title={t('CawgCertEnroll.ErrorTitle')}
          description={t('CawgCertEnroll.NeedsDidCommV2')}
        />
      )
    }
    if (acceptedRoots.length === 0) {
      return (
        <InfoBox
          notificationType={InfoBoxType.Error}
          title={t('CawgCertEnroll.ErrorTitle')}
          description={t('CawgCertEnroll.NoTrustedRoots')}
        />
      )
    }
    switch (state.view) {
      case 'email':
        return (
          <>
            <ThemedText>{t('CawgCertEnroll.Intro')}</ThemedText>
            <ThemedText variant="labelTitle">{t('CawgCertEnroll.EmailLabel')}</ThemedText>
            <TextInput
              testID={testIdWithKey('CawgEmail')}
              accessibilityLabel={t('CawgCertEnroll.EmailLabel')}
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
            />
            <ThemedText variant="caption">{t('CawgCertEnroll.EmailHint')}</ThemedText>
            <Button
              title={t('Global.Continue')}
              accessibilityLabel={t('Global.Continue')}
              testID={testIdWithKey('CawgStart')}
              buttonType={ButtonType.Primary}
              onPress={start}
              disabled={!/^[^\s@]+@[^\s@]+$/.test(email.trim())}
            />
          </>
        )
      case 'working':
        return (
          <View style={styles.centered}>
            <ActivityIndicator size="large" color={ColorPalette.brand.primary} />
            <ThemedText>{state.message}</ThemedText>
          </View>
        )
      case 'approve-ca':
        return (
          <>
            <ThemedText variant="headingThree">{t('CawgCertEnroll.ApproveTitle')}</ThemedText>
            <ThemedText variant="headingFour" testID={testIdWithKey('CawgAuthority')}>
              {state.ca}
            </ThemedText>
            <ThemedText>{t('CawgCertEnroll.ApproveDescription')}</ThemedText>
            <Button
              title={t('CawgCertEnroll.Approve')}
              accessibilityLabel={t('CawgCertEnroll.Approve')}
              testID={testIdWithKey('CawgApproveCa')}
              buttonType={ButtonType.Primary}
              onPress={approveCa}
            />
            <Button
              title={t('CawgCertEnroll.DontContinue')}
              accessibilityLabel={t('CawgCertEnroll.DontContinue')}
              testID={testIdWithKey('CawgDeclineCa')}
              buttonType={ButtonType.Secondary}
              onPress={declineCa}
            />
          </>
        )
      case 'code':
        return (
          <>
            <ThemedText variant="headingThree">{t('CawgCertEnroll.CodeTitle')}</ThemedText>
            <ThemedText>
              {t('CawgCertEnroll.CodeDescription', { email: state.sentTo, interpolation: { escapeValue: false } })}
            </ThemedText>
            {state.retry ? (
              <InfoBox
                notificationType={InfoBoxType.Warn}
                title={t('CawgCertEnroll.WrongCode')}
                description={state.retry}
              />
            ) : null}
            {identity(state.ca, state.fingerprint)}
            <CheckBoxRow
              title={t('CawgCertEnroll.Matches')}
              accessibilityLabel={t('CawgCertEnroll.Matches')}
              testID={testIdWithKey('CawgMatchesEmail')}
              checked={matchesEmail}
              onPress={() => setMatchesEmail((checked) => !checked)}
            />
            <TextInput
              testID={testIdWithKey('CawgCode')}
              accessibilityLabel={t('CawgCertEnroll.CodeLabel')}
              style={[styles.input, styles.codeInput]}
              value={code}
              onChangeText={setCode}
              autoCapitalize="characters"
              autoCorrect={false}
              textContentType="oneTimeCode"
            />
            <Button
              title={t('CawgCertEnroll.Submit')}
              accessibilityLabel={t('CawgCertEnroll.Submit')}
              testID={testIdWithKey('CawgSubmitCode')}
              buttonType={ButtonType.Primary}
              onPress={submitCode}
              disabled={!matchesEmail || !isCode(cleanCode(code))}
            />
            <Button
              title={t('CawgCertEnroll.DoesNotMatch')}
              accessibilityLabel={t('CawgCertEnroll.DoesNotMatch')}
              testID={testIdWithKey('CawgDoesNotMatch')}
              buttonType={ButtonType.Secondary}
              onPress={reportMismatch}
            />
          </>
        )
      case 'confirm':
        return (
          <>
            <ThemedText variant="headingThree">{t('CawgCertEnroll.ConfirmTitle')}</ThemedText>
            <ThemedText>{t('CawgCertEnroll.ConfirmDescription')}</ThemedText>
            {identity(state.ca, state.fingerprint)}
            <View style={styles.centered}>
              <ActivityIndicator color={ColorPalette.brand.primary} />
              <ThemedText variant="caption">{t('CawgCertEnroll.Waiting')}</ThemedText>
            </View>
          </>
        )
      case 'issued':
        return (
          <>
            <InfoBox
              notificationType={InfoBoxType.Success}
              title={t('CawgCertEnroll.IssuedTitle')}
              description={t('CawgCertEnroll.IssuedDescription', {
                email: state.certificate.email,
                date: new Date(state.certificate.notAfter).toLocaleDateString(),
                interpolation: { escapeValue: false },
              })}
            />
            <Button
              title={t('Global.Done')}
              accessibilityLabel={t('Global.Done')}
              testID={testIdWithKey('CawgDone')}
              buttonType={ButtonType.Primary}
              onPress={close}
            />
          </>
        )
      case 'mismatch':
        return (
          <InfoBox
            notificationType={InfoBoxType.Warn}
            title={t('CawgCertEnroll.MismatchTitle')}
            description={t('CawgCertEnroll.MismatchDescription')}
          />
        )
      case 'error':
        return (
          <>
            <InfoBox
              notificationType={InfoBoxType.Error}
              title={t('CawgCertEnroll.ErrorTitle')}
              description={state.message}
            />
            <ThemedText variant="caption">{t('CawgCertEnroll.StartAgain')}</ThemedText>
          </>
        )
    }
  }

  return (
    <SafeAreaView style={styles.container} edges={['bottom', 'left', 'right']}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {body()}
        {state.view !== 'issued' && state.view !== 'approve-ca' ? (
          <Button
            title={t('Global.Cancel')}
            accessibilityLabel={t('Global.Cancel')}
            testID={testIdWithKey('CawgCancel')}
            buttonType={ButtonType.Secondary}
            onPress={close}
          />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  )
}

export default CawgCertEnroll

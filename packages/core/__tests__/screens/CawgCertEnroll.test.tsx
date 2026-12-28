import { useAgent } from '@bifold/react-hooks'
import { CertEnrollment, CertEnrollModule, type CertEnrollStep } from '@cognitive-proof/credo-cawg'
import { act, fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import * as containerApi from '../../src/container-api'
import CawgCertEnroll, { cleanCode, isCode } from '../../src/screens/CawgCertEnroll'
import { testIdWithKey } from '../../src/utils/testable'
import { BasicAppContext } from '../helpers/app'

jest.mock('@bifold/react-hooks')
jest.useRealTimers()

const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const ca = 'ca.example'
const fingerprint = '0123 4567 89AB CDEF 0123 4567 89AB CDEF'
const LONG = 'ABCDEFGHIJKLMNOPQRST234567'
const codeStep: CertEnrollStep = { step: 'code', ca, fingerprint, sentTo: 'pat@example.com' }
const issued = {
  step: 'issued',
  certificate: { email: 'pat@example.com', notAfter: '2027-12-28T00:00:00Z' },
} as unknown as CertEnrollStep

const goBack = jest.fn()
const navigation = { getParent: () => ({ goBack }) }
const id = testIdWithKey

const open = async (step: CertEnrollStep, more: object = {}) => {
  const enrollment = {
    approveCa: jest.fn().mockResolvedValue(codeStep),
    submitCode: jest.fn().mockResolvedValue(issued),
    waitForIssue: jest.fn(() => new Promise(() => undefined)),
    decline: jest.fn().mockResolvedValue(undefined),
    close: jest.fn().mockResolvedValue(undefined),
    ...more,
  }
  jest.spyOn(CertEnrollment, 'start').mockResolvedValue({ enrollment: enrollment as never, step })
  const tree = render(
    <BasicAppContext>
      <CawgCertEnroll navigation={navigation as never} route={{ params: { invitationUrl: 'https://x' } } as never} />
    </BasicAppContext>
  )
  fireEvent.changeText(tree.getByTestId(id('CawgEmail')), 'pat@example.com')
  fireEvent.press(tree.getByTestId(id('CawgStart')))
  await flush()
  return { ...tree, enrollment }
}

beforeEach(() => {
  jest.clearAllMocks()
  ;(useAgent as jest.Mock).mockReturnValue({
    agent: { context: {}, dependencyManager: { registeredModules: { cawg: new CertEnrollModule() } } },
  })
  const useServices = containerApi.useServices
  jest.spyOn(containerApi, 'useServices').mockImplementation(((tokens: never) => {
    const services = useServices(tokens) as unknown[]
    return services.map((s) =>
      s && typeof s === 'object' && 'cawgAcceptedRoots' in s ? { ...s, cawgAcceptedRoots: ['root'] } : s
    )
  }) as never)
})
afterEach(() => jest.restoreAllMocks())

describe('CawgCertEnroll screen', () => {
  test('asks before going on with a certificate authority it does not know', async () => {
    const { getByTestId, queryByTestId, enrollment } = await open({ step: 'approve-ca', ca, caDid: `did:web:${ca}`, fingerprint })
    expect(getByTestId(id('CawgAuthority')).props.children).toBe(ca)
    expect(queryByTestId(id('CawgCode'))).toBeNull()
    expect(enrollment.approveCa).not.toHaveBeenCalled()

    fireEvent.press(getByTestId(id('CawgApproveCa')))
    await flush()
    expect(enrollment.approveCa).toHaveBeenCalledTimes(1)
    getByTestId(id('CawgCode'))
  })

  test('not going on with the authority declines, removes the key and leaves', async () => {
    const { getByTestId, enrollment } = await open({ step: 'approve-ca', ca, caDid: `did:web:${ca}`, fingerprint })
    fireEvent.press(getByTestId(id('CawgDeclineCa')))
    await flush()
    expect(enrollment.decline).toHaveBeenCalledTimes(1)
    expect(enrollment.close).toHaveBeenCalledTimes(1)
    expect(enrollment.approveCa).not.toHaveBeenCalled()
    expect(goBack).toHaveBeenCalled()
  })

  test('sends the code only once the person confirms that the email matches', async () => {
    const { getByTestId, getByText, enrollment } = await open(codeStep)
    getByText(ca)
    getByText(fingerprint)
    fireEvent.changeText(getByTestId(id('CawgCode')), '123 456')
    fireEvent.press(getByTestId(id('CawgSubmitCode')))
    await flush()
    expect(enrollment.submitCode).not.toHaveBeenCalled()

    fireEvent.press(getByTestId(id('CawgMatchesEmail')))
    fireEvent.press(getByTestId(id('CawgSubmitCode')))
    await flush()
    expect(enrollment.submitCode).toHaveBeenCalledWith('123456', { matchesEmail: true })
    getByText('CawgCertEnroll.IssuedTitle')
  })

  test('an email that shows something else ends the enrollment with a warning', async () => {
    const { getByTestId, getByText, enrollment } = await open(codeStep)
    fireEvent.press(getByTestId(id('CawgDoesNotMatch')))
    await flush()
    getByText('CawgCertEnroll.MismatchTitle')
    expect(enrollment.decline).toHaveBeenCalledTimes(1)
    expect(enrollment.close).toHaveBeenCalledTimes(1)
    expect(enrollment.submitCode).not.toHaveBeenCalled()
  })

  test('a web enrollment shows the authority and the fingerprint to compare', async () => {
    const { getByText, enrollment } = await open({ step: 'confirm', ca, fingerprint })
    getByText(ca)
    getByText(fingerprint)
    expect(enrollment.waitForIssue).toHaveBeenCalled()
  })

  test('takes six digits and long codes, however they are typed', () => {
    expect(isCode(cleanCode(' 123-456 '))).toBe(true)
    expect(cleanCode(LONG.toLowerCase())).toBe(LONG)
    expect(isCode(LONG)).toBe(true)
    for (const code of ['12345', '1234567', LONG.slice(1), `${LONG.slice(1)}1`]) expect(isCode(code)).toBe(false)
  })
})

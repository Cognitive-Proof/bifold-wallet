import { useAgent, useCredentialById } from '@bifold/react-hooks'
import { DidCommCredentialExchangeRecord, DidCommCredentialRole, DidCommCredentialState } from '@credo-ts/didcomm'
import { act, fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import {
  OtherExchange,
  UtopiaCredentialsModule,
  UtopiaExchange as Exchange,
  UtopiaExchangeRefused,
  UTOPIA_METADATA_KEY,
  walletOf,
} from '../../src/modules/utopia-credentials'
import CredentialCardGen from '../../src/components/misc/CredentialCardGen'
import CredentialDetails from '../../src/screens/CredentialDetails'
import UtopiaExchange from '../../src/screens/UtopiaExchange'
import { Screens } from '../../src/types/navigators'
import { testIdWithKey } from '../../src/utils/testable'
import { BasicAppContext } from '../helpers/app'
import card from '../modules/utopia-credentials/citizen-card.json'

jest.mock('@bifold/react-hooks')
jest.mock('../../src/modules/utopia-credentials/UtopiaExchange', () => ({
  ...jest.requireActual('../../src/modules/utopia-credentials/UtopiaExchange'),
  walletOf: jest.fn(),
}))
jest.useRealTimers()

const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const never = () => new Promise(() => undefined)
const domain = 'citizens.utopia-world.dev'
const type = 'https://citizens.utopia-world.dev/credentials/CitizenCard/v1'
const offer = { kind: 'offer', domain, goal: 'Receive your Utopia Citizen Card', credential: card.offered }
const request = (credentialId?: string) => ({
  kind: 'request',
  domain: 'id.utopia-world.dev',
  goal: 'Sign in with Utopia ID',
  disclosures: [
    {
      type,
      reason: 'Sign in',
      credentialId,
      reveals: credentialId ? { '/credentialSubject/citizen_number': 'UT-12345678' } : {},
      missing: [],
    },
  ],
})
const exchangeOf = (view: object, more: object = {}) =>
  ({
    view,
    canAccept: true,
    accept: jest.fn(never),
    decline: jest.fn().mockResolvedValue(undefined),
    next: jest.fn(never),
    ...more,
  }) as unknown as Exchange & { accept: jest.Mock; decline: jest.Mock }

const goBack = jest.fn()
const navigation = { getParent: () => ({ goBack }), replace: jest.fn() }
const agentWith = (registeredModules: object, modules: object = {}) =>
  (useAgent as jest.Mock).mockReturnValue({ agent: { dependencyManager: { registeredModules }, modules } })

const open = async () => {
  const tree = render(
    <BasicAppContext>
      <UtopiaExchange navigation={navigation as never} route={{ params: { invitationUrl: 'https://x' } } as never} />
    </BasicAppContext>
  )
  await flush()
  return tree
}

beforeEach(() => {
  jest.clearAllMocks()
  agentWith({ utopiaCredentials: new UtopiaCredentialsModule() })
})

describe('UtopiaExchange screen', () => {
  test('an offer shows who offers it, why, and every claim; accepting keeps it', async () => {
    const credential = { credential: card.credential }
    const exchange = exchangeOf(offer, { accept: jest.fn().mockResolvedValue({ type: 'received', credential }) })
    jest.spyOn(Exchange, 'start').mockResolvedValue(exchange)
    const { getByTestId, getByText, queryByText } = await open()

    getByText('Receive your Utopia Citizen Card')
    for (const claim of ['UT-12345678', 'Ada', 'Starling', '1990-01-01']) getByText(claim)
    // The issuer is the one offering it
    expect(queryByText('UtopiaCredentials.OtherIssuer')).toBeNull()

    fireEvent.press(getByTestId(testIdWithKey('UtopiaAccept')))
    await flush()
    getByText('UtopiaCredentials.Received')
    fireEvent.press(getByTestId(testIdWithKey('UtopiaDone')))
    expect(goBack).toHaveBeenCalled()
  })

  test('an offer of a credential that names another issuer is marked', async () => {
    jest.spyOn(Exchange, 'start').mockResolvedValue(exchangeOf({ ...offer, domain: 'shop.example' }))
    const { getByText } = await open()
    getByText('UtopiaCredentials.OtherIssuer')
  })

  test('a request shows the exact values, and declining says so to the service', async () => {
    const exchange = exchangeOf(request('c1'))
    jest.spyOn(Exchange, 'start').mockResolvedValue(exchange)
    const { getByTestId, getByText, queryByText } = await open()

    getByText('UT-12345678')
    expect(queryByText('Starling')).toBeNull()
    fireEvent.press(getByTestId(testIdWithKey('UtopiaDecline')))
    await flush()
    expect(exchange.decline).toHaveBeenCalled()
    expect(exchange.accept).not.toHaveBeenCalled()
    getByText('UtopiaCredentials.Declined')
  })

  test('a request that would use a revoked credential says so', async () => {
    const view = request('c1')
    const disclosures = view.disclosures.map((d) => ({ ...d, revoked: true }))
    jest.spyOn(Exchange, 'start').mockResolvedValue(exchangeOf({ ...view, disclosures }))
    const { getByTestId } = await open()
    getByTestId(testIdWithKey('UtopiaDisclosureRevoked'))
  })

  test('a request for a credential the wallet lacks cannot be accepted', async () => {
    jest.spyOn(Exchange, 'start').mockResolvedValue(exchangeOf(request(), { canAccept: false }))
    const { getByTestId, queryByTestId } = await open()
    getByTestId(testIdWithKey('UtopiaNoCredential'))
    expect(queryByTestId(testIdWithKey('UtopiaAccept'))).toBeNull()
  })

  test('leaving without answering declines', async () => {
    const exchange = exchangeOf(request('c1'))
    jest.spyOn(Exchange, 'start').mockResolvedValue(exchange)
    const { unmount } = await open()
    unmount()
    expect(exchange.decline).toHaveBeenCalled()
  })

  test('what the service sends next is shown, also when it comes before the answer is confirmed', async () => {
    const following = exchangeOf(offer)
    let confirm: (outcome: object) => void = () => undefined
    const first = exchangeOf(request('c1'), {
      accept: jest.fn(() => new Promise((resolve) => (confirm = resolve))),
      next: jest.fn().mockResolvedValue(following),
    })
    jest.spyOn(Exchange, 'start').mockResolvedValue(first)
    const { getByTestId, getByText } = await open()
    fireEvent.press(getByTestId(testIdWithKey('UtopiaAccept')))
    await flush()
    getByText('Receive your Utopia Citizen Card')
    confirm({ type: 'presented' })
    await flush()
    getByText('Receive your Utopia Citizen Card')
  })

  test('a refusal shows the service’s reason', async () => {
    const refused = jest.fn().mockRejectedValue(new UtopiaExchangeRefused('This card was revoked'))
    jest.spyOn(Exchange, 'start').mockResolvedValue(exchangeOf(request('c1'), { accept: refused }))
    const { getByTestId, getByText } = await open()
    fireEvent.press(getByTestId(testIdWithKey('UtopiaAccept')))
    await flush()
    getByText('UtopiaCredentials.Refused')
    getByText('This card was revoked')
  })

  test('another kind of credential goes to Bifold’s own screen', async () => {
    jest.spyOn(Exchange, 'start').mockRejectedValue(new OtherExchange('oob-1'))
    await open()
    expect(navigation.replace).toHaveBeenCalledWith(Screens.Connection, { oobRecordId: 'oob-1' })
  })

  test('without DIDComm v2 it says what to turn on', async () => {
    agentWith({})
    const start = jest.spyOn(Exchange, 'start')
    const { getByText } = await open()
    getByText('UtopiaCredentials.NeedsDidCommV2')
    expect(start).not.toHaveBeenCalled()
  })
})

describe('credential details of a Utopia credential', () => {
  const exchange = new DidCommCredentialExchangeRecord({
    role: DidCommCredentialRole.Holder,
    protocolVersion: 'v2',
    threadId: '1',
    state: DidCommCredentialState.Done,
  })
  exchange.credentials.push({ credentialRecordType: 'UtopiaCredential', credentialRecordId: 'c1' })
  exchange.metadata.set(UTOPIA_METADATA_KEY, { kind: 'credential' })

  const stored = { id: 'c1', credential: card.credential }
  const walletWith = (checkRevocation: () => Promise<object | undefined>) => ({
    credential: async () => stored,
    checkRevocation: jest.fn(checkRevocation),
  })
  const details = () => {
    (useCredentialById as jest.Mock).mockReturnValue(exchange)
    const props = { navigation, route: { params: { credentialId: exchange.id } } } as never
    return render(
      <BasicAppContext>
        <CredentialDetails {...(props as object as React.ComponentProps<typeof CredentialDetails>)} />
      </BasicAppContext>
    )
  }
  const revoked = testIdWithKey('UtopiaCardRevoked')
  const unknown = testIdWithKey('UtopiaRevocationUnknown')

  test('a revoked credential is marked, in its details and in the list', async () => {
    agentWith({})
    const wallet = walletWith(async () => ({ ...stored, revokedAt: '2026-12-22T00:00:00Z' }))
    ;(walletOf as jest.Mock).mockReturnValue(wallet)
    const screen = details()
    await flush()
    expect(wallet.checkRevocation).toHaveBeenCalledWith('c1')
    screen.getByTestId(revoked)
    screen.getByText('CredentialDetails.CredentialRevokedMessageTitle')
    screen.unmount()

    const list = render(
      <BasicAppContext>
        <CredentialCardGen credential={exchange} />
      </BasicAppContext>
    )
    await flush()
    list.getByTestId(revoked)
  })

  test('a credential that is not revoked has no mark', async () => {
    agentWith({})
    ;(walletOf as jest.Mock).mockReturnValue(walletWith(async () => stored))
    const { queryByTestId } = details()
    await flush()
    expect(queryByTestId(revoked)).toBeNull()
    expect(queryByTestId(unknown)).toBeNull()
  })

  test('when the issuer cannot be asked, it says so and does not call the credential revoked', async () => {
    agentWith({})
    ;(walletOf as jest.Mock).mockReturnValue(walletWith(() => Promise.reject(new Error('offline'))))
    const { getByTestId, getByText, queryByTestId } = details()
    await flush()
    getByText('UT-12345678')
    getByTestId(unknown)
    expect(queryByTestId(revoked)).toBeNull()
  })

  test('shows the claims, and closes quietly when the credential is removed', async () => {
    const deleteById = jest.fn().mockResolvedValue(undefined)
    agentWith({}, { didcomm: { credentials: { deleteById } } })
    ;(walletOf as jest.Mock).mockReturnValue(walletWith(async () => stored))
    ;(useCredentialById as jest.Mock).mockReturnValue(exchange)
    const props = { navigation, route: { params: { credentialId: exchange.id } } } as never
    const screen = () => (
      <BasicAppContext>
        <CredentialDetails {...(props as object as React.ComponentProps<typeof CredentialDetails>)} />
      </BasicAppContext>
    )
    const { getByText, getByTestId, rerender } = render(screen())
    await flush()
    getByText('UT-12345678')

    fireEvent.press(getByTestId(testIdWithKey('RemoveFromWallet')))
    fireEvent.press(getByTestId(testIdWithKey('ConfirmRemoveButton')))
    await flush()
    expect(deleteById).toHaveBeenCalledWith(exchange.id, expect.objectContaining({ deleteAssociatedCredentials: true }))

    // The record is gone before the screen is
    ;(useCredentialById as jest.Mock).mockReturnValue(undefined)
    rerender(screen())
    getByText('UT-12345678')
  })
})

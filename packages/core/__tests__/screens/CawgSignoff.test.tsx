import { useAgent } from '@bifold/react-hooks'
import { CawgSignoff as Exchange, CawgSignoffModule, type SignoffOutcome } from '@cognitive-proof/credo-cawg'
import { act, fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import CawgSignoff from '../../src/screens/CawgSignoff'
import { testIdWithKey } from '../../src/utils/testable'
import { BasicAppContext } from '../helpers/app'

jest.mock('@bifold/react-hooks')
jest.useRealTimers()

const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))
const scope = { domain: 'image', production: 'urn:example:shoot', uses: ['editorial'] }

const open = async (mode: string, outcome: object, request: object = {}) => {
  const exchange = {
    mode,
    requester: 'films.example',
    assurance: 'preview',
    grantUsableUntil: '2027-01-02T00:00:00Z',
    certificate: { email: 'pat@example.com' },
    request: { purpose: 'Sign clip.mp4', requesterDid: 'did:web:films.example', assertions: [], role: [], ...request },
    approve: jest.fn().mockResolvedValue(outcome as SignoffOutcome),
    cancel: jest.fn(),
  }
  jest.spyOn(Exchange, 'start').mockResolvedValue(exchange as never)
  const tree = render(
    <BasicAppContext>
      <CawgSignoff navigation={{} as never} route={{ params: { invitationUrl: 'https://x' } } as never} />
    </BasicAppContext>
  )
  await flush()
  return tree
}

beforeEach(() => {
  const agent = { context: {}, dependencyManager: { registeredModules: { cawg: new CawgSignoffModule() } } }
  jest.mocked(useAgent).mockReturnValue({ agent } as never)
})

describe('CawgSignoff screen', () => {
  test('shows who asks, the registry the asset will name, and that the file was not checked', async () => {
    const { getByText, getByTestId } = await open(
      'direct',
      { status: 'declined' },
      {
        asset: { format: 'video/mp4', sha256: 'abc', thumbnail: '#thumb' },
        assertions: [
          {
            label: 'cawg.registry',
            summary: 'Belongs to a film',
            content: { registries: [{ url: 'https://films.example/f/1' }] },
          },
        ],
      }
    )
    getByText('films.example')
    getByText(/https:\/\/films\.example\/f\/1/)
    getByTestId(testIdWithKey('CawgSignoffPreview'))
  })

  test.each([
    ['delegate', 'pending', 'CawgSignoff.PendingTitle'],
    ['accept', 'accepted', 'CawgSignoff.AcceptedTitle'],
  ])('%s: the outcome %s is not shown as signed', async (mode, status, title) => {
    const { getByText, getByTestId, queryByText } = await open(
      mode,
      { status, grant: { scope }, grantId: 'g', credential: {} },
      { delegationRequest: { agent: 'did:key:z6Mk', principal: 'mailto:sam@example.com', scope } }
    )
    fireEvent.press(getByTestId(testIdWithKey('CawgSignoffApprove')))
    await flush()
    getByText(title)
    expect(queryByText('CawgSignoff.SignedTitle')).toBeNull()
  })

  test.each([
    ['identify', {}],
    ['cosign', {}],
    ['delegate', { zcap: { format: 'zcap' } }],
  ])('%s: a request it cannot show in full cannot be approved', async (mode, request) => {
    const { getByText, queryByTestId } = await open(mode, { status: 'identified' }, request)
    getByText('CawgSignoff.ErrorTitle')
    expect(queryByTestId(testIdWithKey('CawgSignoffApprove'))).toBeNull()
  })
})

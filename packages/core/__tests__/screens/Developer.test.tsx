import { act, fireEvent, render } from '@testing-library/react-native'
import React from 'react'

import Developer from '../../src/screens/Developer'
import { BasicAppContext } from '../helpers/app'
import { testIdWithKey } from '../../src/utils/testable'

describe('Developer Screen', () => {
  beforeEach(() => {
    // Silence console.error because it will print a warning about Switch
    // "Warning: dispatchCommand was called with a ref ...".
    jest.spyOn(console, 'error').mockImplementation(() => {
      return null
    })
  })

  afterEach(() => {
    jest.clearAllMocks()
  })

  test('screen renders correctly', () => {
    const tree = render(
      <BasicAppContext>
        <Developer />
      </BasicAppContext>
    )

    expect(tree).toMatchSnapshot()
  })

  test('pressables exist', async () => {
    const { findByTestId } = render(
      <BasicAppContext>
        <Developer />
      </BasicAppContext>
    )

    const VerifierToggle = await findByTestId(testIdWithKey('ToggleVerifierCapability'))
    const DevCredentialsToggle = await findByTestId(testIdWithKey('ToggleAcceptDevCredentials'))
    const ConnectionToggle = await findByTestId(testIdWithKey('ToggleConnectionInviterCapabilitySwitch'))
    const DevVerifierToggle = await findByTestId(testIdWithKey('ToggleDevVerifierTemplatesSwitch'))
    const WalletNamingToggle = await findByTestId(testIdWithKey('ToggleEnableWalletNamingSwitch'))
    const PreventAutoLockToggle = await findByTestId(testIdWithKey('TogglePreventAutoLockSwitch'))

    expect(VerifierToggle).not.toBe(null)
    expect(DevCredentialsToggle).not.toBe(null)
    expect(ConnectionToggle).not.toBe(null)
    expect(DevVerifierToggle).not.toBe(null)
    expect(WalletNamingToggle).not.toBe(null)
    expect(PreventAutoLockToggle).not.toBe(null)
    expect(await findByTestId(testIdWithKey('ToggleDidCommV2'))).not.toBe(null)
  })

  test('DIDComm v2 follows the config until toggled', async () => {
    const tree = render(
      <BasicAppContext>
        <Developer />
      </BasicAppContext>
    )

    const didCommV2Switch = await tree.findByTestId(testIdWithKey('DidCommV2SwitchElement'))
    expect(didCommV2Switch.props.value).toBe(false)
    await act(async () => {
      fireEvent(didCommV2Switch, 'onValueChange')
    })
    expect((await tree.findByTestId(testIdWithKey('DidCommV2SwitchElement'))).props.value).toBe(true)
  })

  test('useVerifierCapability can be toggled', async () => {
    const tree = render(
      <BasicAppContext>
        <Developer />
      </BasicAppContext>
    )

    const VerifierSwitch = await tree.findByTestId(testIdWithKey('VerifierCapabilitySwitchElement'))
    await act(async () => {
      fireEvent(VerifierSwitch, 'onValueChange')
    })
    expect(tree).toMatchSnapshot()
  })

  test('acceptDevCredentials can be toggled', async () => {
    const tree = render(
      <BasicAppContext>
        <Developer />
      </BasicAppContext>
    )

    const AcceptDevCredentialsSwitch = await tree.findByTestId(testIdWithKey('AcceptDevCredentialsSwitchElement'))
    await act(async () => {
      fireEvent(AcceptDevCredentialsSwitch, 'onValueChange')
    })
    expect(tree).toMatchSnapshot()
  })

  test('useConnectionInviterCapability can be toggled', async () => {
    const tree = render(
      <BasicAppContext>
        <Developer />
      </BasicAppContext>
    )

    const ConnectionInviterCapabilitySwitch = await tree.findByTestId(
      testIdWithKey('ConnectionInviterCapabilitySwitchElement')
    )
    await act(async () => {
      fireEvent(ConnectionInviterCapabilitySwitch, 'onValueChange')
    })
    expect(tree).toMatchSnapshot()
  })

  test('useDevVerifierTemplates can be toggled', async () => {
    const tree = render(
      <BasicAppContext>
        <Developer />
      </BasicAppContext>
    )

    const DevVerifierTemplatesSwitch = await tree.findByTestId(testIdWithKey('DevVerifierTemplatesSwitchElement'))
    await act(async () => {
      fireEvent(DevVerifierTemplatesSwitch, 'onValueChange')
    })
    expect(tree).toMatchSnapshot()
  })

  test('enableWalletNaming can be toggled', async () => {
    const tree = render(
      <BasicAppContext>
        <Developer />
      </BasicAppContext>
    )

    const EnableWalletNamingSwitch = await tree.findByTestId(testIdWithKey('EnableWalletNamingSwitchElement'))
    await act(async () => {
      fireEvent(EnableWalletNamingSwitch, 'onValueChange')
    })
    expect(tree).toMatchSnapshot()
  })

  test('preventAutoLock can be toggled', async () => {
    const tree = render(
      <BasicAppContext>
        <Developer />
      </BasicAppContext>
    )

    const PreventAutoLockSwitch = await tree.findByTestId(testIdWithKey('PreventAutoLockSwitchElement'))
    await act(async () => {
      fireEvent(PreventAutoLockSwitch, 'onValueChange')
    })
    expect(tree).toMatchSnapshot()
  })
})

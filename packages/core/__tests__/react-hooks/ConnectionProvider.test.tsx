// The provider from the react-hooks package's source (tests here mock the published @bifold/react-hooks).
import { RepositoryEventTypes } from '@credo-ts/core'
import { DidCommConnectionRecord } from '@credo-ts/didcomm'
import { act, render, waitFor } from '@testing-library/react-native'
import React, { type ComponentType, type PropsWithChildren } from 'react'
import { Text } from 'react-native'
import { filter, map, Subject } from 'rxjs'

// The provider's source resolves React from the repository root, the renderer from this package: make them one copy
jest.mock('../../../../node_modules/react', () => jest.requireActual('react'))

// Not a static import: the build's type definitions would then include that package, and end up in another folder
const { default: ConnectionProvider, useConnections } = jest.requireActual<{
  default: ComponentType<PropsWithChildren<{ agent: never }>>
  useConnections: () => { records: DidCommConnectionRecord[]; loading: boolean }
}>('../../../react-hooks/src/ConnectionProvider')

type Event = { type: string; payload: { record: unknown } }

const connection = (id: string, state: string) => ({ id, state, type: DidCommConnectionRecord.type })

const fakeAgent = (stored: unknown[]) => {
  const events = new Subject<Event>()
  const agent = {
    modules: { didcomm: { connections: { getAll: jest.fn().mockResolvedValue(stored) } } },
    events: {
      observable: (type: string) =>
        events.pipe(
          filter((e) => e.type === type),
          map((e) => e)
        ),
    },
  }
  const emit = (type: string, record: unknown) => events.next({ type, payload: { record } })
  return { agent, emit }
}

const Ids = () => {
  const { records, loading } = useConnections()
  return <Text testID="ids">{loading ? 'loading' : records.map((r) => `${r.id}:${r.state}`).join(',')}</Text>
}

describe('ConnectionProvider', () => {
  test('keeps a new connection that is updated right after it is saved', async () => {
    const { agent, emit } = fakeAgent([connection('old', 'completed')])
    const view = render(
      <ConnectionProvider agent={agent as never}>
        <Ids />
      </ConnectionProvider>
    )
    await waitFor(() => expect(view.getByTestId('ids').props.children).toBe('old:completed'))

    // A connection is saved, then updated within the same tick (request sent, response received, completed), before
    // React has rendered again
    act(() => {
      emit(RepositoryEventTypes.RecordSaved, connection('new', 'request-sent'))
      emit(RepositoryEventTypes.RecordUpdated, connection('new', 'response-received'))
      emit(RepositoryEventTypes.RecordUpdated, connection('new', 'completed'))
    })

    await waitFor(() => expect(view.getByTestId('ids').props.children).toBe('new:completed,old:completed'))
  })

  test('removes a deleted connection', async () => {
    const { agent, emit } = fakeAgent([connection('a', 'completed'), connection('b', 'completed')])
    const view = render(
      <ConnectionProvider agent={agent as never}>
        <Ids />
      </ConnectionProvider>
    )
    await waitFor(() => expect(view.getByTestId('ids').props.children).toBe('a:completed,b:completed'))

    act(() => emit(RepositoryEventTypes.RecordDeleted, connection('a', 'completed')))

    await waitFor(() => expect(view.getByTestId('ids').props.children).toBe('b:completed'))
  })
})

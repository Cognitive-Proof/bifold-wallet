import {
  claimLabel,
  claimsOf,
  credentialName,
  isPicture,
  issuerName,
  subjectClaims,
  typeName,
} from '../../../src/modules/utopia-credentials/display'
import {
  invitationGoal,
  isCredentialExchangeInvitationUrl,
  isUtopiaExchange,
} from '../../../src/modules/utopia-credentials/protocol'
import card from './citizen-card.json'

const invitation = (goal_code: string, type = 'https://didcomm.org/out-of-band/2.0/invitation') =>
  `https://id.utopia-world.dev/invite?_oob=${Buffer.from(
    JSON.stringify({ type, body: { goal_code, goal: 'Sign in' } })
  ).toString('base64url')}`

test('a credential is named by its type and its issuer’s domain', () => {
  expect(credentialName(card.credential)).toBe('Citizen Card')
  expect(typeName('https://hospital.utopia-world.dev/credentials/LabResult/v1')).toBe('Lab Result')
  expect(issuerName(card.credential)).toBe('citizens.utopia-world.dev')
})

test('every claim is listed, except the holder’s own DID', () => {
  const claims = subjectClaims(card.credential)
  expect(claims.map((c) => claimLabel(c.pointer))).toEqual([
    'Citizen number',
    'Given name',
    'Family name',
    'Birth date',
    'Portrait',
  ])
  expect(claims.filter((c) => isPicture(c.value))).toHaveLength(1)
})

test('claims inside claims are listed one by one', () => {
  const nested = { test: { name: 'Hope' }, notes: ['a', 'b'] }
  expect(claimsOf(nested, '/credentialSubject')).toEqual([
    { pointer: '/credentialSubject/test/name', value: 'Hope' },
    { pointer: '/credentialSubject/notes', value: 'a, b' },
  ])
})

test('only pictures in the credential itself are drawn, never ones to fetch', () => {
  expect(isPicture('https://tracker.example/pixel.png')).toBe(false)
  expect(isPicture('data:image/svg+xml;base64,AAAA')).toBe(false)
})

test('credential invitations are recognised by goal code and version', () => {
  expect(isCredentialExchangeInvitationUrl(invitation('issue-vc'))).toBe(true)
  expect(isCredentialExchangeInvitationUrl(invitation('request-proof'))).toBe(true)
  expect(isCredentialExchangeInvitationUrl(invitation('request-mediate'))).toBe(false)
  expect(isCredentialExchangeInvitationUrl(invitation('issue-vc', 'https://didcomm.org/out-of-band/1.1/invitation'))).toBe(false)
  expect(isCredentialExchangeInvitationUrl('https://id.utopia-world.dev/?_oob=%%%')).toBe(false)
  expect(isCredentialExchangeInvitationUrl('nonsense')).toBe(false)
  expect(invitationGoal(invitation('request-proof'))).toBe('Sign in')
})

test('exchanges of other formats are not taken for ours', () => {
  expect(isUtopiaExchange(undefined)).toBe(false)
  expect(isUtopiaExchange({})).toBe(false)
  expect(isUtopiaExchange({ metadata: { get: () => null } })).toBe(false)
})

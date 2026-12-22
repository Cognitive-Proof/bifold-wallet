// A DIDComm v2 mediator for the app in a simulator, until interrupted. Prints its invitation URL.
//   E2E_MEDIATOR_PORT=4120 node --import ./register.mjs src/support/serve-mediator.ts
import { mediatorInvitationUrl, startMediator } from './agents'

startMediator().then(async (mediator) => {
  console.log(await mediatorInvitationUrl(mediator, 'v2'))
  setInterval(() => undefined, 60_000)
})

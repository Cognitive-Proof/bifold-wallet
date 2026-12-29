// Bifold's wallet for Utopia credentials, with the interface of the test wallet in @utopia/didcomm-kit, so that
// utopia-world's end-to-end run (e2e/run.ts there, WALLET=bifold) can put it in front of the real services. It makes
// the calls the UtopiaExchange screen makes, and answers yes to everything.
import {
  type Disclosure,
  type ExchangeOutcome,
  type StoredCredential,
  UtopiaExchange,
  walletOf,
} from '../../../../packages/core/src/modules/utopia-credentials'
import { setMediationToDefault } from '../../../../packages/core/src/utils/mediatorhelpers'
import { mediatorInvitationUrl, newWalletSecret, startMediator, startWallet } from './agents'
import { SharedIndyRegistry } from './registry'
import { startRouteProofMediator } from './route-proof-mediator'

type Outcome = { connectionId: string } & (ExchangeOutcome | { type: 'failed'; error: string })

// A Credo mediator, or with MEDIATOR=route-proof the Cognitive-Proof one
const start = async () => {
  if (process.env.MEDIATOR === 'route-proof') return { routeProofs: true, ...(await startRouteProofMediator()) }
  const mediator = await startMediator()
  return {
    routeProofs: false,
    invitationUrl: () => mediatorInvitationUrl(mediator, 'v2'),
    shutdown: () => mediator.shutdown(),
  }
}
let mediator: ReturnType<typeof start> | undefined
let open = 0

export async function createWallet(options: {
  hosts?: Record<string, string>
  onRequest?: (request: { disclosures: Disclosure[] }) => unknown
}) {
  open++
  mediator ??= start()
  const { routeProofs, invitationUrl } = await mediator
  const mediatorUrl = await invitationUrl()
  const walletSecret = newWalletSecret()
  const startWith = (url: string) =>
    startWallet({
      walletSecret,
      mediatorInvitationUrl: url,
      enableDidCommV2: true,
      utopiaHosts: options.hosts,
      registry: new SharedIndyRegistry(),
    })
  if (routeProofs) {
    // Such a mediator is added in the settings, then used from the next start on
    const before = await startWith('')
    if (!(await setMediationToDefault(before as never, mediatorUrl))) throw new Error('the mediator was not added')
    await before.shutdown()
  }
  const agent = await startWith(mediatorUrl)
  const wallet = walletOf(agent)
  const leaving = new AbortController()
  const outcomes: Outcome[] = []

  return {
    did: await wallet.did(),
    credentials: (): Promise<StoredCredential[]> => wallet.credentials(),
    /** What the credential list marks as revoked: the ids of those credentials, by the issuers' published lists. */
    async revoked() {
      const checked = await Promise.all((await wallet.credentials()).map(({ id }) => wallet.checkRevocation(id)))
      return checked.filter((c) => c?.revokedAt).map((c) => c!.id)
    },
    /** Everything the service sends on this invitation is answered; next() tells how it went. */
    async connect(invitationUrl: string) {
      const connectionId = crypto.randomUUID()
      const run = async () => {
        let exchange = await UtopiaExchange.start(agent as never, invitationUrl, leaving.signal)
        for (;;) {
          if (exchange.view.kind === 'request') options.onRequest?.(exchange.view)
          const current = exchange
          const following = current.next(leaving.signal)
          following.catch(() => undefined)
          outcomes.push({ connectionId, ...(await current.accept()) })
          exchange = await following
        }
      }
      run().catch((error: Error) => outcomes.push({ connectionId, type: 'failed', error: error.message }))
      return { connectionId }
    },
    async next({ connectionId, timeoutMs = 60_000 }: { connectionId?: string; timeoutMs?: number } = {}) {
      for (const end = Date.now() + timeoutMs; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) {
        const at = outcomes.findIndex((o) => !connectionId || o.connectionId === connectionId)
        if (at >= 0) return outcomes.splice(at, 1)[0]
      }
      throw new Error(`nothing from the service after ${timeoutMs / 1000} s`)
    },
    async shutdown() {
      leaving.abort()
      await agent.shutdown()
      if (--open === 0) await (await mediator)?.shutdown()
    },
  }
}

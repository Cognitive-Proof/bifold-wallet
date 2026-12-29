// Cognitive-Proof/didcomm-mediator-durable-object, built in a checkout next to this repository (MEDIATOR_DIR), run in
// memory with a throwaway key. It enrolls wallets by single-use invitation and wants proof of every route: see
// modules/utopia-credentials/mediatorRoute.ts. Set up as in that repository's probe/run.mjs.
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { freePort } from './agents'

const dir = process.env.MEDIATOR_DIR ?? path.resolve(import.meta.dirname, '../../../../../mediator')

export async function startRouteProofMediator() {
  const { Miniflare } = createRequire(path.join(dir, 'package.json'))('miniflare')
  const url = `http://127.0.0.1:${await freePort()}/didcomm`
  const token = randomBytes(32).toString('hex')
  const key = generateKeyPairSync('x25519').privateKey.export({ format: 'jwk' })
  const dist = path.join(dir, 'dist')
  const wasm = readdirSync(dist).find((f) => f.endsWith('.wasm'))!
  const text = (value: string) => ({ type: 'text', value })
  const binding = (exportName: string) => ({ type: 'durable-object', worker: 'mediator', exportName })
  const sqlite = { type: 'durable-object', storage: 'sqlite' }
  const mf = new Miniflare({
    host: '127.0.0.1',
    port: Number(new URL(url).port),
    workers: [
      {
        config: {
          name: 'mediator',
          compatibilityDate: '2026-06-01',
          manifest: {
            mainModule: 'index.js',
            modulesRoot: dist,
            modules: {
              'index.js': { type: 'esm', contents: readFileSync(path.join(dist, 'index.js'), 'utf8') },
              [wasm]: { type: 'wasm', contents: readFileSync(path.join(dist, wasm)) },
            },
          },
          env: {
            MEDIATOR_KEY: text(JSON.stringify(key)),
            ADMIN_TOKEN: text(token),
            PUBLIC_URL: text(url),
            BOX: binding('Mailbox'),
            DIR: binding('Directory'),
          },
          exports: { Mailbox: sqlite, Directory: sqlite },
        },
      },
    ],
  })
  await mf.ready
  return {
    /** A single-use invitation URL, as `npm run invite` prints there. */
    async invitationUrl(): Promise<string> {
      const response = await fetch(new URL('/admin/invitations', url), {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ hours: 1, label: 'e2e' }),
      })
      if (response.status !== 201) throw new Error(`the mediator answered HTTP ${response.status}`)
      return ((await response.json()) as { url: string }).url
    },
    shutdown: () => mf.dispose() as Promise<void>,
  }
}

// The issuer's tails file service: keeps each tails file where Credo wrote it and serves it over HTTP, so
// the wallet downloads it the way Bifold does from a real tails server (BasicTailsFileService).
import { createReadStream } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { type AnonCredsRevocationRegistryDefinition, BasicTailsFileService } from '@credo-ts/anoncreds'
import type { AgentContext } from '@credo-ts/core'

export class ServedTailsFileService extends BasicTailsFileService {
  private files = new Map<string, string>()
  private server?: Server
  private baseUrl?: string

  public async start() {
    this.server = createServer((request, response) => {
      const path = this.files.get(decodeURIComponent(request.url?.replace('/tails/', '') ?? ''))
      if (!path) {
        response.writeHead(404).end()
        return
      }
      response.writeHead(200, { 'content-type': 'application/octet-stream' })
      createReadStream(path).pipe(response)
    })
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve))
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/tails`
  }

  public async stop() {
    await new Promise((resolve) => this.server?.close(resolve))
  }

  public async uploadTailsFile(
    _: AgentContext,
    { revocationRegistryDefinition }: { revocationRegistryDefinition: AnonCredsRevocationRegistryDefinition }
  ) {
    if (!this.baseUrl) throw new Error('Tails server not started')
    const { tailsHash, tailsLocation } = revocationRegistryDefinition.value
    this.files.set(tailsHash, tailsLocation)
    return { tailsFileUrl: `${this.baseUrl}/${encodeURIComponent(tailsHash)}` }
  }
}

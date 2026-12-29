// Open Wallet Tauri's agent, through its command line wallet `owt`: the same Rust crate (owt-holder) that is under the
// Tauri app. Commands go to its stdin; what it prints, and the events it reports, come back on stdout.
//
// Needs a build: in Open_Wallet_Tauri, `cargo build -p owt-holder --bin owt`. OWT_BIN names another binary.
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const OWT_BIN =
  process.env.OWT_BIN ??
  resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../Open_Wallet_Tauri/target/debug/owt')
export const owtBuilt = existsSync(OWT_BIN)

const WAIT_MS = 20_000

export type OwtEvent = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export class OpenWallet {
  private lines: string[] = []
  private readonly waiting = new Set<() => void>()
  private readonly timers = new Set<NodeJS.Timeout>()
  private commands: Promise<unknown> = Promise.resolve()

  private constructor(private readonly process: ChildProcessWithoutNullStreams) {
    let rest = ''
    process.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      const parts = (rest + chunk).split('\n')
      rest = parts.pop() ?? ''
      // The prompt is printed without a line end, before whatever comes next
      this.lines.push(...parts.map((line) => line.replace(/^(> )+/, '')))
      for (const wake of this.waiting) wake()
    })
    process.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (globalThis.process.env.OWT_LOG) globalThis.process.stderr.write(chunk)
    })
  }

  /** A new wallet in memory. `hosts` are did:web hosts on this machine, served over http; `mediator` is an invitation
   *  URL, without which the wallet listens on a port of its own. */
  public static async start(options: { hosts?: string[]; mediator?: string } = {}): Promise<OpenWallet> {
    const listen = options.mediator ? ['--no-listen', '--mediator', options.mediator] : ['--port', '0']
    const child = spawn(OWT_BIN, ['--memory', ...listen], {
      env: { ...process.env, OWT_HOSTS: (options.hosts ?? []).map((h) => `${h}=http://${h}`).join(',') },
    })
    const wallet = new OpenWallet(child)
    await wallet.line((l) => l.startsWith('type help'), 'owt to start')
    return wallet
  }

  /** The first line, past or future, that `match` takes. */
  private line(match: (line: string) => boolean, what: string, from = 0): Promise<string> {
    return new Promise((resolve, reject) => {
      const look = () => {
        const found = this.lines.slice(from).find(match)
        if (found === undefined) return
        done()
        resolve(found)
      }
      const timer = setTimeout(() => {
        done()
        reject(new Error(`Timed out waiting for ${what}. owt said:\n${this.lines.slice(-15).join('\n').slice(-4000)}`))
      }, WAIT_MS)
      this.timers.add(timer)
      const done = () => {
        clearTimeout(timer)
        this.timers.delete(timer)
        this.waiting.delete(look)
      }
      this.waiting.add(look)
      look()
    })
  }

  /** Runs a command and returns the lines it printed; throws what it reports as an error. */
  public run(command: string): Promise<string[]> {
    const run = this.commands.then(async () => {
      const from = this.lines.length
      // An unknown command answers at once, so its error marks the end of what the one before it printed
      const end = `end-${crypto.randomUUID()}`
      this.process.stdin.write(`${command}\n${end}\n`)
      await this.line((l) => l.includes(`unknown command ${end}`), `\`${command.slice(0, 60)}\` to finish`, from)
      const printed = this.lines.slice(from)
      const output = printed
        .slice(
          0,
          printed.findIndex((l) => l.includes(end))
        )
        .filter((l) => l && !l.startsWith('[event]'))
      const error = output.find((l) => l.startsWith('error: '))
      if (error) throw new Error(error.slice('error: '.length))
      return output
    })
    this.commands = run.catch(() => undefined)
    return run
  }

  /** The first event, past or future, that `match` takes. */
  public async event(match: (event: OwtEvent) => boolean, what: string): Promise<OwtEvent> {
    const parse = (line: string) => (line.startsWith('[event] ') ? (JSON.parse(line.slice(8)) as OwtEvent) : undefined)
    const line = await this.line((l) => {
      const event = parse(l)
      return event !== undefined && match(event)
    }, what)
    return parse(line) as OwtEvent
  }

  public stop() {
    // What nobody waits for any more, such as the loser of a race, must not keep the test process alive
    for (const timer of this.timers) clearTimeout(timer)
    this.process.kill()
  }
}

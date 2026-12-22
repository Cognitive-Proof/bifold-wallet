// A Credo module for selective-disclosure credentials from Utopia services over DIDComm v2: the wallet's store of
// them, and its manners with a mediator that wants route proofs. The formats are registered in getAgentModules.
import type { AgentContext, DependencyManager, Module } from '@credo-ts/core'

import type { HostMap } from './documents'
import { UtopiaSdVcFormatService, UtopiaSdVpFormatService } from './formats'
import { installRouteProofs } from './mediatorRoute'
import { UtopiaWallet } from './UtopiaWallet'

export class UtopiaCredentialsModule implements Module {
  private readonly wallets = new WeakMap<DependencyManager, UtopiaWallet>()
  public readonly credentialFormat = new UtopiaSdVcFormatService((context) => this.wallet(context))
  public readonly proofFormat = new UtopiaSdVpFormatService((context) => this.wallet(context))

  /** @param hosts published hosts served elsewhere, for tests */
  public constructor(private readonly options: { hosts?: HostMap } = {}) {}

  public register(dependencyManager: DependencyManager) {
    dependencyManager.registerInstance(UtopiaCredentialsModule, this)
  }

  public async initialize(agentContext: AgentContext) {
    installRouteProofs(agentContext)
  }

  public wallet(agentContext: AgentContext): UtopiaWallet {
    let wallet = this.wallets.get(agentContext.dependencyManager)
    if (!wallet) {
      wallet = new UtopiaWallet(agentContext, this.options.hosts)
      this.wallets.set(agentContext.dependencyManager, wallet)
    }
    return wallet
  }
}

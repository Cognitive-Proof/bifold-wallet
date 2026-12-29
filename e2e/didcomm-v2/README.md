# DIDComm v2 end-to-end tests

Phase 3 of the DIDComm v2 plan (`docs/didcomm-v2-plan.md` on the `plan/didcomm-v2` branch): Bifold's own agent code against a local mediator, issuer and verifier, over DIDComm v1 and v2. No phone, emulator or ledger is needed.

```bash
cd e2e/didcomm-v2
npm install
npm test
```

Set `CREDO_LOG=Debug` (or `Info`, `Warn`) to see the agents' logs.

## What runs

The wallet is built from Bifold's source, not a copy of it:

- `getAgentModules` and `createLinkSecretIfRequired` (`packages/core/src/utils/agent.ts`), with the transports `useBifoldAgentSetup` registers
- `connectFromInvitation` (`utils/invitations.ts`), as run on a scanned QR code
- `getConnectionName` and `removeConnection` (`utils/contacts.ts`)
- `createConnectionlessProofRequestInvitation` from `@bifold/verifier`

`register.mjs` makes that source load under Node:

- it compiles Bifold's TypeScript to ES modules
- it swaps the React Native packages for the Node shims in `shims/`
- it resolves every other package from this folder, so all agents share one copy of Credo, at the versions Bifold pins

One substitution: the wallet's AnonCreds registry. Bifold's Indy VDR registry asks a real ledger. Here a shared in-memory registry (`src/support/registry.ts`) hands out `did:indy:e2e:test` identifiers, the only Indy kind Credo 0.8 resolves. Revocation tails files are served over HTTP and downloaded by the wallet, as from a real tails server.

| Suite                | Setup                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| `didcomm-v2.test.ts` | `enableDidCommV2`; a Coordinate Mediation 1.0 + 2.0 mediator; a v1+v2 issuer and a v1-only issuer      |
| `mediators.test.ts`  | DIDComm v2 off with a v1 mediator; DIDComm v2 on behind a v1-only mediator; a known Credo mediator bug |
| `cawg-cert-enroll.test.ts` | Certificates from a running ca-example-cawg: codes, web enrollment, renewal and revocation    |
| `cawg-signoff.test.ts` | Sign-offs for a running did-com-o-tron, with a certificate from ca-example-cawg                      |
| `open-wallet-tauri.test.ts` | Open Wallet's `owt` command: contacts, and CAWG with one CA and one service for both wallets |

The last three are skipped when what they need isn't there: the CA at `CA_ORIGIN` (http://localhost:4011), did-com-o-tron on
port 8080, and `owt` in `../../../Open_Wallet_Tauri/target/debug`, or where `OWT_BIN` says.

## Findings

- **The inviter only learns of the wallet from its first message.** Out-of-band 2.0 has no handshake, so the inviter has to run with `autoCreateConnectionOnFirstMessage`, and the wallet has to send something. `connectFromInvitation` now sends a trust ping after a v2 invitation.
- **A v2 contact is named after the invitation's goal.** Out-of-band 2.0 invitations carry no label, so an issuer should put its name in `goal`.
- **DIDComm v2 needs a Coordinate Mediation 2.0 mediator.** Behind a 1.0 mediator, Credo refuses out-of-band 2.0 invitations. v1 contacts work through a 2.0 mediator.
- **A Credo 0.8 mediator can't serve both kinds of wallet yet.** Implicit pickup, which is Bifold's choice with a 1.0 mediator, needs `DirectDelivery`. With that strategy Credo drops a v2 forward for an offline wallet ("Could not decode data from base58 string"). `QueueAndLiveModeDelivery` serves v2 (Message Pickup 4.0) but not implicit pickup. The test for this is marked `todo`. Reported as [credo-ts#3414](https://github.com/digital-credential-frameworks/credo-ts/issues/3414).

## Not covered here

- iOS and Android builds, including `@animo-id/expo-secure-environment` 0.3
- Opening a wallet created by Bifold on Credo 0.7
- Non-Credo DIDComm v2 peers
- Bifold's screens: the tests make the Credo calls those screens make

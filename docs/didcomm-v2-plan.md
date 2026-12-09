# Plan: DIDComm v2 in Bifold, alongside v1

This fork adds DIDComm v2 to Bifold with `didcommVersions: ['v1', 'v2']`. It keeps DIDComm v1, because dropping it is more work, not less: existing contacts, the existing mediator and v1-only issuers keep working with no migration code. It keeps Indy ledger support, so AnonCreds credentials anchored on Indy networks still work. OpenID4VC flows don't use DIDComm and are unaffected.

As of 2026-12-08, every Credo package this needs is on npm under the `alpha` tag (`0.8.0-alpha-20261203095846`). The latest stable release is 0.7.5, which has no DIDComm v2.

## Why keep v1

| | v1 and v2 (this plan) | v2 only |
| --- | --- | --- |
| Existing DIDComm contacts | Keep working | Stop working; need code to hide or mark them and their records |
| Existing mediator | Keeps serving v1 contacts | Must be replaced before the app gets any message |
| Mediator migration on first launch | None | Remove the v1 mediation record, provision v2 |
| v1-only issuers and verifiers (ACA-Py, older Credo) | Still reachable | Unreachable |
| Credo test coverage | Dual-stack is what Credo's v2 tests run | No Credo test runs a v2-only agent |
| Extra code for v1 | None: Credo does it | None |

DIDComm v1 is different from the Aries v1 protocols. Credo 0.8 removes Issue Credential v1, Present Proof v1, the Legacy Indy formats and the `did:sov` prefix whatever `didcommVersions` says, so Phase 1 removes them from Bifold either way. Issuers that only speak Issue Credential v1 are lost in both plans; issuers on Issue Credential 2.0 over DIDComm v1 keep working in this plan.

## Phase 0: Infrastructure

1. Run a mediator for v2 contacts: a Credo 0.8 agent with `DidCommMediatorModule({ mediationProtocolVersions: ['v1', 'v2'], mediatorRoutingDid })` and Message Pickup 4.0. The `didcom-playground` mediator is a custom Node service, not Coordinate Mediation 2.0, so it can't serve v2 as it is.
2. Check whether one mediation record can carry both kinds of contact. Credo picks routing from the mediation record's protocol version (`DidCommMediationRecipientService`, `DidCommRoutingService.registerRecipientDidForV2Routing`). Test a v1 contact and a v2 contact through one v2 mediation record. If that fails, the wallet keeps its v1 mediator for v1 contacts and adds a v2 mediation record for v2 contacts (see Phase 2).
3. Run a v2 test issuer/verifier: a Credo 0.8 agent with `didcommVersions: ['v1', 'v2']`, the AnonCreds formats, and a schema and credential definition on an Indy test network (BCovrin Test or similar).
4. Decide whether to also fork `credo-ts`, to carry fixes before they land upstream. Recommended: fork only when the first blocking bug appears.

## Phase 1: Upgrade Credo (DIDComm v1 only, app builds and passes tests)

Goal: Bifold compiles and runs against Credo 0.8 alpha, with no behaviour change beyond what Credo removed.

| Change | Files |
| --- | --- |
| Bump all `@credo-ts/*` to `0.8.0-alpha-20261203095846` (dependencies and peerDependencies) | `packages/core/package.json`, `packages/react-hooks/package.json`, `packages/verifier/package.json`, `samples/app/package.json` |
| `@credo-ts/indy-vdr`: use `0.8.0-alpha-20261117134637` (last build from Credo main), then switch to the `credo-ts-ext` release once one is published | same |
| `@credo-ts/question-answer` → `@credo-ts/didcomm-question-answer` 0.8.0, or delete `QuestionAnswerProvider` if unused | `packages/react-hooks/src/QuestionAnswerProvider.tsx`, `AgentProvider.tsx`, `index.ts` |
| `@credo-ts/push-notifications` has no 0.8 build: leave it out until one exists (see open questions) | `packages/core/package.json`, `packages/core/src/utils/agent.ts` |
| Node 22 | `.nvmrc`, `.tool-versions`, `.github/workflows/*` |
| Remove `DidCommCredentialV1Protocol`, `DidCommProofV1Protocol`, `LegacyIndyDidCommCredentialFormatService`, `LegacyIndyDidCommProofFormatService`, `useDidSovPrefixWhereAllowed` (all removed from Credo) | `packages/core/src/utils/agent.ts` |
| Pass the AnonCreds Data Integrity link-secret binding through `linkSecretBinding` | `packages/core/src/utils/agent.ts` |
| Remove the `indy` proof and credential format fallbacks | `packages/core/src/utils/helpers.ts` (`hasIndy` branches, `?? format.request?.indy`), `utils/credential.ts`, `screens/CredentialOffer.tsx`, `screens/ProofRequest.tsx`, `screens/ProofChangeCredential.tsx` |
| Remove the `DidCommRequestPresentationV1Message` / `LegacyIndyProofRequest` path | `packages/verifier/src/utils/proof-request.ts`, `proof.ts`, `types/proof-reqeust-template.ts` |
| Make records from the removed Aries v1 protocols display read-only in history, rather than failing to load | history and detail screens under `packages/core/src/screens/` |
| Check `parseIndyCredentialDefinitionId` and `parseIndySchemaId` still export from the new location (moved to `indy-vdr`) | `packages/core/src/utils/cred-def.ts`, `utils/ledger.ts` |
| Update mocks and fixtures | `packages/core/__mocks__/@bifold/react-hooks.ts`, `packages/core/__tests__/**` (about 12 files) |

Done when: `yarn build`, `yarn lint` and `yarn test` pass, and the sample app starts on iOS and Android with an existing 0.7 wallet, keeping its contacts and mediator.

## Phase 2: Turn on v2

| Change | Files |
| --- | --- |
| `didcommVersions: ['v1', 'v2']` on `DidCommModule` | `packages/core/src/utils/agent.ts` |
| `mediationRecipient.mediationProtocolVersions: ['v1', 'v2']`; pickup strategy per the Phase 0 result (`PickUpV4LiveMode` for a v2 mediation record) | `packages/core/src/utils/agent.ts` |
| Mediator setup: provision a v2 mediation record from the v2 mediator's invitation (`provision` takes the v2 path on a v2 connection), and keep the v1 record if Phase 0 step 2 shows it's needed. Check the `aries.vc.mediate` goal-code test matches the v2 invitation | `packages/core/src/utils/mediatorhelpers.ts`, `hooks/useBifoldAgentSetup.ts` |
| Own invitations: `createInvitation` defaults to out-of-band 2.0 once v2 is on. Pass `didCommVersion: 'v1'` explicitly until v2 peers are the norm, then flip it | `packages/core/src/utils/helpers.ts` (`createConnectionInvitation`) |
| `connectFromInvitation`: skip the `receiveImplicitInvitation` path for v2 invitations (out-of-band 2.0 has no handshake); keep it for v1 | `packages/core/src/utils/helpers.ts` |
| Fix the `_oob` comment in `processBetaUrlIfRequired`: `_oob` is the standard v2 query parameter | `packages/core/src/utils/helpers.ts` |
| Contact names: a v2 invitation has no `label` or `imageUrl`, and Credo stores its `goal` as `theirLabel`. For v2 contacts show alias, else goal, else a short DID, and let the user rename | `packages/core/src/utils/helpers.ts` (`getConnectionName`), `components/listItems/ContactListItem.tsx`, `screens/ContactDetails.tsx` |
| Contact delete: for a v2 contact, send a v2 hangup before `connections.deleteById` | `packages/core/src/screens/ContactDetails.tsx` |
| Connection screen: v2 connections are created already `Completed` with handshake `None`; make sure nothing waits on handshake events | `packages/core/src/screens/Connection.tsx`, `components/misc/QRScanner.tsx`, `screens/ListContacts.tsx` |
| Verifier: keep `createLegacyConnectionlessInvitation` for v1; add `oob.createInvitation({ didCommVersion: 'v2', messages: [request] })` when the verifier targets v2 | `packages/verifier/src/utils/proof-request.ts` |
| Make the v2 switch a Bifold config option, so wallets built on the fork can ship with it off | `packages/core/src/utils/agent.ts`, container config |

Done when: the app scans a v2 invitation from the Phase 0 issuer, gets an Indy-anchored AnonCreds credential, answers a proof request and chats, through the mediator with the app in the background, while an existing v1 contact still works.

## Phase 3: Test

| Scenario | Pass condition |
| --- | --- |
| Upgrade from a 0.7 wallet | App opens; contacts, credentials and history load; v1 chat and proofs work |
| v2 issuer invitation (`did:peer:4`, `_oob` URL and QR) | Contact appears named; no stuck connecting screen |
| AnonCreds credential with Indy schema and cred def, over v2 | Offer shows attributes; credential stored; details screen resolves names from the ledger |
| Proof request with predicates and revocation, over v2 | Matching credential found; proof verified |
| Mixed contacts in one session | One v1 and one v2 issuer both work; the wallet's own QR stays readable by the v1 peer |
| Connectionless proof from the Bifold verifier package | Works with both the v1 and v2 invitation |
| Background delivery | Messages from v1 and v2 contacts sent while the app is closed arrive on next open |
| Delete a v2 contact | Peer receives hangup; mediator keylist entry removed |
| Non-Credo v2 peer (if any in scope) | Out-of-band 2.0, did:peer and authcrypt interoperate |

## Size

Phase 1 is about 12 production files and 150 to 250 changed lines, mostly deletions. Phase 2 is about 8 files and 100 to 200 lines, most of it in mediator setup and contact naming. Tests and fixtures are about 12 files. The codebase is about 48,000 lines of TypeScript, tests excluded.

## Keeping up with upstream

- Rebase on `upstream/main` (`digital-credential-frameworks/bifold-wallet`) regularly. Most conflicts will be in `agent.ts`, `helpers.ts` and `package.json`.
- Move from the Credo `alpha` tag to the 0.8.0 release when it ships, and to the `credo-ts-ext` build of `indy-vdr`.
- Offer Phase 1 and Phase 2 upstream as PRs: Bifold needs the upgrade regardless, and dual-stack v2 behind a config option is upstreamable.

## Open questions

- Does one v2 mediation record carry v1 contacts too, or does the wallet need two mediators (Phase 0 step 2)?
- When should the wallet's own QR code switch to out-of-band 2.0?
- Push notifications: wait for a `@credo-ts/push-notifications` build against Credo 0.8, or drop them?
- Who hosts the v2 mediator, and where?
- Keep the Question Answer feature or delete it?

## Sources

- Credo `main` on 2026-12-08: `packages/didcomm/src/DidCommModuleConfig.ts`, `modules/routing/`, `modules/oob/DidCommOutOfBandApi.ts`, `modules/basic-messages/DidCommBasicMessagesModuleConfig.ts`, `.changeset/`, and `modules/routing/__tests__/mediation-pickup-v2-v4.e2e.test.ts`
- npm dist-tags for `@credo-ts/*` on 2026-12-08
- [credo-ts-ext](https://github.com/digital-credential-frameworks/credo-ts-ext) `packages/indy-vdr`

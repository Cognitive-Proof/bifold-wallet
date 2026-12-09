---
'@bifold/core': minor
'@bifold/react-hooks': minor
'@bifold/oca': minor
'@bifold/verifier': minor
'@bifold/remote-logs': patch
---

Upgrade Credo to 0.8 (`0.8.0-alpha-20261203095846`; `@credo-ts/indy-vdr` `0.8.0-alpha-20261117134637`).

Credo 0.8 removes these, so Bifold does too:

- Issue Credential v1 and Present Proof v1, and the Legacy Indy (`hlindy/*`) credential and proof formats. Credentials and proofs use Issue Credential 2.0 and Present Proof 2.0 with the AnonCreds, Data Integrity and DIF Presentation Exchange formats.
- Unqualified (legacy) Indy identifiers. Credo resolves and matches only `did:indy` schema and credential definition ids.
- The legacy `did:sov` message type prefix (`useDidSovPrefixWhereAllowed`).
- `@credo-ts/question-answer`, with the `useQuestionAnswer`, `useQuestionAnswerByConnectionId` and `useQuestionAnswerById` hooks of `@bifold/react-hooks`. The module was never registered by Bifold's agent.
- `@credo-ts/push-notifications`, which has no Credo 0.8 build. It wasn't used by Bifold's agent.

Other changes:

- Keys in the `secureEnvironment` KMS backend are created without user authentication and in the trusted execution environment, as before. Credo 0.8 takes these as per-key `backendOptions` and needs `@animo-id/expo-secure-environment` 0.3, so the patches for `@credo-ts/react-native` 0.7.0 and `@animo-id/expo-secure-environment` 0.1.5 are dropped.
- `@bifold/core` resolves TypeScript modules with `moduleResolution: "bundler"`, for Credo's subpath exports (`@credo-ts/anoncreds/didcomm`, `@credo-ts/indy-vdr/anoncreds`, `@credo-ts/webvh/anoncreds`).
- `findProofRequestMessage` of `@bifold/verifier` returns the AnonCreds proof request of a Present Proof 2.0 exchange.
- Node.js 22 or later is required.

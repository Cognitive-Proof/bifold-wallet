---
'@bifold/core': minor
---

Receive and show Utopia credentials: W3C credentials with selective disclosure (`ecdsa-sd-2023`), over DIDComm v2. Part of `enableDidCommV2`.

- An invitation with goal code `issue-vc` or `request-proof` opens the new `UtopiaExchange` screen. It shows every claim offered, or the exact values that would be disclosed, before the person answers. Leaving it declines. Credentials in other formats go to the usual screens.
- The credentials are in the credential list, with their picture, and can be opened and removed there.
- A credential its issuer has revoked is marked in the list and in its details, and used only if there is no other. The wallet reads the issuer's signed Bitstring Status List when a credential is shown, which doesn't tell the issuer which credential it is about.
- `getAgentModules` registers `UtopiaCredentialsModule`: the attachment formats, the storage, and a holder `did:key` in the wallet's key store. The holder DID is the same towards every service.
- The signature libraries need `crypto.subtle`, which Hermes lacks: `webcrypto.ts` supplies the few calls they make, with `@noble`. **Apps must add the new `@digitalbazaar/*`, `@noble/*`, `jsonld-signatures` and `pako` dependencies of `@bifold/core` to their own `package.json`** if their Metro configuration resolves dependencies from the app, as the sample app's does.
- Configure Mediator accepts invitations from a Cognitive-Proof mediator (goal code `request-mediate`): the wallet enrolls, proves its routes and polls over HTTPS.

---
'@bifold/core': minor
---

Get CAWG signing certificates and answer CAWG Sign-off requests over DIDComm v2, at draft revision 3 of both protocols. Part of `enableDidCommV2`.

- An invitation from a certificate authority opens the new `CawgCertEnroll` screen. The person approves a CA the wallet doesn't know, and confirms that the emailed code names the same CA and key fingerprint, before the wallet sends the code. The certificate has to lead to one of the roots in the new `cawgAcceptedRoots` config option; without any, the wallet can't enroll.
- A sign-off invitation opens the new `CawgSignoff` screen: sign a content credential, let an agent sign, accept to sign for someone else, or sign under such a delegation. The request is shown in full before the person approves.
- A delegation to a remote agent stays pending until that agent accepts it, and nobody can sign under it before then.
- Settings lists the person's delegations, which can be revoked there, and the assets the wallet signed.
- The protocols come from `@cognitive-proof/credo-cawg`, a private package on GitHub Packages: **installing `@bifold/core` needs a GitHub token with `read:packages`**. **Apps must add it to their own `package.json`** if their Metro configuration resolves dependencies from the app, as the sample app's does.
- Certificate authorities and requesters must speak draft revision 3. `identify`, `cosign` and ZCAP delegation requests are refused.

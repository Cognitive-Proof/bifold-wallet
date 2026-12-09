---
'@bifold/core': patch
---

Fixes found by the DIDComm v2 end-to-end tests (`e2e/didcomm-v2`):

- `connectFromInvitation` sends a trust ping after an out-of-band 2.0 invitation. There's no handshake, so the inviter makes its connection only when the wallet's first message arrives.
- Switching mediators no longer fails: `receiveInvitation` needs its config argument in Credo 0.8.
- `connectFromInvitation`, `getConnectionName`, `shortenDid` and `removeConnection` moved to `utils/invitations.ts` and `utils/contacts.ts`, which have no React Native imports. `utils/helpers` still exports them.
- The `enableDidCommV2` documentation says a DIDComm v2 contact needs a Coordinate Mediation 2.0 mediator.

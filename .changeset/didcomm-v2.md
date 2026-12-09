---
'@bifold/core': minor
---

Add DIDComm v2, next to DIDComm v1, behind the `enableDidCommV2` config option (default `false`).

With it on, the agent speaks DIDComm v1 and v2: it accepts out-of-band 2.0 invitations (`_oob`), makes DIDComm v2 connections and uses Coordinate Mediation 2.0, with Message Pickup 4.0, when the mediator offers it. Existing v1 contacts and a v1 mediator keep working. The wallet's own invitations stay DIDComm v1.

- `getAgentModules` takes `enableDidCommV2`.
- `getConnectionName` names a DIDComm v2 contact by its alias, then the invitation goal, then a shortened DID (`shortenDid`).
- `removeConnection` hangs up a DIDComm v2 contact before it is deleted, so the peer learns it's gone. The contact details screen uses it.

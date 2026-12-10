---
'@bifold/core': minor
'@bifold/react-hooks': patch
---

DIDComm v2 as a developer setting, and mediator fixes:

- Developer options has a "DIDComm v2 (applies after restart)" toggle. Until it is set, the app follows `enableDidCommV2`.
- With DIDComm v2 off, a wallet whose mediator is a Coordinate Mediation 2.0 one uses the first of its v1 mediators instead, or none. The saved selection is kept, so turning v2 back on uses it again.
- Switching mediators in Configure Mediator connects as Credo provisions its own mediator (a label and routing of its own), replaces a mediator connection an earlier attempt left incomplete, and switches only once the new mediator is ready. Before, a failed switch left the wallet with no mediator, and the agent then failed to start. `setMediationToDefault` returns whether the mediator became the default.
- `@bifold/react-hooks`: the record providers apply each event to the latest state. A record updated right after it was saved (a new connection, credential or proof exchange) no longer disappears until the app restarts.

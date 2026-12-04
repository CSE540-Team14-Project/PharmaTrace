# Design notes

## Decisions
1. **Regulator is admin of all roles.** Only the Regulator grants Manufacturer, Distributor, Pharmacy and Oracle accounts.
2. **Module wiring is one-time.** `BatchRegistry.setModules()` can be called once, so no one can swap the monitor or compliance contract later.
3. **Recall beats compromise.** A recalled batch can never go back to `Compromised`. Both freeze custody.
4. **Consumer check is a view call.** `verifyForConsumer()` costs no gas and needs no wallet.
5. **"Safe" means:** approved, not compromised, not recalled, not expired.
6. **Two-step custody.** The holder ships, the named recipient accepts. A batch can never be pushed onto an unwilling party, and the trail records both steps.
7. **Hashes on-chain, documents off-chain.** Certificates and full sensor payloads stay off-chain; their keccak256 hashes are anchored on-chain so anyone can detect tampering.
8. **Custom errors everywhere.** Cheaper than revert strings and decodable by name in the frontend.
9. **One lot number per manufacturer.** `keccak256(manufacturer, lot)` is recorded at registration, so a copied label cannot be registered a second time.

## Resolved during implementation
- **Recipient declines a shipment?** Not modelled as a status. The shipment simply stays pending; a forced state (breach or recall) cancels it.
- **Approving a compromised batch?** Rejected (`NotApprovable`), since the record would be misleading.
- **Dispensed batch, late out-of-range reading?** Ignored for status: the package is already with the patient. A Regulator recall still applies, so patients can be warned.
- **Future-dated readings?** Rejected beyond a 5-minute clock skew (`InvalidTimestamp`).

## Known limits and future work
- **Trusted oracle.** The sensor is trusted through the Oracle role. Signed sensor payloads (device keys) or several independent oracles would remove that trust.
- **Physical-to-digital link.** A fake QR code on a fake box is out of scope; duplicate-lot protection only stops the same lot being registered twice on-chain.
- **One transaction per reading.** About 82,500 gas each. Batching many readings per transaction, or posting only a Merkle root of readings, would cut cost for high-frequency sensors.
- **False breaches.** There is no Regulator "un-flag" after review; a compromised batch stays compromised.
- **Public data.** Drug names, lots and custody addresses are readable by anyone on a public chain. A permissioned chain or encrypted fields would be needed for commercially sensitive data.

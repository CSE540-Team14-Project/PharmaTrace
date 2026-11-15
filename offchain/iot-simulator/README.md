# IoT sensor simulator
Node.js script that plays the **Oracle** role. Owner: Deep.

For each reading it:
1. Builds a full sensor payload (temperature, humidity, GPS, timestamp) and saves it to `payloads/` (off-chain).
2. Hashes the payload with keccak256.
3. Calls `ColdChainMonitor.recordReading(batchId, temperature, timestamp, payloadHash)`.

If a reading is outside the batch's safe range, the contract emits `BreachDetected` and the batch becomes `Compromised`.

```bash
npm run simulate -- --batch 1                     # 5 normal readings (~5 C)
npm run simulate -- --batch 2 --mode breach       # last readings climb past 8 C
# options: --count 5 --interval 1500 --sensor SIM-TRUCK-07 --rpc http://127.0.0.1:8545
```

Needs `deployment.json` (from `npm run deploy:local`) and a batch whose range was set with `setTempRange`.
On Amoy, put `ORACLE_PRIVATE_KEY` in `.env` and pass `--rpc $AMOY_RPC_URL`.

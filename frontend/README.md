# Frontend (dApp)
Plain HTML + ES modules + ethers.js v6, no build step. Owner: Aarya.

```bash
npm run frontend     # http://localhost:5173
```

| Page | Who | What it does |
|---|---|---|
| `index.html` | Manufacturer, Distributor, Pharmacy, Regulator, Oracle | Pick a role, see only that role's actions, sign transactions; batch table, custody trail, temperature chart, live audit log of contract events |
| `verify.html?batch=N` | Consumer | Read-only `verifyForConsumer()` verdict with reasons, journey and temperature history; QR code for the package. No wallet. |

Locally the dashboard signs with the Hardhat node's unlocked accounts (one per role, set by `scripts/deploy.js`). **Connect MetaMask** also works: add network `http://127.0.0.1:8545` (chain 31337) and import a Hardhat test key.
"Allow invalid choices" lists every batch in every form, so you can watch the contracts reject actions (e.g. `NotAuthorized`, `BadStatus`).

Files: `common.js` (deployment loading, error decoding, chart), `dashboard.js`, `verify.js`, `style.css`, `server.js` (static server that only serves this folder plus `deployment.json` and the ethers bundle).

# PharmaTrace

**A blockchain-based cold chain provenance system for medicines**
CSE 540 Engineering Blockchain Applications, Fall B 2026 · Team 14

> Status: **Final submission (Dec 4, 2026).** Four contracts with role-based access, input validation and custom errors; 52 tests with 100% line coverage; a role dashboard, a public consumer verification page, an IoT oracle simulator and certificate hashing, all working end to end.

## Project status

| | Item |
|---|---|
| ✅ Done | 4 contracts + interfaces: roles, batch registry with two-step custody, cold-chain monitor with automatic breach flag, regulator approve/recall, consumer check |
| ✅ Done | Input validation and typed custom errors on every write (empty fields, past expiry, zero hashes, duplicate lots, self-shipping, future-dated readings, double approval/recall) |
| ✅ Done | 52 Hardhat tests, 100% line and function coverage, 91.9% branch coverage ([details](#testing-coverage-and-gas)) |
| ✅ Done | Gas report for every function and deployment ([`docs/gas-report.txt`](docs/gas-report.txt)) |
| ✅ Done | Dashboard (`frontend/index.html`): per-role actions as signed transactions, custody trail, temperature chart, live audit log |
| ✅ Done | Consumer page (`frontend/verify.html`): no-wallet verdict with reasons and QR code |
| ✅ Done | IoT simulator (Oracle) with normal/breach modes, payload hash anchored on-chain |
| ✅ Done | Certificate hashing + tamper check (`offchain/ipfs-service`) |
| ✅ Done | Scripts to deploy and run the full demo on Polygon Amoy (`npm run deploy:amoy`, `npm run demo:amoy`) |
| ⚠️ Limited | Pinata pinning is implemented but needs a team `PINATA_JWT`; without it the file is hashed only |
| ⏭️ Future | Batched readings, regulator review of false breaches, signed sensor data, mainnet deployment |

---

## 1. Description

A medicine travels from manufacturer to distributor to pharmacy to patient. Each company keeps private records, so nobody can show the full history of a package. Counterfeits slip in, and shipments that left their safe temperature can still be sold.

PharmaTrace puts every custody transfer and temperature reading of a drug batch on a shared ledger (Polygon Amoy testnet). Smart contracts enforce the rules:

- Only the **current holder** can hand a batch on, and the **named recipient** must accept it.
- An **out-of-range temperature** reading flags the batch as `Compromised` automatically.
- A **regulator** can approve or recall a batch. A recall freezes it.
- **Anyone** can scan a QR code and see if a batch is safe, with no wallet needed.

Certificates and sensor payloads stay **off-chain** (IPFS via Pinata). Only their hashes go on-chain, for privacy and low gas cost.

## 2. Architecture

```mermaid
flowchart LR
  subgraph Off-chain
    UI[Web dApp + ethers.js<br/>role dashboard, QR page]
    IOT[Node.js IoT simulator<br/>Oracle wallet]
    IPFS[(IPFS / Pinata<br/>certificates, documents)]
  end
  subgraph "On-chain (Polygon Amoy)"
    RM[RoleManager]
    BR[BatchRegistry]
    CM[ColdChainMonitor]
    CR[ComplianceRegistry]
  end
  UI -- transactions / reads --> BR
  UI -- reads --> CR
  IOT -- readings --> CM
  UI -- upload files --> IPFS
  IPFS -. hash + CID .-> BR
  CM -- markCompromised --> BR
  CR -- markRecalled --> BR
  BR & CM & CR -- hasRole --> RM
```

### Contracts

| Contract | Owner | Purpose |
|---|---|---|
| `RoleManager` | Yadnesh | OpenZeppelin `AccessControl`. Roles: Manufacturer, Distributor, Pharmacy, Regulator, Oracle. Regulator administers all roles. |
| `BatchRegistry` | Shreeraj | Unique batch ID, owner, lifecycle status, two-step custody transfer, custody trail. |
| `ColdChainMonitor` | Deep | Per-batch safe range, Oracle readings, automatic breach detection. |
| `ComplianceRegistry` | Tanay | Regulator approve / recall, plus `verifyForConsumer()` for the QR page. |

Interfaces live in [`contracts/interfaces/`](contracts/interfaces). Other contracts depend on interfaces only.

### Batch lifecycle

```mermaid
stateDiagram-v2
  [*] --> Created: registerBatch (Manufacturer)
  Created --> Shipped: shipBatch (holder)
  Shipped --> Received: acceptCustody (recipient)
  Received --> Stored: logStorage (holder)
  Received --> Shipped: shipBatch (holder)
  Stored --> Shipped: shipBatch (holder)
  Received --> Dispensed: markDispensed (Pharmacy)
  Stored --> Dispensed: markDispensed (Pharmacy)
  Created --> Compromised: out-of-range reading
  Shipped --> Compromised: out-of-range reading
  Received --> Compromised: out-of-range reading
  Stored --> Compromised: out-of-range reading
  Created --> Recalled: Regulator recall
  Shipped --> Recalled: Regulator recall
  Received --> Recalled: Regulator recall
  Stored --> Recalled: Regulator recall
  Compromised --> Recalled: Regulator recall
```

`Dispensed`, `Compromised` and `Recalled` freeze the batch: no more custody moves.

### Who can do what

| Stakeholder | Writes (transactions) | Reads |
|---|---|---|
| Manufacturer | `registerBatch`, `attachCertificate`, `setTempRange`, `shipBatch` | All records |
| Distributor | `acceptCustody`, `logStorage`, `shipBatch` | All records |
| Pharmacy | `acceptCustody`, `logStorage`, `markDispensed` | All records |
| Regulator | grant/revoke roles, `approveBatch`, `recallBatch`, `setModules` | All records, audit log |
| IoT Oracle | `recordReading` | None |
| Consumer | none | `verifyForConsumer`, batch history by QR |

### Function signatures (summary)

```solidity
// BatchRegistry
registerBatch(string drugName, string lotNumber, uint64 expiryDate, bytes32 certificateHash, string ipfsCid) returns (uint256)
attachCertificate(uint256 batchId, bytes32 certificateHash, string ipfsCid)
shipBatch(uint256 batchId, address to)
acceptCustody(uint256 batchId)
logStorage(uint256 batchId, string location)
markDispensed(uint256 batchId)
markCompromised(uint256 batchId)      // ColdChainMonitor only
markRecalled(uint256 batchId)         // ComplianceRegistry only
getBatch(uint256) / getCustodyTrail(uint256) / batchCount()

// ColdChainMonitor  (temperatures are int16 tenths of a degree C: 20 = 2.0 C)
setTempRange(uint256 batchId, int16 minTemp, int16 maxTemp)
recordReading(uint256 batchId, int16 temperature, uint64 timestamp, bytes32 payloadHash)
getTempRange / getReadingCount / getReading / hasBreach

// ComplianceRegistry
approveBatch(uint256 batchId, bytes32 reportHash)
recallBatch(uint256 batchId, string reason, bytes32 reportHash)
verifyForConsumer(uint256 batchId) returns (bool exists, bool safe, uint8 status)
```

Every state change emits an event for auditing (`BatchRegistered`, `BatchShipped`, `CustodyAccepted`, `BreachDetected`, `BatchRecalled`, `StatusForced`, `ModulesSet`, ...).

### Validation and errors

Every failure is a named custom error, which costs less gas than a revert string and lets the dashboard show the reason.

| Contract | Error | When |
|---|---|---|
| all | `NotAuthorized` | caller lacks the role, is not the holder / named recipient / batch manufacturer, or is not the wired module |
| `BatchRegistry` | `UnknownBatch` | batch id does not exist |
| | `BadStatus(status)` | action not allowed in the current state (e.g. ship a `Compromised` batch) |
| | `BadRecipient` | recipient is not a Distributor/Pharmacy, or is the sender |
| | `EmptyField`, `InvalidExpiry`, `InvalidCertificate` | empty drug/lot/location, expiry not in the future, zero certificate hash |
| | `DuplicateLot` | same manufacturer registers the same lot number twice |
| | `AlreadyWired`, `ZeroAddress` | `setModules` called twice or with a zero address |
| `ColdChainMonitor` | `InvalidRange`, `RangeAlreadySet`, `RangeNotSet` | min >= max, range set twice, reading before a range exists |
| | `InvalidTimestamp` | reading stamped 0 or more than 5 minutes ahead of the block |
| `ComplianceRegistry` | `AlreadyApproved`, `AlreadyRecalled`, `NotApprovable(status)`, `EmptyReason` | double approval/recall, approving a compromised batch, recall without a reason |
| `RoleManager` | `ZeroAddress`, `AccessControlUnauthorizedAccount` | zero regulator at deploy, non-admin granting roles |

## 3. Dependencies and setup

| Tool | Version |
|---|---|
| Node.js | 18 or newer |
| Hardhat + toolbox | ^2.22 / ^5 |
| OpenZeppelin Contracts | ^5.0.2 |
| Solidity | 0.8.24 |
| MetaMask | optional (local demo uses Hardhat accounts) |
| Pinata account | optional, for IPFS pinning |

```bash
git clone https://github.com/CSE540-Team14-Project/PharmaTrace
cd PharmaTrace
npm install
cp .env.example .env        # only needed for Amoy
npx hardhat compile
npm test                    # 52 tests
npm run coverage            # solidity-coverage report
npm run gas                 # writes docs/gas-report.txt
```

## 4. How to use / deploy

**Local**

```bash
npx hardhat node                                  # terminal 1
npm run deploy:local                              # terminal 2, prints 4 addresses
```

**Polygon Amoy testnet** (chain id 80002)

1. Create a new MetaMask wallet used only for testing and get about 0.35 test POL from a faucet (e.g. [QuickNode](https://faucet.quicknode.com/polygon/amoy) or [Alchemy](https://www.alchemy.com/faucets/polygon-amoy)).
2. In `.env` set `AMOY_RPC_URL=https://rpc-amoy.polygon.technology` and `DEPLOYER_PRIVATE_KEY=0x...` (git-ignored).
3. Deploy and run the demo on the testnet:

```bash
npm run deploy:amoy     # deploys, wires, grants roles, funds role wallets, writes deployments/amoy.json
npm run demo:amoy       # runs the 4 demo scenes on Amoy, writes deployments/amoy-demo.json (tx hashes)
```

`scripts/deploy.js` deploys `RoleManager` → `BatchRegistry` → `ColdChainMonitor` → `ComplianceRegistry`, then calls `setModules()` once to link them. The deployer becomes the first Regulator. On Amoy the other four roles use wallets derived from the deployer key (`scripts/accounts.js`), because custody needs distinct accounts. The consumer page works against Amoy read-only; dashboard transactions on Amoy are signed with MetaMask.

### Run the full demo locally (4 terminals)

```bash
npx hardhat node                                   # 1. local chain
npm run deploy:local                               # 2. deploy + grant roles, writes deployment.json
npm run demo                                       # 2. narrated scenes (DEMO_PAUSE=1 to step)
npm run frontend                                   # 3. http://localhost:5173  (consumer page: /verify.html?batch=1)
npm run simulate -- --batch 2 --mode breach        # 4. IoT sensor posting readings
node offchain/ipfs-service/upload.js offchain/ipfs-service/samples/insulin-coa.txt   # certificate hash
```

Re-running `npm run deploy:local` starts with fresh contracts; reload the dashboard after it.

## Testing, coverage and gas

52 tests in `test/` (one file per contract plus an end-to-end flow), sharing a fixture that deploys and wires all contracts. They cover every custom error, every event, boundary temperatures (exactly min and max are safe), clock skew, duplicate lots, recall vs. breach precedence, expiry, and custody edge cases.

| Contract | Statements | Branches | Functions | Lines |
|---|---|---|---|---|
| BatchRegistry | 98.2% | 87.8% | 100% | 100% |
| ColdChainMonitor | 100% | 100% | 100% | 100% |
| ComplianceRegistry | 100% | 100% | 100% | 100% |
| RoleManager | 100% | 100% | 100% | 100% |
| **All** | **99.1%** | **91.9%** | **100%** | **100%** |

Gas (Solidity 0.8.24, optimizer 200 runs), from `npm run gas`:

| Action | Gas |
|---|---|
| Deploy all 4 contracts + wiring + 4 role grants | 4,867,547 |
| `registerBatch` | ~290,900 |
| `setTempRange` | ~71,700 |
| `approveBatch` | ~122,100 |
| `shipBatch` / `acceptCustody` | ~91,400 / 86,200 |
| `logStorage` / `markDispensed` | ~85,100 / 89,400 |
| `recordReading` (normal, after the first) | ~82,500 |
| `recordReading` (breach, flags batch) | ~191,500 |
| `recallBatch` | ~154,000 to 205,000 |
| `verifyForConsumer` | 0 (view call) |

A full happy-path life cycle (register, range, approve, two hand-offs, storage, three readings, dispense) costs about 1.3M gas.

**Demo flow**

1. Regulator grants roles to Manufacturer, Distributor, Pharmacy and Oracle wallets.
2. Manufacturer registers a batch and sets its safe range (2.0 to 8.0 C).
3. Regulator approves the batch.
4. Manufacturer ships → Distributor accepts and logs storage → ships → Pharmacy accepts.
5. Oracle posts normal readings, then one out-of-range reading → batch becomes `Compromised`.
6. Consumer scans QR → page shows **unsafe**.

## 5. Repository layout

```
contracts/
  RoleManager.sol  BatchRegistry.sol  ColdChainMonitor.sol  ComplianceRegistry.sol
  interfaces/      IRoleManager.sol  IBatchRegistry.sol  IColdChainMonitor.sol  IComplianceRegistry.sol
scripts/deploy.js          deploy + wiring + demo roles, writes deployment.json
scripts/demo.js            narrated stakeholder demo
scripts/accounts.js        one signer per role (local accounts or derived testnet wallets)
test/                      52 tests: one file per contract + end-to-end flow, shared fixture
docs/gas-report.txt        gas per function and deployment
deployments/               public testnet addresses and demo transaction hashes
frontend/                  dashboard + consumer page (HTML, ethers.js, no build)
offchain/iot-simulator/    Oracle sensor simulator
offchain/ipfs-service/     certificate hash, tamper check, Pinata pinning
docs/design-notes.md       design decisions, resolved questions and known limits
```

## 6. Design decisions (short)

- **Two-step custody** (ship, then accept) so a batch can never be pushed onto an unwilling party.
- **Roles in one contract**, so access rules are not copied across contracts.
- **Interfaces first**: contracts talk through `I*` interfaces, so team members can work in parallel.
- **Integers for temperature** (tenths of a degree), because Solidity has no floats.
- **Hashes on-chain, files on IPFS**, for privacy and gas.
- **Polygon Amoy**: EVM compatible, low fees for frequent readings, and publicly readable for consumers.

## 7. Roadmap

| Date | Milestone |
|---|---|
| Nov 1 | Draft contract design ✅ |
| Nov 15 | Interim demo: full flow end to end ✅ |
| Dec 4 | Hardened contracts, 52 tests, gas report, IEEE report, final recording ✅ |

## 8. Team 14

Every member owns a blockchain development task.

| Member | Development task |
|---|---|
| Shreeraj Vijay Bhamare | `BatchRegistry` contract: custody state machine, two-step transfer, module wiring; demo script |
| Aarya Umesh Bhutkar | dApp contract integration: ethers.js/MetaMask signing, role dashboard, consumer `verifyForConsumer` page |
| Deep Nayak | `ColdChainMonitor` contract + IoT Oracle simulator and also added IPFS certificate hashing |
| Tanay Amit Parikh | `ComplianceRegistry` contract + Hardhat test suite, access-control and security checks |
| Yadnesh Surendra Deshpande | `RoleManager` contract + deployment scripts, Polygon Amoy deployment and gas analysis |

### Contribution: Tanay Amit Parikh — `ComplianceRegistry`, test suite, access control

**`ComplianceRegistry` contract** ([`contracts/ComplianceRegistry.sol`](contracts/ComplianceRegistry.sol))

This is the regulator layer and the public safety check behind the QR page.

- `approveBatch(batchId, reportHash)`: only the Regulator can call it. It records the approval with the hash of the inspection report on IPFS and emits `BatchApproved`. It rejects unknown batches, a second approval, a batch that is already recalled, and a batch that is already `Compromised`.
- `recallBatch(batchId, reason, reportHash)`: only the Regulator can call it, and a reason is required. A recall is permanent. It clears any approval and calls `BatchRegistry.markRecalled()`, which freezes the batch. It emits `BatchRecalled`.
- `verifyForConsumer(batchId)`: a free `view` call, so no wallet or gas is needed. A batch is **safe** only if it is approved, not recalled, not `Compromised` and not expired. An unknown id returns `exists = false` and does not revert, so the consumer page can show "not found" for a bad QR code.
- Typed custom errors: `NotAuthorized`, `AlreadyApproved`, `AlreadyRecalled`, `NotApprovable(status)` and `EmptyReason`.

Design choices:

- **No approval for a compromised batch.** The consumer check would show it as unsafe anyway, and an approval on record would be misleading.
- **A recall works after a batch is dispensed.** Medicine that is already with patients is exactly when a warning matters.
- **Recall wins over approval.** A recalled batch can never be approved again, and `verifyForConsumer` checks every unsafe condition, not just one.

**Hardhat test suite** ([`test/`](test/))

- The suite uses a shared fixture ([`test/fixture.js`](test/fixture.js)). It deploys and wires all four contracts, grants one wallet per role, and has helpers (`register`, `registerWithRange`, `toDistributor`, and others). `loadFixture` snapshots the chain, so each test starts from the same clean state without redeploying.
- There is one test file per contract plus an end-to-end flow test (`flow.test.js`). Together they test every custom error and event, the temperature boundaries, expiry, and recall versus breach precedence.
- `ComplianceRegistry` has 100% statement, branch, function and line coverage.

**Access-control and security checks**

- Every write function is role-gated, and the tests prove that each one reverts for the wrong caller. Only a Manufacturer can register a batch. Only the current holder can ship it, and only the named recipient can accept it. Only the Oracle can post readings, and only the Regulator can grant roles, approve or recall.
- The tests also check the rules for each batch state: a recalled batch is frozen, a late breach reading does not change a dispensed batch, and duplicate lots, self-shipping, and zero or empty inputs are rejected.

## License

MIT

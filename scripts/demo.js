// Narrated end-to-end demo for the interim presentation.
// Each step is a real transaction sent by the stakeholder's own account, and the
// script prints who acted, gas used, and the events the contracts emitted.
//
//   npx hardhat node                      # terminal 1
//   npm run deploy:local                  # terminal 2
//   npm run demo                          # add DEMO_PAUSE=1 to wait for Enter between scenes
//
// Scenes: (1) happy path with normal readings, (2) cold-chain breach,
// (3) regulator recall, (4) blocked actions that the contracts reject.
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const hre = require("hardhat");
const { ethers } = hre;
const { isLocal, roleSigners } = require("./accounts");

const STATUS = ["Created", "Shipped", "Received", "Stored", "Dispensed", "Compromised", "Recalled"];
const C = { dim: "\x1b[2m", bold: "\x1b[1m", red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m", cyan: "\x1b[36m", magenta: "\x1b[35m", reset: "\x1b[0m" };
const ACTOR_COLOR = { Regulator: C.magenta, Manufacturer: C.cyan, Distributor: C.yellow, Pharmacy: C.green, Oracle: C.dim, Consumer: C.bold };

let contracts, signers, ifaces;
const txLog = []; // every confirmed transaction, saved on testnets for the report

function scene(title) {
  console.log(`\n${C.bold}━━ ${title} ${"━".repeat(Math.max(0, 66 - title.length))}${C.reset}`);
}
function say(actor, text) {
  console.log(`${ACTOR_COLOR[actor] || ""}${actor.padEnd(12)}${C.reset} ${text}`);
}

async function pause() {
  if (!process.env.DEMO_PAUSE) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((r) => rl.question(`${C.dim}   (Enter to continue)${C.reset}`, () => { rl.close(); r(); }));
}

/** Decode every log in a receipt against all four contract ABIs. */
function decodeEvents(receipt) {
  const out = [];
  for (const log of receipt.logs) {
    for (const iface of ifaces) {
      try {
        const ev = iface.parseLog(log);
        if (!ev) continue;
        if (!ev.name.startsWith("Role")) {
          const args = ev.fragment.inputs.map((inp, i) => {
            let v = ev.args[i];
            if (inp.name === "status") v = STATUS[Number(v)];
            else if (typeof v === "string" && v.startsWith("0x") && v.length === 42) v = short(v);
            else if (typeof v === "string" && v.length === 66) v = v.slice(0, 10) + "…";
            return `${inp.name}=${v}`;
          });
          out.push(`${ev.name}(${args.join(", ")})`);
        }
        break;
      } catch { /* not this contract */ }
    }
  }
  return out;
}

const short = (a) => a.slice(0, 6) + "…" + a.slice(-4);

/** Send a transaction as `actor` and print gas + emitted events. */
async function tx(actor, label, fn) {
  const contractsAs = connectAll(signers[actor]);
  const sent = await fn(contractsAs);
  const receipt = await sent.wait();
  txLog.push({ actor, action: label, hash: receipt.hash, block: receipt.blockNumber, gasUsed: Number(receipt.gasUsed) });
  say(actor, `${label}  ${C.dim}tx ${receipt.hash.slice(0, 10)}…  gas ${receipt.gasUsed}${C.reset}`);
  for (const e of decodeEvents(receipt)) console.log(`${" ".repeat(13)}${C.green}↳ event ${e}${C.reset}`);
  return receipt;
}

/** Same as tx(), but the call is expected to revert; print the custom error. */
async function blocked(actor, label, fn) {
  const contractsAs = connectAll(signers[actor]);
  try {
    await (await fn(contractsAs)).wait();
    say(actor, `${label}  ${C.red}UNEXPECTEDLY SUCCEEDED${C.reset}`);
  } catch (e) {
    // Hardhat reports custom errors as "reverted with custom error 'Name(args)'".
    const m = /custom error '(\w+)\(([^)]*)\)'/.exec(e.message);
    let reason = e.shortMessage || e.message;
    if (m) reason = m[1] === "BadStatus" ? `BadStatus(${STATUS[Number(m[2])]})` : `${m[1]}()`;
    say(actor, `${label}  ${C.red}✗ reverted: ${reason}${C.reset}`);
  }
}

function connectAll(signer) {
  const o = {};
  for (const [k, c] of Object.entries(contracts)) o[k] = c.connect(signer);
  return o;
}

/** What the consumer QR page shows: a free view call, no wallet. */
async function consumerCheck(id) {
  const [exists, safe, status] = await contracts.compliance.verifyForConsumer(id);
  const verdict = !exists ? `${C.red}UNKNOWN BATCH${C.reset}` : safe ? `${C.green}${C.bold}SAFE ✓${C.reset}` : `${C.red}${C.bold}UNSAFE ✗${C.reset}`;
  say("Consumer", `scans QR for batch #${id} → ${verdict}  ${C.dim}(status ${STATUS[Number(status)]}, view call, no gas)${C.reset}`);
}

async function register(drug, lot) {
  const cert = `Certificate of Analysis: ${drug} ${lot}`;
  const expiry = Math.floor(Date.now() / 1000) + 365 * 86400;
  const receipt = await tx("Manufacturer", `registerBatch("${drug}", "${lot}")`, (c) =>
    c.registry.registerBatch(drug, lot, expiry, ethers.id(cert), "ipfs://demo-cid"));
  const ev = receipt.logs.map((l) => { try { return contracts.registry.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "BatchRegistered");
  return Number(ev.args.batchId);
}

async function reading(id, tenths) {
  const payload = JSON.stringify({ batchId: id, sensor: "SIM-01", temperature: tenths / 10, ts: Date.now() });
  const r = await tx("Oracle", `recordReading(#${id}, ${(tenths / 10).toFixed(1)} °C)`, (c) =>
    c.monitor.recordReading(id, tenths, Math.floor(Date.now() / 1000), ethers.id(payload)));
  return r;
}

async function main() {
  const file = path.join(__dirname, "..", "deployment.json");
  if (!fs.existsSync(file)) throw new Error("deployment.json not found: run `npm run deploy:local` first");
  const dep = JSON.parse(fs.readFileSync(file, "utf8"));

  contracts = {
    roles: await ethers.getContractAt("RoleManager", dep.contracts.RoleManager.address),
    registry: await ethers.getContractAt("BatchRegistry", dep.contracts.BatchRegistry.address),
    monitor: await ethers.getContractAt("ColdChainMonitor", dep.contracts.ColdChainMonitor.address),
    compliance: await ethers.getContractAt("ComplianceRegistry", dep.contracts.ComplianceRegistry.address),
  };
  ifaces = Object.values(contracts).map((c) => c.interface);
  signers = await roleSigners(hre);
  for (const [role, s] of Object.entries(signers)) {
    if (s.address.toLowerCase() !== dep.accounts[role].toLowerCase()) throw new Error(`deployment.json is for other accounts: redeploy on ${hre.network.name}`);
  }

  console.log(`${C.bold}PharmaTrace demo${C.reset}  network ${dep.network} (chain ${dep.chainId})`);
  for (const [role, addr] of Object.entries(dep.accounts)) say(role, `${addr}`);

  // ── Scene 1 ────────────────────────────────────────────────────────────
  scene("Scene 1: Insulin batch, manufacturer → distributor → pharmacy");
  await pause();
  const b1 = await register("Insulin Glargine", "LOT-2026-001");
  await tx("Manufacturer", `setTempRange(#${b1}, 2.0 °C – 8.0 °C)`, (c) => c.monitor.setTempRange(b1, 20, 80));
  await tx("Regulator", `approveBatch(#${b1})`, (c) => c.compliance.approveBatch(b1, ethers.id("FDA release report")));
  await consumerCheck(b1);
  await tx("Manufacturer", `shipBatch(#${b1} → Distributor)`, (c) => c.registry.shipBatch(b1, dep.accounts.Distributor));
  await tx("Distributor", `acceptCustody(#${b1})`, (c) => c.registry.acceptCustody(b1));
  await reading(b1, 45);
  await reading(b1, 52);
  await tx("Distributor", `logStorage(#${b1}, "Phoenix Cold Storage A")`, (c) => c.registry.logStorage(b1, "Phoenix Cold Storage A"));
  await tx("Distributor", `shipBatch(#${b1} → Pharmacy)`, (c) => c.registry.shipBatch(b1, dep.accounts.Pharmacy));
  await tx("Pharmacy", `acceptCustody(#${b1})`, (c) => c.registry.acceptCustody(b1));
  await reading(b1, 61);
  await consumerCheck(b1);
  await tx("Pharmacy", `markDispensed(#${b1})`, (c) => c.registry.markDispensed(b1));
  const trail = await contracts.registry.getCustodyTrail(b1);
  console.log(`${" ".repeat(13)}${C.dim}custody trail: ${trail.map((t) => STATUS[Number(t.status)]).join(" → ")}${C.reset}`);

  // ── Scene 2 ────────────────────────────────────────────────────────────
  scene("Scene 2: Vaccine batch, refrigeration fails in transit");
  await pause();
  const b2 = await register("mRNA Vaccine", "LOT-2026-002");
  await tx("Manufacturer", `setTempRange(#${b2}, 2.0 °C – 8.0 °C)`, (c) => c.monitor.setTempRange(b2, 20, 80));
  await tx("Regulator", `approveBatch(#${b2})`, (c) => c.compliance.approveBatch(b2, ethers.id("release report 2")));
  await tx("Manufacturer", `shipBatch(#${b2} → Distributor)`, (c) => c.registry.shipBatch(b2, dep.accounts.Distributor));
  await reading(b2, 50);
  await reading(b2, 124); // 12.4 °C — out of range
  console.log(`${" ".repeat(13)}${C.red}status is now ${STATUS[Number((await contracts.registry.getBatch(b2)).status)]} (set automatically by ColdChainMonitor)${C.reset}`);
  await blocked("Distributor", `acceptCustody(#${b2})`, (c) => c.registry.acceptCustody(b2));
  await consumerCheck(b2);

  // ── Scene 3 ────────────────────────────────────────────────────────────
  scene("Scene 3: Regulator recalls a contaminated batch");
  await pause();
  const b3 = await register("Amoxicillin 500mg", "LOT-2026-003");
  await tx("Regulator", `approveBatch(#${b3})`, (c) => c.compliance.approveBatch(b3, ethers.id("release report 3")));
  await tx("Manufacturer", `shipBatch(#${b3} → Distributor)`, (c) => c.registry.shipBatch(b3, dep.accounts.Distributor));
  await tx("Distributor", `acceptCustody(#${b3})`, (c) => c.registry.acceptCustody(b3));
  await tx("Regulator", `recallBatch(#${b3}, "contamination at plant")`, (c) => c.compliance.recallBatch(b3, "contamination at plant", ethers.id("recall notice")));
  await blocked("Distributor", `shipBatch(#${b3} → Pharmacy)`, (c) => c.registry.shipBatch(b3, dep.accounts.Pharmacy));
  await consumerCheck(b3);

  // ── Scene 4 ────────────────────────────────────────────────────────────
  scene("Scene 4: Access control, actions the contracts refuse");
  await pause();
  await blocked("Distributor", `registerBatch("Fake Insulin")`, (c) => c.registry.registerBatch("Fake Insulin", "FAKE-1", 0, ethers.ZeroHash, ""));
  await blocked("Pharmacy", `recordReading(#${b1}, 5.0 °C)`, (c) => c.monitor.recordReading(b1, 50, 0, ethers.ZeroHash));
  await blocked("Manufacturer", `recallBatch(#${b1})`, (c) => c.compliance.recallBatch(b1, "not my job", ethers.ZeroHash));

  console.log(`\n${C.bold}Done.${C.reset} ${await contracts.registry.batchCount()} batches on-chain. Open the dashboard to inspect them.`);
  if (!isLocal(hre)) {
    const out = path.join(__dirname, "..", "deployments", `${hre.network.name}-demo.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ network: hre.network.name, ranAt: new Date().toISOString(), transactions: txLog }, null, 2));
    console.log(`Saved ${txLog.length} transactions to ${path.relative(process.cwd(), out)}`);
    console.log(`Explorer: https://amoy.polygonscan.com/tx/${txLog[0].hash}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });

#!/usr/bin/env node
// IoT cold-chain sensor simulator.
// Acts as the Oracle: generates temperature readings for one batch, keeps the full
// sensor payload off-chain (payloads/*.json) and posts only its keccak256 hash plus
// the temperature to ColdChainMonitor.recordReading(). An out-of-range reading makes
// the contract emit BreachDetected and flag the batch Compromised.
//
//   npm run simulate -- --batch 1                       # 5 normal readings
//   npm run simulate -- --batch 2 --mode breach         # drifts out of the 2-8 C range
//   options: --count 5 --interval 1500 --rpc http://127.0.0.1:8545
//   Amoy: set ORACLE_PRIVATE_KEY and AMOY_RPC_URL in .env and pass --rpc $AMOY_RPC_URL
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env") });

const ROOT = path.join(__dirname, "..", "..");
const PAYLOAD_DIR = path.join(__dirname, "payloads");

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
}

const batchId = Number(arg("batch", 1));
const mode = arg("mode", "normal");
const count = Number(arg("count", 5));
const interval = Number(arg("interval", 1500));
const rpc = arg("rpc", "http://127.0.0.1:8545");
const sensorId = arg("sensor", "SIM-TRUCK-07");

/** Temperature in tenths of a degree C. Normal: ~4-6 C. Breach: last readings climb past 8 C. */
function nextTemp(i) {
  const noise = Math.round((Math.random() - 0.5) * 10); // ±0.5 C
  if (mode === "breach" && i >= count - 2) return 95 + (i - (count - 2)) * 25 + noise; // ~9.5 C then ~12 C
  return 50 + noise;
}

async function main() {
  const dep = JSON.parse(fs.readFileSync(path.join(ROOT, "deployment.json"), "utf8"));
  const provider = new ethers.JsonRpcProvider(rpc);
  // Locally the Hardhat node holds the Oracle key; on a testnet use ORACLE_PRIVATE_KEY.
  const signer = process.env.ORACLE_PRIVATE_KEY && !rpc.includes("127.0.0.1")
    ? new ethers.Wallet(process.env.ORACLE_PRIVATE_KEY, provider)
    : await provider.getSigner(dep.accounts.Oracle);

  const c = dep.contracts;
  const monitor = new ethers.Contract(c.ColdChainMonitor.address, c.ColdChainMonitor.abi, signer);
  const registry = new ethers.Contract(c.BatchRegistry.address, c.BatchRegistry.abi, provider);
  const STATUS = ["Created", "Shipped", "Received", "Stored", "Dispensed", "Compromised", "Recalled"];

  const range = await monitor.getTempRange(batchId);
  if (!range.set) throw new Error(`batch #${batchId} has no safe range yet (Manufacturer must call setTempRange)`);
  const batch = await registry.getBatch(batchId);
  console.log(`Sensor ${sensorId} → batch #${batchId} ${batch.drugName} (${batch.lotNumber})`);
  console.log(`Safe range ${Number(range.minTemp) / 10} °C – ${Number(range.maxTemp) / 10} °C, mode=${mode}, oracle ${await signer.getAddress()}\n`);
  fs.mkdirSync(PAYLOAD_DIR, { recursive: true });

  for (let i = 0; i < count; i++) {
    const temperature = nextTemp(i);
    const ts = Math.floor(Date.now() / 1000);
    // Full payload stays off-chain; only its hash is anchored on-chain.
    const payload = { batchId, sensorId, temperatureC: temperature / 10, humidityPct: 40 + Math.round(Math.random() * 10), gps: [33.4255, -111.94], timestamp: ts };
    const json = JSON.stringify(payload);
    const payloadHash = ethers.keccak256(ethers.toUtf8Bytes(json));
    fs.writeFileSync(path.join(PAYLOAD_DIR, `batch${batchId}-${ts}-${i}.json`), json);

    const receipt = await (await monitor.recordReading(batchId, temperature, ts, payloadHash)).wait();
    const breach = receipt.logs.some((l) => monitor.interface.parseLog(l)?.name === "BreachDetected");
    const out = temperature < Number(range.minTemp) || temperature > Number(range.maxTemp);
    console.log(`${out ? "\x1b[31m" : "\x1b[32m"}${(temperature / 10).toFixed(1).padStart(5)} °C${"\x1b[0m"}  hash ${payloadHash.slice(0, 12)}…  tx ${receipt.hash.slice(0, 10)}…  gas ${receipt.gasUsed}${breach ? "  \x1b[31m⚠ BreachDetected\x1b[0m" : ""}`);
    if (i < count - 1) await new Promise((r) => setTimeout(r, interval));
  }

  const after = await registry.getBatch(batchId);
  console.log(`\nBatch #${batchId} status: ${STATUS[Number(after.status)]}  (readings on-chain: ${await monitor.getReadingCount(batchId)})`);
}

main().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });

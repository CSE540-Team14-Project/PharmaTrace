#!/usr/bin/env node
// Certificate upload helper.
// Computes the keccak256 hash of a document (the value stored on-chain as
// certificateHash) and, if PINATA_JWT is set, pins the file to IPFS and prints its CID.
// The returned pair (certificateHash, ipfsCid) is what BatchRegistry.registerBatch /
// attachCertificate take. Anyone can later re-hash the file to prove it was not altered.
//
//   node offchain/ipfs-service/upload.js offchain/ipfs-service/samples/insulin-coa.txt
//   node offchain/ipfs-service/upload.js <file> --verify 0x<hash>
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
require("dotenv").config({ path: path.join(__dirname, "..", "..", ".env") });

async function pin(file, bytes) {
  const form = new FormData();
  form.append("file", new Blob([bytes]), path.basename(file));
  const res = await fetch("https://api.pinata.cloud/pinning/pinFileToIPFS", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.PINATA_JWT}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Pinata ${res.status}: ${await res.text()}`);
  return (await res.json()).IpfsHash;
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("usage: upload.js <file> [--verify 0xhash]");
  const bytes = fs.readFileSync(file);
  const certificateHash = ethers.keccak256(bytes);

  const v = process.argv.indexOf("--verify");
  if (v > -1) {
    const ok = process.argv[v + 1]?.toLowerCase() === certificateHash.toLowerCase();
    console.log(ok ? "MATCH: file is the one anchored on-chain" : "MISMATCH: file was altered or is the wrong document");
    process.exit(ok ? 0 : 1);
  }

  const usePinata = process.env.PINATA_JWT && !process.env.PINATA_JWT.startsWith("your_");
  const ipfsCid = usePinata ? await pin(file, bytes) : "";
  console.log(JSON.stringify({ file: path.basename(file), bytes: bytes.length, certificateHash, ipfsCid: ipfsCid || "(skipped: set PINATA_JWT in .env to pin)" }, null, 2));
}

main().catch((e) => { console.error(e.message); process.exit(1); });

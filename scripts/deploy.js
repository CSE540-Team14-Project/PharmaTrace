// Deploys all four contracts in dependency order and wires them together, then
// grants one account per stakeholder role (see scripts/accounts.js).
// Writes deployment.json (addresses + ABIs + role accounts) for the frontend,
// the IoT simulator and the demo script. On a testnet it also funds the derived
// role wallets with a little test POL, records gas used per step, and saves a
// copy without ABIs to deployments/<network>.json so the public addresses are in git.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ROLES, isLocal, roleSigners } = require("./accounts");

const ROOT = path.join(__dirname, "..");
const NAMES = ["RoleManager", "BatchRegistry", "ColdChainMonitor", "ComplianceRegistry"];
// Test POL each derived role wallet should hold on a testnet (enough for the demo flow).
const FUND = { Manufacturer: "0.05", Distributor: "0.02", Pharmacy: "0.015", Oracle: "0.03" };

async function main() {
  const { ethers } = hre;
  const local = isLocal(hre);
  const signers = await roleSigners(hre);
  const deployer = signers.Regulator;
  const gas = {};
  const track = async (label, txOrContract) => {
    const tx = txOrContract.deploymentTransaction ? txOrContract.deploymentTransaction() : txOrContract;
    const r = await tx.wait();
    gas[label] = Number(r.gasUsed);
    return r;
  };

  if (!local) {
    const bal = await ethers.provider.getBalance(deployer.address);
    console.log(`Deployer ${deployer.address} balance: ${ethers.formatEther(bal)} POL`);
  }

  const roles = await ethers.deployContract("RoleManager", [deployer.address], deployer);
  await track("deploy RoleManager", roles);
  const registry = await ethers.deployContract("BatchRegistry", [await roles.getAddress()], deployer);
  await track("deploy BatchRegistry", registry);
  const monitor = await ethers.deployContract("ColdChainMonitor", [await roles.getAddress(), await registry.getAddress()], deployer);
  await track("deploy ColdChainMonitor", monitor);
  const compliance = await ethers.deployContract("ComplianceRegistry", [await roles.getAddress(), await registry.getAddress()], deployer);
  await track("deploy ComplianceRegistry", compliance);
  await track("setModules", await registry.setModules(await monitor.getAddress(), await compliance.getAddress()));

  const accounts = Object.fromEntries(ROLES.map((r) => [r, signers[r].address]));
  for (const r of ROLES.slice(1)) {
    await track(`grantRole ${r}`, await roles.grantRole(await roles[`${r.toUpperCase()}_ROLE`](), accounts[r]));
  }

  // Testnet: top up each derived role wallet so it can pay its own gas.
  if (!local) {
    for (const [r, amount] of Object.entries(FUND)) {
      const want = ethers.parseEther(amount);
      const have = await ethers.provider.getBalance(accounts[r]);
      if (have < want) {
        await (await deployer.sendTransaction({ to: accounts[r], value: want - have })).wait();
        console.log(`Funded ${r.padEnd(12)} ${accounts[r]} with ${ethers.formatEther(want - have)} POL`);
      }
    }
  }

  const contracts = {};
  for (const name of NAMES) {
    const artifact = await hre.artifacts.readArtifact(name);
    contracts[name] = { address: await { RoleManager: roles, BatchRegistry: registry, ColdChainMonitor: monitor, ComplianceRegistry: compliance }[name].getAddress(), abi: artifact.abi };
  }

  const { chainId } = await ethers.provider.getNetwork();
  const record = { network: hre.network.name, chainId: Number(chainId), deployedAt: new Date().toISOString(), accounts, contracts };
  fs.writeFileSync(path.join(ROOT, "deployment.json"), JSON.stringify(record, null, 2));

  console.log("\nDeployed to", hre.network.name, "(chain", Number(chainId) + ")");
  for (const name of NAMES) console.log(`  ${name.padEnd(19)} ${contracts[name].address}`);
  console.log("Roles granted:");
  for (const [name, addr] of Object.entries(accounts)) console.log(`  ${name.padEnd(13)} ${addr}`);
  console.log("Gas used:");
  for (const [k, v] of Object.entries(gas)) console.log(`  ${k.padEnd(26)} ${v.toLocaleString()}`);
  console.log(`  ${"total".padEnd(26)} ${Object.values(gas).reduce((a, b) => a + b, 0).toLocaleString()}`);

  if (!local) {
    const summary = { ...record, contracts: Object.fromEntries(NAMES.map((n) => [n, contracts[n].address])), gasUsed: gas };
    fs.mkdirSync(path.join(ROOT, "deployments"), { recursive: true });
    const out = path.join(ROOT, "deployments", `${hre.network.name}.json`);
    fs.writeFileSync(out, JSON.stringify(summary, null, 2));
    console.log("Wrote", path.relative(process.cwd(), out));
    console.log(`Explorer: https://amoy.polygonscan.com/address/${contracts.BatchRegistry.address}`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });

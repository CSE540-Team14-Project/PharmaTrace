// Deploys all four contracts in dependency order and wires them together.
// On a local node it also grants one demo account per stakeholder role.
// Writes deployment.json (addresses + ABIs + role accounts) for the frontend,
// the IoT simulator and the demo script.
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

const OUT = path.join(__dirname, "..", "deployment.json");
const NAMES = ["RoleManager", "BatchRegistry", "ColdChainMonitor", "ComplianceRegistry"];

async function main() {
  const signers = await hre.ethers.getSigners();
  const deployer = signers[0];
  const local = ["hardhat", "localhost"].includes(hre.network.name);

  const roles = await (await hre.ethers.deployContract("RoleManager", [deployer.address])).waitForDeployment();
  const registry = await (await hre.ethers.deployContract("BatchRegistry", [await roles.getAddress()])).waitForDeployment();
  const monitor = await (await hre.ethers.deployContract("ColdChainMonitor", [await roles.getAddress(), await registry.getAddress()])).waitForDeployment();
  const compliance = await (await hre.ethers.deployContract("ComplianceRegistry", [await roles.getAddress(), await registry.getAddress()])).waitForDeployment();
  await (await registry.setModules(await monitor.getAddress(), await compliance.getAddress())).wait();

  // Stakeholder accounts. Locally these are Hardhat's unlocked accounts #0-#4.
  // On Amoy, set MANUFACTURER_ADDR etc. in .env (the deployer is the Regulator).
  const accounts = local
    ? { Regulator: signers[0].address, Manufacturer: signers[1].address, Distributor: signers[2].address, Pharmacy: signers[3].address, Oracle: signers[4].address }
    : {
        Regulator: deployer.address,
        Manufacturer: process.env.MANUFACTURER_ADDR,
        Distributor: process.env.DISTRIBUTOR_ADDR,
        Pharmacy: process.env.PHARMACY_ADDR,
        Oracle: process.env.ORACLE_ADDR,
      };

  const roleIds = {
    Manufacturer: await roles.MANUFACTURER_ROLE(),
    Distributor: await roles.DISTRIBUTOR_ROLE(),
    Pharmacy: await roles.PHARMACY_ROLE(),
    Oracle: await roles.ORACLE_ROLE(),
  };
  for (const [name, id] of Object.entries(roleIds)) {
    if (accounts[name]) await (await roles.grantRole(id, accounts[name])).wait();
  }

  const deployed = { RoleManager: roles, BatchRegistry: registry, ColdChainMonitor: monitor, ComplianceRegistry: compliance };
  const contracts = {};
  for (const name of NAMES) {
    const artifact = await hre.artifacts.readArtifact(name);
    contracts[name] = { address: await deployed[name].getAddress(), abi: artifact.abi };
  }

  const { chainId } = await hre.ethers.provider.getNetwork();
  fs.writeFileSync(OUT, JSON.stringify({ network: hre.network.name, chainId: Number(chainId), accounts, contracts }, null, 2));

  console.log("Deployed to", hre.network.name, "(chain", Number(chainId) + ")");
  for (const name of NAMES) console.log(`  ${name.padEnd(19)} ${contracts[name].address}`);
  console.log("Roles granted:");
  for (const [name, addr] of Object.entries(accounts)) console.log(`  ${name.padEnd(13)} ${addr || "(not set)"}`);
  console.log("Wrote", path.relative(process.cwd(), OUT));
}

main().catch((e) => { console.error(e); process.exit(1); });

// Shared test fixture: deploys and wires all four contracts and grants one
// account per stakeholder role. loadFixture snapshots the chain, so every test
// starts from the same clean state without redeploying.
const { ethers } = require("hardhat");

const Status = { Created: 0, Shipped: 1, Received: 2, Stored: 3, Dispensed: 4, Compromised: 5, Recalled: 6 };
const YEAR = 365 * 24 * 60 * 60;

async function deployFixture() {
  const [reg, mfr, mfr2, dist, pharm, oracle, stranger] = await ethers.getSigners();
  const roles = await ethers.deployContract("RoleManager", [reg.address]);
  const registry = await ethers.deployContract("BatchRegistry", [await roles.getAddress()]);
  const monitor = await ethers.deployContract("ColdChainMonitor", [await roles.getAddress(), await registry.getAddress()]);
  const compliance = await ethers.deployContract("ComplianceRegistry", [await roles.getAddress(), await registry.getAddress()]);
  await registry.setModules(await monitor.getAddress(), await compliance.getAddress());

  await roles.grantRole(await roles.MANUFACTURER_ROLE(), mfr.address);
  await roles.grantRole(await roles.MANUFACTURER_ROLE(), mfr2.address);
  await roles.grantRole(await roles.DISTRIBUTOR_ROLE(), dist.address);
  await roles.grantRole(await roles.PHARMACY_ROLE(), pharm.address);
  await roles.grantRole(await roles.ORACLE_ROLE(), oracle.address);

  const now = (await ethers.provider.getBlock("latest")).timestamp;
  const expiry = now + YEAR;

  /** Register a batch as `who` and return its id. */
  async function register(who = mfr, lot = "LOT-1", drug = "Insulin") {
    await registry.connect(who).registerBatch(drug, lot, expiry, ethers.id(`cert:${lot}`), "ipfs://cid");
    return Number(await registry.batchCount());
  }

  /** Register + 2.0-8.0 C range, ready for readings. */
  async function registerWithRange(lot = "LOT-1") {
    const id = await register(mfr, lot);
    await monitor.connect(mfr).setTempRange(id, 20, 80);
    return id;
  }

  /** Move a batch manufacturer -> distributor (accepted). */
  async function toDistributor(id) {
    await registry.connect(mfr).shipBatch(id, dist.address);
    await registry.connect(dist).acceptCustody(id);
  }

  return { roles, registry, monitor, compliance, reg, mfr, mfr2, dist, pharm, oracle, stranger, expiry, register, registerWithRange, toDistributor };
}

/** Block timestamp of the latest block, for readings that must not be in the future. */
async function nowTs() {
  return (await ethers.provider.getBlock("latest")).timestamp;
}

module.exports = { deployFixture, Status, YEAR, nowTs };

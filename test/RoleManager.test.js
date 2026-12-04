// RoleManager: who may grant roles, and the roleOf() helper used by the dashboard.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { deployFixture } = require("./fixture");

describe("RoleManager", () => {
  it("rejects a zero-address regulator at deployment", async () => {
    const F = await ethers.getContractFactory("RoleManager");
    await expect(F.deploy(ethers.ZeroAddress)).to.be.revertedWithCustomError(F, "ZeroAddress");
  });

  it("makes the deployer Regulator and admin of every business role", async () => {
    const { roles, reg } = await loadFixture(deployFixture);
    expect(await roles.hasRole(await roles.REGULATOR_ROLE(), reg.address)).to.equal(true);
    for (const r of ["MANUFACTURER_ROLE", "DISTRIBUTOR_ROLE", "PHARMACY_ROLE", "ORACLE_ROLE", "REGULATOR_ROLE"]) {
      expect(await roles.getRoleAdmin(await roles[r]())).to.equal(await roles.REGULATOR_ROLE());
    }
  });

  it("lets the Regulator grant and revoke roles, with events", async () => {
    const { roles, reg, stranger } = await loadFixture(deployFixture);
    const role = await roles.DISTRIBUTOR_ROLE();
    await expect(roles.grantRole(role, stranger.address)).to.emit(roles, "RoleGranted").withArgs(role, stranger.address, reg.address);
    await expect(roles.revokeRole(role, stranger.address)).to.emit(roles, "RoleRevoked");
    expect(await roles.hasRole(role, stranger.address)).to.equal(false);
  });

  it("does not let other stakeholders grant roles", async () => {
    const { roles, mfr, stranger } = await loadFixture(deployFixture);
    await expect(roles.connect(mfr).grantRole(await roles.PHARMACY_ROLE(), stranger.address))
      .to.be.revertedWithCustomError(roles, "AccessControlUnauthorizedAccount");
  });

  it("can onboard a second Regulator", async () => {
    const { roles, stranger, dist } = await loadFixture(deployFixture);
    await roles.grantRole(await roles.REGULATOR_ROLE(), stranger.address);
    await expect(roles.connect(stranger).grantRole(await roles.PHARMACY_ROLE(), dist.address)).to.not.be.reverted;
  });

  it("roleOf returns each account's business role, or zero for none", async () => {
    const { roles, reg, mfr, dist, pharm, oracle, stranger } = await loadFixture(deployFixture);
    expect(await roles.roleOf(reg.address)).to.equal(await roles.REGULATOR_ROLE());
    expect(await roles.roleOf(mfr.address)).to.equal(await roles.MANUFACTURER_ROLE());
    expect(await roles.roleOf(dist.address)).to.equal(await roles.DISTRIBUTOR_ROLE());
    expect(await roles.roleOf(pharm.address)).to.equal(await roles.PHARMACY_ROLE());
    expect(await roles.roleOf(oracle.address)).to.equal(await roles.ORACLE_ROLE());
    expect(await roles.roleOf(stranger.address)).to.equal(ethers.ZeroHash);
  });
});

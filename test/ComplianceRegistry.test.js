// ComplianceRegistry: regulator approvals and recalls, and the consumer verdict.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { deployFixture, Status, nowTs } = require("./fixture");

describe("ComplianceRegistry", () => {
  describe("approveBatch", () => {
    it("records the approval and emits BatchApproved", async () => {
      const { compliance, reg, register } = await loadFixture(deployFixture);
      const id = await register();
      const h = ethers.id("release report");
      await expect(compliance.approveBatch(id, h)).to.emit(compliance, "BatchApproved").withArgs(id, h, reg.address);
      const r = await compliance.getComplianceRecord(id);
      expect(r.approved).to.equal(true);
      expect(r.reportHash).to.equal(h);
    });

    it("rejects non-regulators, unknown batches and a second approval", async () => {
      const { compliance, registry, mfr, register } = await loadFixture(deployFixture);
      const id = await register();
      await expect(compliance.connect(mfr).approveBatch(id, ethers.id("r"))).to.be.revertedWithCustomError(compliance, "NotAuthorized");
      await expect(compliance.approveBatch(9, ethers.id("r"))).to.be.revertedWithCustomError(registry, "UnknownBatch");
      await compliance.approveBatch(id, ethers.id("r"));
      await expect(compliance.approveBatch(id, ethers.id("r"))).to.be.revertedWithCustomError(compliance, "AlreadyApproved");
    });

    it("cannot approve a compromised or recalled batch", async () => {
      const { compliance, monitor, oracle, registerWithRange } = await loadFixture(deployFixture);
      const a = await registerWithRange("A");
      await monitor.connect(oracle).recordReading(a, 120, await nowTs(), ethers.id("p"));
      await expect(compliance.approveBatch(a, ethers.id("r"))).to.be.revertedWithCustomError(compliance, "NotApprovable").withArgs(Status.Compromised);
      const b = await registerWithRange("B");
      await compliance.recallBatch(b, "contamination", ethers.id("r"));
      await expect(compliance.approveBatch(b, ethers.id("r"))).to.be.revertedWithCustomError(compliance, "AlreadyRecalled");
    });
  });

  describe("recallBatch", () => {
    it("records the reason, clears approval and freezes the batch", async () => {
      const { compliance, registry, reg, register } = await loadFixture(deployFixture);
      const id = await register();
      await compliance.approveBatch(id, ethers.id("r"));
      await expect(compliance.recallBatch(id, "contamination", ethers.id("notice")))
        .to.emit(compliance, "BatchRecalled").withArgs(id, "contamination", reg.address);
      const r = await compliance.getComplianceRecord(id);
      expect([r.recalled, r.approved, r.reason]).to.deep.equal([true, false, "contamination"]);
      expect((await registry.getBatch(id)).status).to.equal(Status.Recalled);
    });

    it("requires a reason, rejects a second recall and non-regulators", async () => {
      const { compliance, dist, register } = await loadFixture(deployFixture);
      const id = await register();
      await expect(compliance.recallBatch(id, "", ethers.id("n"))).to.be.revertedWithCustomError(compliance, "EmptyReason");
      await expect(compliance.connect(dist).recallBatch(id, "x", ethers.id("n"))).to.be.revertedWithCustomError(compliance, "NotAuthorized");
      await compliance.recallBatch(id, "x", ethers.id("n"));
      await expect(compliance.recallBatch(id, "again", ethers.id("n"))).to.be.revertedWithCustomError(compliance, "AlreadyRecalled");
    });

    it("can recall a batch that is already dispensed (patients must be warned)", async () => {
      const { compliance, registry, dist, pharm, register, toDistributor } = await loadFixture(deployFixture);
      const id = await register();
      await toDistributor(id);
      await registry.connect(dist).shipBatch(id, pharm.address);
      await registry.connect(pharm).acceptCustody(id);
      await registry.connect(pharm).markDispensed(id);
      await compliance.recallBatch(id, "late safety signal", ethers.id("n"));
      expect((await registry.getBatch(id)).status).to.equal(Status.Recalled);
    });
  });

  describe("verifyForConsumer", () => {
    it("reports unknown ids as not existing", async () => {
      const { compliance, register } = await loadFixture(deployFixture);
      await register();
      expect(await compliance.verifyForConsumer(0)).to.deep.equal([false, false, 0n]);
      expect(await compliance.verifyForConsumer(2)).to.deep.equal([false, false, 0n]);
    });

    it("is safe only once approved", async () => {
      const { compliance, register } = await loadFixture(deployFixture);
      const id = await register();
      expect((await compliance.verifyForConsumer(id)).safe).to.equal(false);
      await compliance.approveBatch(id, ethers.id("r"));
      expect(await compliance.verifyForConsumer(id)).to.deep.equal([true, true, BigInt(Status.Created)]);
    });

    it("turns unsafe on breach, recall or expiry", async () => {
      const { compliance, monitor, oracle, expiry, registerWithRange } = await loadFixture(deployFixture);
      const [a, b, c] = [await registerWithRange("A"), await registerWithRange("B"), await registerWithRange("C")];
      for (const id of [a, b, c]) await compliance.approveBatch(id, ethers.id("r"));

      await monitor.connect(oracle).recordReading(a, 120, await nowTs(), ethers.id("p"));
      await compliance.recallBatch(b, "contamination", ethers.id("n"));
      expect((await compliance.verifyForConsumer(a)).safe).to.equal(false);
      expect((await compliance.verifyForConsumer(b)).safe).to.equal(false);
      expect((await compliance.verifyForConsumer(c)).safe).to.equal(true);

      await time.increaseTo(expiry + 1);
      expect((await compliance.verifyForConsumer(c)).safe).to.equal(false);
    });
  });
});

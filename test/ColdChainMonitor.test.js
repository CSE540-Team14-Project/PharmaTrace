// ColdChainMonitor: safe ranges, oracle readings, breach detection and boundaries.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { deployFixture, Status, nowTs } = require("./fixture");

describe("ColdChainMonitor", () => {
  describe("setTempRange", () => {
    it("stores the range once and emits TempRangeSet", async () => {
      const { monitor, mfr, register } = await loadFixture(deployFixture);
      const id = await register();
      await expect(monitor.connect(mfr).setTempRange(id, 20, 80)).to.emit(monitor, "TempRangeSet").withArgs(id, 20, 80);
      const r = await monitor.getTempRange(id);
      expect([r.minTemp, r.maxTemp, r.set]).to.deep.equal([20n, 80n, true]);
      await expect(monitor.connect(mfr).setTempRange(id, 10, 90)).to.be.revertedWithCustomError(monitor, "RangeAlreadySet");
    });

    it("accepts negative ranges (frozen products) but rejects min >= max", async () => {
      const { monitor, mfr, register } = await loadFixture(deployFixture);
      const a = await register(mfr, "A");
      const b = await register(mfr, "B");
      await expect(monitor.connect(mfr).setTempRange(a, -250, -150)).to.not.be.reverted; // -25 C to -15 C
      await expect(monitor.connect(mfr).setTempRange(b, 80, 80)).to.be.revertedWithCustomError(monitor, "InvalidRange");
      await expect(monitor.connect(mfr).setTempRange(b, 80, 20)).to.be.revertedWithCustomError(monitor, "InvalidRange");
    });

    it("only the batch's own manufacturer may set it", async () => {
      const { monitor, registry, mfr2, register } = await loadFixture(deployFixture);
      const id = await register();
      await expect(monitor.connect(mfr2).setTempRange(id, 20, 80)).to.be.revertedWithCustomError(monitor, "NotAuthorized");
      await expect(monitor.connect(mfr2).setTempRange(77, 20, 80)).to.be.revertedWithCustomError(registry, "UnknownBatch");
    });
  });

  describe("recordReading", () => {
    it("stores an in-range reading without flagging the batch", async () => {
      const { monitor, registry, oracle, registerWithRange } = await loadFixture(deployFixture);
      const id = await registerWithRange();
      const ts = await nowTs();
      const h = ethers.id("payload");
      await expect(monitor.connect(oracle).recordReading(id, 45, ts, h)).to.emit(monitor, "ReadingRecorded").withArgs(id, 45, ts)
        .and.not.to.emit(monitor, "BreachDetected");
      expect(await monitor.getReadingCount(id)).to.equal(1);
      const r = await monitor.getReading(id, 0);
      expect([r.temperature, r.timestamp, r.payloadHash]).to.deep.equal([45n, BigInt(ts), h]);
      expect(await monitor.hasBreach(id)).to.equal(false);
      expect((await registry.getBatch(id)).status).to.equal(Status.Created);
    });

    it("treats the exact min and max as safe", async () => {
      const { monitor, oracle, registerWithRange } = await loadFixture(deployFixture);
      const id = await registerWithRange();
      await monitor.connect(oracle).recordReading(id, 20, await nowTs(), ethers.id("a"));
      await monitor.connect(oracle).recordReading(id, 80, await nowTs(), ethers.id("b"));
      expect(await monitor.hasBreach(id)).to.equal(false);
    });

    for (const [label, temp] of [["above max", 81], ["below min", 19]]) {
      it(`flags the batch Compromised on a reading ${label}`, async () => {
        const { monitor, registry, oracle, registerWithRange } = await loadFixture(deployFixture);
        const id = await registerWithRange();
        const ts = await nowTs();
        await expect(monitor.connect(oracle).recordReading(id, temp, ts, ethers.id("p")))
          .to.emit(monitor, "BreachDetected").withArgs(id, temp, ts)
          .and.to.emit(registry, "StatusForced");
        expect(await monitor.hasBreach(id)).to.equal(true);
        expect((await registry.getBatch(id)).status).to.equal(Status.Compromised);
      });
    }

    it("reports a breach only once but keeps storing readings", async () => {
      const { monitor, oracle, registerWithRange } = await loadFixture(deployFixture);
      const id = await registerWithRange();
      await monitor.connect(oracle).recordReading(id, 120, await nowTs(), ethers.id("1"));
      await expect(monitor.connect(oracle).recordReading(id, 130, await nowTs(), ethers.id("2"))).to.not.emit(monitor, "BreachDetected");
      expect(await monitor.getReadingCount(id)).to.equal(2);
    });

    it("rejects non-oracle callers, batches without a range, and bad timestamps", async () => {
      const { monitor, oracle, dist, register, registerWithRange } = await loadFixture(deployFixture);
      const id = await registerWithRange("A");
      const noRange = await register(undefined, "B");
      await expect(monitor.connect(dist).recordReading(id, 50, await nowTs(), ethers.id("p"))).to.be.revertedWithCustomError(monitor, "NotAuthorized");
      await expect(monitor.connect(oracle).recordReading(noRange, 50, await nowTs(), ethers.id("p"))).to.be.revertedWithCustomError(monitor, "RangeNotSet");
      await expect(monitor.connect(oracle).recordReading(id, 50, 0, ethers.id("p"))).to.be.revertedWithCustomError(monitor, "InvalidTimestamp");
      const future = (await nowTs()) + 3600;
      await expect(monitor.connect(oracle).recordReading(id, 50, future, ethers.id("p"))).to.be.revertedWithCustomError(monitor, "InvalidTimestamp");
    });

    it("allows small clock skew (within MAX_CLOCK_SKEW)", async () => {
      const { monitor, oracle, registerWithRange } = await loadFixture(deployFixture);
      const id = await registerWithRange();
      const skew = Number(await monitor.MAX_CLOCK_SKEW());
      await expect(monitor.connect(oracle).recordReading(id, 50, (await nowTs()) + skew - 10, ethers.id("p"))).to.not.be.reverted;
    });
  });
});

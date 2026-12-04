// BatchRegistry: registration, two-step custody, frozen states and module-only calls.
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { anyValue } = require("@nomicfoundation/hardhat-chai-matchers/withArgs");
const { deployFixture, Status, nowTs } = require("./fixture");

describe("BatchRegistry", () => {
  describe("setModules", () => {
    it("is one-time only", async () => {
      const { registry, monitor, compliance } = await loadFixture(deployFixture);
      await expect(registry.setModules(await monitor.getAddress(), await compliance.getAddress()))
        .to.be.revertedWithCustomError(registry, "AlreadyWired");
    });

    it("is Regulator only, rejects zero addresses, and emits ModulesSet", async () => {
      const { roles, mfr, stranger } = await loadFixture(deployFixture);
      const fresh = await ethers.deployContract("BatchRegistry", [await roles.getAddress()]);
      await expect(fresh.connect(mfr).setModules(stranger.address, stranger.address)).to.be.revertedWithCustomError(fresh, "NotAuthorized");
      await expect(fresh.setModules(ethers.ZeroAddress, stranger.address)).to.be.revertedWithCustomError(fresh, "ZeroAddress");
      await expect(fresh.setModules(stranger.address, mfr.address)).to.emit(fresh, "ModulesSet").withArgs(stranger.address, mfr.address);
    });
  });

  describe("registerBatch", () => {
    it("stores the batch, starts the custody trail and emits events", async () => {
      const { registry, mfr, expiry } = await loadFixture(deployFixture);
      const cert = ethers.id("cert");
      await expect(registry.connect(mfr).registerBatch("Insulin", "LOT-9", expiry, cert, "ipfs://x"))
        .to.emit(registry, "BatchRegistered").withArgs(1, mfr.address, "Insulin", "LOT-9")
        .and.to.emit(registry, "CertificateAttached").withArgs(1, cert, "ipfs://x");
      const b = await registry.getBatch(1);
      expect(b.manufacturer).to.equal(mfr.address);
      expect(b.currentHolder).to.equal(mfr.address);
      expect(b.status).to.equal(Status.Created);
      expect(b.certificateHash).to.equal(cert);
      expect(await registry.batchCount()).to.equal(1);
      expect((await registry.getCustodyTrail(1)).length).to.equal(1);
    });

    it("validates every input", async () => {
      const { registry, mfr, expiry } = await loadFixture(deployFixture);
      const c = ethers.id("c");
      await expect(registry.connect(mfr).registerBatch("", "L", expiry, c, "")).to.be.revertedWithCustomError(registry, "EmptyField");
      await expect(registry.connect(mfr).registerBatch("D", "", expiry, c, "")).to.be.revertedWithCustomError(registry, "EmptyField");
      await expect(registry.connect(mfr).registerBatch("D", "L", await nowTs(), c, "")).to.be.revertedWithCustomError(registry, "InvalidExpiry");
      await expect(registry.connect(mfr).registerBatch("D", "L", expiry, ethers.ZeroHash, "")).to.be.revertedWithCustomError(registry, "InvalidCertificate");
    });

    it("rejects a duplicate lot from the same manufacturer but allows it from another", async () => {
      const { registry, mfr, mfr2, register } = await loadFixture(deployFixture);
      await register(mfr, "LOT-1");
      await expect(register(mfr, "LOT-1")).to.be.revertedWithCustomError(registry, "DuplicateLot");
      await expect(register(mfr2, "LOT-1")).to.not.be.reverted;
    });

    it("is Manufacturer only", async () => {
      const { registry, dist, expiry } = await loadFixture(deployFixture);
      await expect(registry.connect(dist).registerBatch("D", "L", expiry, ethers.id("c"), "")).to.be.revertedWithCustomError(registry, "NotAuthorized");
    });
  });

  describe("attachCertificate", () => {
    it("lets the manufacturer, while holding the batch, replace the hash", async () => {
      const { registry, mfr, register } = await loadFixture(deployFixture);
      const id = await register();
      const h = ethers.id("new cert");
      await expect(registry.connect(mfr).attachCertificate(id, h, "ipfs://new")).to.emit(registry, "CertificateAttached").withArgs(id, h, "ipfs://new");
      expect((await registry.getBatch(id)).certificateHash).to.equal(h);
      await expect(registry.connect(mfr).attachCertificate(id, ethers.ZeroHash, "")).to.be.revertedWithCustomError(registry, "InvalidCertificate");
    });

    it("rejects a holder who is not the manufacturer, and unknown batches", async () => {
      const { registry, dist, register, toDistributor } = await loadFixture(deployFixture);
      const id = await register();
      await toDistributor(id);
      await expect(registry.connect(dist).attachCertificate(id, ethers.id("x"), "")).to.be.revertedWithCustomError(registry, "NotAuthorized");
      await expect(registry.connect(dist).attachCertificate(99, ethers.id("x"), "")).to.be.revertedWithCustomError(registry, "UnknownBatch");
    });
  });

  describe("custody chain", () => {
    it("ship sets the pending recipient; accept moves the holder", async () => {
      const { registry, mfr, dist, register } = await loadFixture(deployFixture);
      const id = await register();
      await expect(registry.connect(mfr).shipBatch(id, dist.address)).to.emit(registry, "BatchShipped").withArgs(id, mfr.address, dist.address);
      let b = await registry.getBatch(id);
      expect(b.status).to.equal(Status.Shipped);
      expect(b.pendingRecipient).to.equal(dist.address);
      await expect(registry.connect(dist).acceptCustody(id)).to.emit(registry, "CustodyAccepted").withArgs(id, dist.address);
      b = await registry.getBatch(id);
      expect(b.currentHolder).to.equal(dist.address);
      expect(b.pendingRecipient).to.equal(ethers.ZeroAddress);
      expect(b.status).to.equal(Status.Received);
    });

    it("rejects recipients without a Distributor or Pharmacy role, and shipping to yourself", async () => {
      const { registry, mfr, dist, stranger, register, toDistributor } = await loadFixture(deployFixture);
      const id = await register();
      await expect(registry.connect(mfr).shipBatch(id, stranger.address)).to.be.revertedWithCustomError(registry, "BadRecipient");
      await toDistributor(id);
      await expect(registry.connect(dist).shipBatch(id, dist.address)).to.be.revertedWithCustomError(registry, "BadRecipient");
    });

    it("rejects shipping twice, shipping by a non-holder and unknown batches", async () => {
      const { registry, mfr, dist, pharm, register } = await loadFixture(deployFixture);
      const id = await register();
      await expect(registry.connect(dist).shipBatch(id, pharm.address)).to.be.revertedWithCustomError(registry, "NotAuthorized");
      await registry.connect(mfr).shipBatch(id, dist.address);
      await expect(registry.connect(mfr).shipBatch(id, pharm.address)).to.be.revertedWithCustomError(registry, "BadStatus").withArgs(Status.Shipped);
      await expect(registry.connect(mfr).shipBatch(42, dist.address)).to.be.revertedWithCustomError(registry, "UnknownBatch");
    });

    it("accept requires a pending shipment to the caller", async () => {
      const { registry, mfr, dist, pharm, register } = await loadFixture(deployFixture);
      const id = await register();
      await expect(registry.connect(dist).acceptCustody(id)).to.be.revertedWithCustomError(registry, "BadStatus").withArgs(Status.Created);
      await registry.connect(mfr).shipBatch(id, dist.address);
      await expect(registry.connect(pharm).acceptCustody(id)).to.be.revertedWithCustomError(registry, "NotAuthorized");
    });

    it("logStorage needs a received batch and a location", async () => {
      const { registry, mfr, dist, register, toDistributor } = await loadFixture(deployFixture);
      const id = await register();
      await expect(registry.connect(mfr).logStorage(id, "Plant")).to.be.revertedWithCustomError(registry, "BadStatus").withArgs(Status.Created);
      await toDistributor(id);
      await expect(registry.connect(dist).logStorage(id, "")).to.be.revertedWithCustomError(registry, "EmptyField");
      await expect(registry.connect(dist).logStorage(id, "Warehouse A")).to.emit(registry, "BatchStored").withArgs(id, dist.address, "Warehouse A");
      expect((await registry.getBatch(id)).status).to.equal(Status.Stored);
    });

    it("only a Pharmacy holder can dispense, after which the batch is frozen", async () => {
      const { registry, dist, pharm, register, toDistributor } = await loadFixture(deployFixture);
      const id = await register();
      await toDistributor(id);
      await expect(registry.connect(dist).markDispensed(id)).to.be.revertedWithCustomError(registry, "NotAuthorized");
      await registry.connect(dist).shipBatch(id, pharm.address);
      await registry.connect(pharm).acceptCustody(id);
      await expect(registry.connect(pharm).markDispensed(id)).to.emit(registry, "BatchDispensed").withArgs(id, pharm.address);
      await expect(registry.connect(pharm).logStorage(id, "x")).to.be.revertedWithCustomError(registry, "BadStatus").withArgs(Status.Dispensed);
    });

    it("records every step in the custody trail", async () => {
      const { registry, dist, pharm, register, toDistributor } = await loadFixture(deployFixture);
      const id = await register();
      await toDistributor(id);
      await registry.connect(dist).logStorage(id, "A");
      await registry.connect(dist).shipBatch(id, pharm.address);
      await registry.connect(pharm).acceptCustody(id);
      const trail = await registry.getCustodyTrail(id);
      expect(trail.map((t) => Number(t.status))).to.deep.equal([Status.Created, Status.Shipped, Status.Received, Status.Stored, Status.Shipped, Status.Received]);
      expect(trail[4].from).to.equal(dist.address);
      expect(trail[4].to).to.equal(pharm.address);
    });
  });

  describe("forced states", () => {
    it("markCompromised and markRecalled are callable only by the wired modules", async () => {
      const { registry, reg, register } = await loadFixture(deployFixture);
      const id = await register();
      await expect(registry.connect(reg).markCompromised(id)).to.be.revertedWithCustomError(registry, "NotAuthorized");
      await expect(registry.connect(reg).markRecalled(id)).to.be.revertedWithCustomError(registry, "NotAuthorized");
    });

    it("a recall overrides a breach, and a breach never overrides a recall", async () => {
      const { registry, monitor, compliance, oracle, registerWithRange } = await loadFixture(deployFixture);
      const a = await registerWithRange("A");
      await monitor.connect(oracle).recordReading(a, 120, await nowTs(), ethers.id("p"));
      await expect(compliance.recallBatch(a, "breach", ethers.id("r"))).to.emit(registry, "StatusForced").withArgs(a, Status.Recalled, anyValue);
      expect((await registry.getBatch(a)).status).to.equal(Status.Recalled);

      const b = await registerWithRange("B");
      await compliance.recallBatch(b, "contamination", ethers.id("r"));
      await monitor.connect(oracle).recordReading(b, 120, await nowTs(), ethers.id("p"));
      expect((await registry.getBatch(b)).status).to.equal(Status.Recalled);
    });

    it("a forced state cancels a pending shipment", async () => {
      const { registry, monitor, mfr, dist, oracle, registerWithRange } = await loadFixture(deployFixture);
      const id = await registerWithRange();
      await registry.connect(mfr).shipBatch(id, dist.address);
      await monitor.connect(oracle).recordReading(id, 120, await nowTs(), ethers.id("p"));
      expect((await registry.getBatch(id)).pendingRecipient).to.equal(ethers.ZeroAddress);
      await expect(registry.connect(dist).acceptCustody(id)).to.be.revertedWithCustomError(registry, "BadStatus").withArgs(Status.Compromised);
    });
  });

  describe("reads", () => {
    it("unknown ids revert with UnknownBatch", async () => {
      const { registry } = await loadFixture(deployFixture);
      await expect(registry.getBatch(1)).to.be.revertedWithCustomError(registry, "UnknownBatch");
      await expect(registry.getCustodyTrail(0)).to.be.revertedWithCustomError(registry, "UnknownBatch");
      expect(await registry.batchCount()).to.equal(0);
    });
  });
});

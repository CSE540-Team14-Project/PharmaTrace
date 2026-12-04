// One signer per stakeholder role, for scripts that run on any network.
//
// Local (hardhat / localhost): Hardhat's unlocked accounts #0-#4.
// Testnet (amoy): the deployer is the Regulator, and the other four roles get
// wallets derived deterministically from DEPLOYER_PRIVATE_KEY, so a single key in
// .env is enough and no extra secrets are stored. The custody rules need distinct
// accounts (you cannot ship a batch to yourself), which is why one wallet is not enough.
const ROLES = ["Regulator", "Manufacturer", "Distributor", "Pharmacy", "Oracle"];

function isLocal(hre) {
  return ["hardhat", "localhost"].includes(hre.network.name);
}

/** Derive a throwaway test wallet for `role` from the deployer key. */
function derivedWallet(hre, role) {
  const { ethers } = hre;
  const key = ethers.keccak256(ethers.concat([process.env.DEPLOYER_PRIVATE_KEY, ethers.toUtf8Bytes(`pharmatrace:${role}`)]));
  return new ethers.Wallet(key, ethers.provider);
}

/** { Regulator: signer, Manufacturer: signer, ... } for the current network. */
async function roleSigners(hre) {
  const signers = await hre.ethers.getSigners();
  if (isLocal(hre)) return Object.fromEntries(ROLES.map((r, i) => [r, signers[i]]));
  const out = { Regulator: signers[0] };
  for (const r of ROLES.slice(1)) out[r] = derivedWallet(hre, r);
  return out;
}

module.exports = { ROLES, isLocal, roleSigners };

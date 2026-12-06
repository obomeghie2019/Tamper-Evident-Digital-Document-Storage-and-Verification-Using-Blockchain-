// Blockchain bridge between the Application Layer and the Smart Contract Layer.
// Wraps ethers.js calls to the deployed DocumentRegistry contract so the rest
// of the Express application never touches ethers.js directly.

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const RPC_URL = "http://127.0.0.1:8545";
const contractInfoPath = path.join(__dirname, "contractInfo.json");

let provider, contract, issuerWallets;

function init() {
  if (!fs.existsSync(contractInfoPath)) {
    throw new Error(
      "server/contractInfo.json not found. Run `node scripts/deploy.js` after starting the local chain."
    );
  }
  const { address, abi } = JSON.parse(fs.readFileSync(contractInfoPath, "utf8"));
  provider = new ethers.JsonRpcProvider(RPC_URL);

  // Hardhat's two default, well-known local accounts, used here purely to
  // represent two different authorized issuing parastatals in the demo
  // (e.g. a university registrar vs. a state land registry). In production
  // each institution would hold its own securely managed private key.
  issuerWallets = {
    university: new ethers.Wallet(
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      provider
    ),
    landRegistry: new ethers.Wallet(
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
      provider
    ),
  };

  contract = new ethers.Contract(address, abi, provider);
  return { address };
}

/**
 * Registers a document hash on-chain as a given issuer.
 * @param {"university"|"landRegistry"} issuerKey
 * @param {string} hashBytes32 0x-prefixed SHA-256 hash
 * @param {string} ipfsCID
 * @param {string} documentType
 */
async function registerOnChain(issuerKey, hashBytes32, ipfsCID, documentType) {
  const wallet = issuerWallets[issuerKey];
  if (!wallet) throw new Error("Unknown issuer: " + issuerKey);
  const contractWithSigner = contract.connect(wallet);
  const tx = await contractWithSigner.registerDocument(hashBytes32, ipfsCID, documentType);
  const receipt = await tx.wait();
  return { txHash: receipt.hash, issuerAddress: await wallet.getAddress() };
}

/**
 * Verifies a hash against the on-chain record. Publicly callable -- no signer needed.
 */
async function verifyOnChain(hashBytes32) {
  const [exists, issuer, timestamp, ipfsCID, documentType] = await contract.verifyDocument(
    hashBytes32
  );
  return {
    exists,
    issuer,
    timestamp: Number(timestamp),
    ipfsCID,
    documentType,
  };
}

/** Registers a new signer under a given issuer key so it can call registerOnChain. */
function addIssuerWallet(issuerKey, privateKey) {
  issuerWallets[issuerKey] = new ethers.Wallet(privateKey, provider);
}

function hasIssuerWallet(issuerKey) {
  return Object.prototype.hasOwnProperty.call(issuerWallets, issuerKey);
}

/** Grants an address permission to register documents (admin-only on-chain). */
async function authorizeIssuerOnChain(address) {
  const contractWithSigner = contract.connect(issuerWallets.university); // deployer = contract admin
  const tx = await contractWithSigner.authorizeIssuer(address);
  await tx.wait();
}

/** Revokes a previously authorized issuer address (admin-only on-chain). */
async function revokeIssuerOnChain(address) {
  const contractWithSigner = contract.connect(issuerWallets.university);
  const tx = await contractWithSigner.revokeIssuer(address);
  await tx.wait();
}

module.exports = {
  init,
  registerOnChain,
  verifyOnChain,
  addIssuerWallet,
  hasIssuerWallet,
  authorizeIssuerOnChain,
  revokeIssuerOnChain,
};

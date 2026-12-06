// Deploys the compiled DocumentRegistry contract to the local Hardhat blockchain
// node (http://127.0.0.1:8545) and writes the deployed address + ABI to
// server/contractInfo.json so the Express application layer can talk to it.

const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

async function main() {
  const artifactPath = path.join(__dirname, "..", "artifacts-manual", "DocumentRegistry.json");
  const { abi, bytecode } = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

  const provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
  const deployer = await provider.getSigner(0); // Hardhat account #0 = admin / first authorized issuer

  console.log("Deploying DocumentRegistry from:", await deployer.getAddress());

  const factory = new ethers.ContractFactory(abi, bytecode, deployer);
  const contract = await factory.deploy();
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  console.log("DocumentRegistry deployed at:", address);

  // Also authorize Hardhat account #1 as a second issuing parastatal, for the demo.
  const secondIssuer = await provider.getSigner(1);
  const tx = await contract.authorizeIssuer(await secondIssuer.getAddress());
  await tx.wait();
  console.log("Authorized second issuer:", await secondIssuer.getAddress());

  const outPath = path.join(__dirname, "..", "server", "contractInfo.json");
  fs.writeFileSync(
    outPath,
    JSON.stringify({ address, abi }, null, 2)
  );
  console.log("Wrote contract info -> server/contractInfo.json");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

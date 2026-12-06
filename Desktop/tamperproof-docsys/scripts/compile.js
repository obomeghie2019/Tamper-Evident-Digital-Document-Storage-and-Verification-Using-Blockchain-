// Compiles contracts/DocumentRegistry.sol using the pure-JS `solc` npm package
// and writes ABI + bytecode to artifacts-manual/DocumentRegistry.json.
//
// (Hardhat's own `compile` task tries to download the native solc binary from
// binaries.soliditylang.org, which is outside this environment's network
// allowlist. The npm `solc` package ships a wasm build that works entirely
// from packages already fetched via the npm registry, so we drive it
// directly with the standard-json-input interface instead.)

const fs = require("fs");
const path = require("path");
const solc = require("solc");

const contractPath = path.join(__dirname, "..", "contracts", "DocumentRegistry.sol");
const source = fs.readFileSync(contractPath, "utf8");

const input = {
  language: "Solidity",
  sources: {
    "DocumentRegistry.sol": { content: source },
  },
  settings: {
    outputSelection: {
      "*": { "*": ["abi", "evm.bytecode.object"] },
    },
    optimizer: { enabled: true, runs: 200 },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));

if (output.errors) {
  const fatal = output.errors.filter((e) => e.severity === "error");
  output.errors.forEach((e) => console.log(e.formattedMessage));
  if (fatal.length) {
    console.error("Compilation failed.");
    process.exit(1);
  }
}

const contract = output.contracts["DocumentRegistry.sol"]["DocumentRegistry"];

const outDir = path.join(__dirname, "..", "artifacts-manual");
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, "DocumentRegistry.json"),
  JSON.stringify(
    { abi: contract.abi, bytecode: "0x" + contract.evm.bytecode.object },
    null,
    2
  )
);

console.log("Compiled successfully -> artifacts-manual/DocumentRegistry.json");

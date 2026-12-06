// IPFS Storage Layer (Layer 5)
//
// In production this module would call an IPFS node/gateway (e.g. via
// ipfs-http-client, Infura, or Pinata) to store the document off-chain and
// return a real Content Identifier (CID). Public IPFS/pinning-service
// endpoints are not reachable from this sandboxed environment, so this
// module implements a local, content-addressed store that mirrors IPFS's
// core guarantee -- the "address" of a file IS a hash of its content, so
// identical files always resolve to the identical address, and the file
// cannot be retrieved under an address that doesn't match its own hash.
//
// Swapping this module for a real ipfs-http-client / Pinata SDK call is a
// drop-in change: only add(buffer) and get(cid) need to keep their signatures.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const STORE_DIR = path.join(__dirname, "..", "storage", "ipfs-sim");
fs.mkdirSync(STORE_DIR, { recursive: true });

/**
 * Computes a CID-like content identifier and writes the file to the local
 * content-addressed store if it isn't already present.
 * @param {Buffer} fileBuffer
 * @returns {string} a simulated CID, prefixed "simCID" to make the
 *                    simulation explicit in logs, API responses, and the UI.
 */
function add(fileBuffer) {
  const digest = crypto.createHash("sha256").update(fileBuffer).digest("hex");
  const cid = "simCID" + digest;
  const filePath = path.join(STORE_DIR, digest);
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, fileBuffer);
  }
  return cid;
}

/**
 * Retrieves a file previously added, given its CID.
 * @param {string} cid
 * @returns {Buffer}
 */
function get(cid) {
  const digest = cid.replace(/^simCID/, "");
  const filePath = path.join(STORE_DIR, digest);
  if (!fs.existsSync(filePath)) {
    throw new Error("IPFS layer: no file found for CID " + cid);
  }
  return fs.readFileSync(filePath);
}

module.exports = { add, get };

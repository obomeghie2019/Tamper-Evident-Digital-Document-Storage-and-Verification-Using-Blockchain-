// Hash Generation Engine (Layer 3)
// Computes a SHA-256 cryptographic fingerprint of a document buffer.
// This is the single source of truth used by both the registration
// and verification flows -- identical bytes always produce an identical hash,
// and a single-bit change anywhere in the file produces a completely
// different hash (the "avalanche effect").

const crypto = require("crypto");

/**
 * @param {Buffer} fileBuffer raw bytes of the uploaded document
 * @returns {{hex: string, bytes32: string}} hash in two representations:
 *   - hex: plain 64-character hex string (for display / DB storage)
 *   - bytes32: 0x-prefixed hex (for passing directly to the Solidity contract)
 */
function generateHash(fileBuffer) {
  const hex = crypto.createHash("sha256").update(fileBuffer).digest("hex");
  return { hex, bytes32: "0x" + hex };
}

module.exports = { generateHash };

// Tamper Detection (new)
//
// The blockchain and the Documents table are both keyed by exact SHA-256
// hash -- by design, editing a single byte of a document produces a
// completely different hash, so an altered file can never be found by a
// hash lookup. That's correct for proving authenticity, but it means a
// plain hash-miss can't by itself distinguish "this is a tampered copy of
// a real registered document" from "this file was never registered at
// all". This module closes that gap: when a hash lookup misses, it
// compares the uploaded file's *content* against every registered
// original (whose exact bytes are already kept by ipfsLayer's
// content-addressed store) and reports the closest match, if any is close
// enough to be the same document with edits rather than an unrelated file.
//
// Two comparison strategies are used depending on file size:
//  - Small files (<= SMALL_FILE_LIMIT): exact longest-common-subsequence
//    ratio -- precise, but O(n*m) so only cheap for small inputs.
//  - Larger files: content-defined chunking (a lightweight rolling-hash
//    split, similar in spirit to rsync/rdiff) plus a Dice-coefficient over
//    the two chunk sets. This is O(n) so it scales to any file size
//    (PDFs, Word docs, images), and because chunk boundaries are
//    determined by local content rather than fixed byte offsets, it stays
//    accurate even when an edit shifts everything after it (e.g. replacing
//    a word with one of a different length).

const crypto = require("crypto");
const ipfsLayer = require("./ipfsLayer");

// Below this many shared bytes/chunks (as a fraction of the two files'
// combined size), two files are treated as unrelated rather than "the same
// document, edited".
const SIMILARITY_THRESHOLD = 0.5;

// Use the precise (but O(n*m)) LCS comparison only below this size; larger
// files use the O(n) chunk-based comparison instead, so there is no upper
// size limit on tamper detection.
const SMALL_FILE_LIMIT = 20_000; // bytes

// Target average chunk size for content-defined chunking, in bytes.
const AVG_CHUNK_SIZE = 64;

/** Longest common subsequence length between two buffers (two-row DP, memory-efficient). */
function lcsLength(a, b) {
  const n = a.length;
  const m = b.length;
  let prev = new Uint32Array(m + 1);
  let curr = new Uint32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      curr[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], curr[j - 1]);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[m];
}

/** Exact similarity ratio for small buffers: 2 * LCS / combined length. */
function exactSimilarity(bufA, bufB) {
  if (bufA.length === 0 && bufB.length === 0) return 1;
  const shared = lcsLength(bufA, bufB);
  return (2 * shared) / (bufA.length + bufB.length);
}

/**
 * Splits a buffer into content-defined chunks and returns their hashes.
 * Boundaries are placed wherever a cheap rolling hash of the bytes since
 * the last boundary hits a target pattern, so local edits only disturb
 * chunks near the edit -- everything before and after realigns, unlike
 * fixed-offset blocks.
 */
function chunkHashes(buffer, avgChunkSize = AVG_CHUNK_SIZE) {
  const mask = avgChunkSize - 1; // avgChunkSize should be a power of two
  const hashes = [];
  let start = 0;
  let hash = 0;
  for (let i = 0; i < buffer.length; i++) {
    hash = (hash * 33 + buffer[i]) >>> 0;
    const atBoundary = (hash & mask) === mask;
    const isLast = i === buffer.length - 1;
    if (atBoundary || isLast) {
      hashes.push(crypto.createHash("sha1").update(buffer.subarray(start, i + 1)).digest("hex"));
      start = i + 1;
      hash = 0;
    }
  }
  return hashes;
}

/** Dice-coefficient similarity over two files' content-defined chunk sets. Scales to any file size. */
function chunkSimilarity(bufA, bufB) {
  const hashesA = chunkHashes(bufA);
  const hashesB = chunkHashes(bufB);
  if (hashesA.length === 0 && hashesB.length === 0) return 1;

  const counts = new Map();
  for (const h of hashesA) counts.set(h, (counts.get(h) || 0) + 1);

  let shared = 0;
  for (const h of hashesB) {
    const remaining = counts.get(h) || 0;
    if (remaining > 0) {
      shared += 1;
      counts.set(h, remaining - 1);
    }
  }
  return (2 * shared) / (hashesA.length + hashesB.length);
}

/** Picks the appropriate comparison strategy based on file size. */
function byteSimilarity(bufA, bufB) {
  if (bufA.length <= SMALL_FILE_LIMIT && bufB.length <= SMALL_FILE_LIMIT) {
    return exactSimilarity(bufA, bufB);
  }
  return chunkSimilarity(bufA, bufB);
}

/**
 * Looks for the registered document this upload most likely is a modified
 * copy of. Returns { document, similarity } for the best match at or above
 * the similarity threshold, or null if nothing is a close enough content match.
 *
 * @param {Buffer} uploadedBuffer
 * @param {string} uploadedFilename
 * @param {Array}  documents        rows from dbLayer.allDocuments()
 */
function findLikelySource(uploadedBuffer, uploadedFilename, documents) {
  let best = null;

  for (const doc of documents) {
    let original;
    try {
      original = ipfsLayer.get(doc.ipfs_cid);
    } catch (e) {
      continue; // original bytes missing/unavailable -- skip this candidate
    }

    // Quick prefilter: wildly different sizes are very unlikely to be an
    // edited copy of one another -- skip the (still O(n) but non-trivial)
    // comparison. Skipped entirely for filename matches, since a same-name
    // re-save can legitimately change size a fair amount (e.g. re-exported PDF).
    const sameName = doc.file_name === uploadedFilename;
    const sizeRatio =
      Math.min(uploadedBuffer.length, original.length) /
      Math.max(uploadedBuffer.length, original.length, 1);
    if (!sameName && sizeRatio < 0.4) continue;

    const similarity = byteSimilarity(uploadedBuffer, original);

    // A filename match is a strong signal on its own (someone edited and
    // re-saved the same file); still require a minimal content overlap so a
    // totally different file that happens to share a generic name isn't
    // misreported as "altered".
    const effectiveThreshold = sameName ? Math.min(SIMILARITY_THRESHOLD, 0.3) : SIMILARITY_THRESHOLD;

    if (similarity >= effectiveThreshold && (!best || similarity > best.similarity)) {
      best = { document: doc, similarity };
    }
  }

  return best;
}

module.exports = { findLikelySource, byteSimilarity };

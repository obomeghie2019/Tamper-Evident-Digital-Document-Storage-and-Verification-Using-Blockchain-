# Evaluation summary

- Label: local-hardhat
- Date: 2026-09-24T19:54:08.509Z
- Machine: Intel(R) Core(TM) i7-8565U CPU @ 1.80GHz, 8 threads, 15.8 GB RAM, win32
- Node: v22.11.0
- Target: http://localhost:4000
- RPC: http://127.0.0.1:8545

## Tamper detection

- Base documents registered: 19; tampered submissions: 190; alteration types: 10
- **Detection (result ≠ Verified): 190/190 = 100.0%**
- Label as expected (Altered, or Not found for full replacement): 181/190 = 95.3%
- Control, unchanged original reported Verified: 18/19 (false positives: 1)
- Control, never-registered file reported Not found/Not verified: 5/5

| Alteration type | Trials | Detected (not Verified) | Label as expected |
|---|---|---|---|
| byte_flip_first | 19 | 19 | 18 |
| byte_flip_middle | 19 | 19 | 18 |
| byte_flip_last | 19 | 19 | 18 |
| append_byte | 19 | 19 | 18 |
| append_newline | 19 | 19 | 18 |
| truncate_1byte | 19 | 19 | 18 |
| truncate_1KB | 19 | 19 | 18 |
| zero_16_bytes | 19 | 19 | 18 |
| digit_change | 19 | 19 | 18 |
| full_replacement_same_name | 19 | 19 | 19 |

**Paste-ready:** Tampering was simulated on 19 registered documents using 10 alteration types (190 altered submissions in total). 190 of 190 (100.0%) produced a hash mismatch and were not reported as verified; 181 were assigned the Altered label. Unchanged originals were verified in 18 of 19 cases.

## Functional checks (automated subset)

| No. | Test | Observed | Status |
|---|---|---|---|
| 7 | Unauthorised access to admin route | HTTP 404 | CHECK: route not found, fix CFG.adminRoute |
| 3 | Registration returns success | HTTP 200 | Pass |
| 4 | Duplicate registration rejected | HTTP 400: {"error":"execution reverted: \"DocumentRegistry: document already registered\"  | Pass |
| 8 | IPFS retrieval | CID simCID0f82a3abbcc2a07c015c2726748d5efbcafa1a5718dffdcaa41c72cff7662842 is simulated | SKIPPED (IPFS is simulated, see note) |
| 10 | Five simultaneous uploads | 1/5 registered, 1/5 verified afterwards | FAIL |

Tests 1, 2, 5, 6 and 9 are covered by the tamper/perf runs and your Hardhat unit tests; test 9 (wallet connection) is a manual MetaMask check.

## Performance (local-hardhat)

**WARNING: CIDs look simulated (simCID...). IPFS timings are not real Pinata timings.**

| Metric | Result |
|---|---|
| Local SHA-256 hashing (Node, all sizes) | 0.03 ± 0.03 s (min 0.00, max 0.10, n = 30) |
| Direct Pinata upload (needs PINATA_JWT) | n/a |
| End-to-end registration request (hash + IPFS + chain + DB) | 0.31 ± 0.10 s (min 0.18, max 0.54, n = 30) |
| Gas per registration (needs RPC_URL or gasUsed in response) | 209793 ± 2 (min 209781, max 209793, n = 30) |
| Verification latency, sequential | 0.12 ± 0.08 s (min 0.03, max 0.30, n = 30) |
| Verification latency, 50 concurrent x 5 rounds | 0.37 ± 0.12 s (min 0.20, max 0.52, n = 250); p95 0.52 s |
| Concurrent-round errors (non-200 or not Verified) | 0, 0, 0, 0, 0 |
| Concurrent-round wall time (s) | 0.48, 0.56, 0.30, 0.27, 0.57 |

Registration by file size:

| Size | n | End-to-end registration |
|---|---|---|
| 0.1 MB | 7 | 0.24 ± 0.02 s (min 0.21, max 0.28, n = 7) |
| 1.0 MB | 8 | 0.24 ± 0.04 s (min 0.18, max 0.29, n = 8) |
| 5.0 MB | 8 | 0.35 ± 0.07 s (min 0.27, max 0.43, n = 8) |
| 9.0 MB | 7 | 0.42 ± 0.08 s (min 0.33, max 0.54, n = 7) |

Note: blockchain confirmation time is not measured separately by this script. Either have your backend return `timings` and `gasUsed` (see README), or estimate it as end-to-end registration minus Pinata time minus hashing.

#!/usr/bin/env node
/**
 * Automated evaluation harness: tamper detection, functional checks, performance.
 * Requires Node 18+ (built-in fetch/FormData). No npm packages needed.
 *
 *   node evaluate.js probe                 # 1st step: shows raw API responses so you can fix CFG below
 *   node evaluate.js tamper                # tamper-detection experiment
 *   node evaluate.js functional            # unauthorised access, IPFS retrieval, concurrent uploads
 *   node evaluate.js perf                  # register/verify timing, gas, 50-concurrent load
 *   node evaluate.js all                   # everything
 *
 * Options: --docs 20 --reg-trials 30 --ver-trials 30 --rounds 5 --conc 50
 * Env:     BASE, LABEL, APP_USER, APP_PASS (or TOKEN), RPC_URL, PINATA_JWT, GATEWAY
 * Results are written to ./results/<LABEL>-<timestamp>/ (CSV files + summary.md).
 */
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const { performance } = require('perf_hooks');

// ===================== CONFIG: edit to match your API =====================
const CFG = {
  base: process.env.BASE || 'http://localhost:4000',
  label: process.env.LABEL || 'unlabelled',        // e.g. 'sepolia-pinata' or 'local-hardhat'
  login: { route: '/api/auth/login', body: u => ({ username: u.user, password: u.pass }) },
  register: {
    route: '/api/register', fileField: 'document',   // from start_setup.sh
    fields: { issuerKey: 'university', issuerName: 'University of Lagos Registry',
              issuerEmail: 'registry@unilag.edu.ng', documentType: 'Bachelor Degree Certificate' },
  },
  verify: { route: '/api/verify', fileField: 'document' },
  adminRoute: '/api/admin/institutions',           // set to the route admin.html calls (DevTools > Network); must reject unauthenticated calls
  gateway: process.env.GATEWAY || 'https://gateway.pinata.cloud/ipfs/',
  rpc: process.env.RPC_URL || '',                  // JSON-RPC endpoint, used to read gasUsed from receipts
  pinataJwt: process.env.PINATA_JWT || '',         // optional: times a direct Pinata upload
  perfSizes: [100e3, 1e6, 5e6, 9e6],               // bytes; keep under your upload limit
  perfExt: '.pdf',                                 // extension accepted by your upload validation
  pauseMs: 1000,                                   // pause between sequential chain writes
};
// ==========================================================================

const args = process.argv.slice(2);
const cmd = args[0] || 'help';
const opt = (k, d) => { const i = args.indexOf('--' + k); return i > -1 ? Number(args[i + 1]) : d; };
const O = { docs: opt('docs', 20), regTrials: opt('reg-trials', 30), verTrials: opt('ver-trials', 30),
            rounds: opt('rounds', 5), conc: opt('conc', 50) };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const sec = v => (v / 1000).toFixed(2);
let AUTH = {};
const REPORT = [];
const RUN_DIR = path.join('results', `${CFG.label}-${new Date().toISOString().replace(/[:.]/g, '-')}`);

// ---------- statistics / output helpers ----------
function stats(a) {
  a = a.filter(x => typeof x === 'number' && !isNaN(x));
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), n = s.length, m = s.reduce((p, c) => p + c, 0) / n;
  const sd = n > 1 ? Math.sqrt(s.reduce((p, c) => p + (c - m) ** 2, 0) / (n - 1)) : 0;
  return { n, mean: m, sd, min: s[0], p95: s[Math.min(n - 1, Math.ceil(n * 0.95) - 1)], max: s[n - 1] };
}
const fmt = st => st ? `${sec(st.mean)} ± ${sec(st.sd)} s (min ${sec(st.min)}, max ${sec(st.max)}, n = ${st.n})` : 'n/a';
function writeCsv(name, headers, rows) {
  fs.mkdirSync(RUN_DIR, { recursive: true });
  const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  fs.writeFileSync(path.join(RUN_DIR, name), [headers.join(','), ...rows.map(r => headers.map(h => esc(r[h])).join(','))].join('\n'));
}
function mdTable(headers, rows) {
  return ['| ' + headers.join(' | ') + ' |', '|' + headers.map(() => '---').join('|') + '|', ...rows.map(r => '| ' + r.join(' | ') + ' |')].join('\n');
}
function deepFind(obj, re) {
  if (!obj || typeof obj !== 'object') return undefined;
  for (const [k, v] of Object.entries(obj)) {
    if (re.test(k) && v !== null && typeof v !== 'object') return v;
    if (re.test(k) && typeof v === 'object') return v;
    const f = deepFind(v, re); if (f !== undefined) return f;
  }
}

// ---------- HTTP ----------
async function login() {
  if (process.env.TOKEN) { AUTH = { Authorization: 'Bearer ' + process.env.TOKEN }; return; }
  const res = await fetch(CFG.base + CFG.login.route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(CFG.login.body({ user: process.env.APP_USER, pass: process.env.APP_PASS })),
  });
  const j = await res.json().catch(() => ({}));
  const token = j.token || j.accessToken || j.jwt;
  const cookie = (res.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).join('; ');
  AUTH = {};
  if (token) AUTH.Authorization = 'Bearer ' + token;
  if (cookie) AUTH.Cookie = cookie;
  if (!res.ok || (!token && !cookie)) throw new Error(`Login failed (${res.status}): ${JSON.stringify(j)}. Set APP_USER/APP_PASS or TOKEN.`);
}
async function post(route, fileField, buf, name, extra = {}) {
  const fd = new FormData();
  fd.append(fileField, new Blob([buf]), name);
  for (const [k, v] of Object.entries(extra)) fd.append(k, v);
  const t0 = performance.now();
  try {
    const res = await fetch(CFG.base + route, { method: 'POST', headers: AUTH, body: fd });
    const text = await res.text(); const ms = performance.now() - t0;
    let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: res.status, ok: res.ok, ms, json, text };
  } catch (e) {
    return { status: 0, ok: false, ms: performance.now() - t0, json: { error: String(e) }, text: String(e) };
  }
}
const register = (buf, name) => post(CFG.register.route, CFG.register.fileField, buf, name, CFG.register.fields);
const verify = (buf, name) => post(CFG.verify.route, CFG.verify.fileField, buf, name);

// Maps an API response to verified | altered | not_found | unknown. Adjust if your wording differs.
function classify(r) {
  const j = r.json || {};
  const field = String(j.result ?? j.status ?? j.verdict ?? j.state ?? '').toLowerCase();
  const p = field || JSON.stringify(j).toLowerCase();
  if (/\b(altered|tampered|modified)\b|tamper/.test(p)) return 'altered';
  if (/not[ _-]?verified|not[ _-]?found|unregistered|no match/.test(p)) return 'not_found';
  if (/verified|authentic|valid/.test(p)) return 'verified';
  return 'unknown';
}
function extract(r) {
  const s = JSON.stringify(r.json || {});
  return {
    tx: deepFind(r.json, /^(tx_?hash|transaction_?hash|blockchain_?tx(id|_?hash)?)$/i) || (s.match(/0x[a-fA-F0-9]{64}/) || [])[0],
    cid: deepFind(r.json, /^(ipfs_?cid|cid)$/i) || (s.match(/\bsimCID[0-9a-fA-F]+|\bQm[1-9A-HJ-NP-Za-km-z]{44}|\bbafy[a-z2-7]{40,}/) || [])[0],
    gas: deepFind(r.json, /^gas_?used$/i),
    timings: deepFind(r.json, /^timings$/i),
  };
}
async function receiptGas(tx) {
  if (!CFG.rpc || !tx) return null;
  for (let i = 0; i < 12; i++) {
    try {
      const r = await fetch(CFG.rpc, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [tx] }) }).then(x => x.json());
      if (r.result) return parseInt(r.result.gasUsed, 16);
    } catch {}
    await sleep(1500);
  }
  return null;
}
async function pinataMs(buf, name) {
  if (!CFG.pinataJwt) return null;
  const fd = new FormData(); fd.append('file', new Blob([buf]), name);
  const t = performance.now();
  try {
    const r = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', { method: 'POST', headers: { Authorization: 'Bearer ' + CFG.pinataJwt }, body: fd });
    await r.text(); return r.ok ? performance.now() - t : null;
  } catch { return null; }
}

// ---------- test documents ----------
function synthDoc(i) {
  const nonce = crypto.randomBytes(6).toString('hex');
  const text = `CERTIFICATE OF OCCUPANCY\nReference: ${nonce}\nPlot number: ${1000 + i}\nHolder: Test Holder ${i}\n` +
    `Area: 500 sqm\nIssued: 2026-09-${String(10 + (i % 15)).padStart(2, '0')}\n` + 'This is synthetic test content. '.repeat(60);
  return { name: `synthetic-${i}-${nonce}.txt`, buf: Buffer.from(text) };
}
function randomFile(size, tag) {
  const buf = Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(size), Buffer.from('\n%%EOF')]);
  return { name: `perf-${tag}-${crypto.randomBytes(4).toString('hex')}${CFG.perfExt}`, buf };
}
function corpus(n) {
  const docs = [];
  if (fs.existsSync('samples')) {
    for (const f of fs.readdirSync('samples')) {
      const p = path.join('samples', f);
      if (fs.statSync(p).isFile()) docs.push({ name: f, buf: fs.readFileSync(p), real: true });
    }
  }
  for (let i = 0; docs.length < n; i++) docs.push(synthDoc(i));
  return docs.slice(0, Math.max(n, docs.filter(d => d.real).length));
}
const flip = (b, i) => { const c = Buffer.from(b); c[i] ^= 1; return c; };
const VARIANTS = {
  byte_flip_first: b => flip(b, 0),
  byte_flip_middle: b => flip(b, b.length >> 1),
  byte_flip_last: b => flip(b, b.length - 1),
  append_byte: b => Buffer.concat([b, Buffer.from(' ')]),
  append_newline: b => Buffer.concat([b, Buffer.from('\n')]),
  truncate_1byte: b => b.subarray(0, b.length - 1),
  truncate_1KB: b => b.subarray(0, Math.max(1, b.length - 1024)),
  zero_16_bytes: b => { const c = Buffer.from(b), m = b.length >> 1; c.fill(0, m, Math.min(b.length, m + 16)); return c; },
  digit_change: b => { const s = b.toString('latin1'); if (!/[0-9]/.test(s)) return null; return Buffer.from(s.replace(/[0-9]/, d => String((+d + 1) % 10)), 'latin1'); },
  full_replacement_same_name: b => crypto.randomBytes(b.length),
};

// ================= COMMAND: probe =================
async function cmdProbe() {
  const d = synthDoc(0);
  console.log('Registering one synthetic document...');
  const reg = await register(d.buf, d.name);
  if (reg.status === 401 || reg.status === 403) console.log('>> Register was refused: the API needs a login. Set APP_USER/APP_PASS (and fix CFG.login) or TOKEN.');
  console.log('REGISTER status', reg.status, '\n', JSON.stringify(reg.json, null, 2), '\nExtracted:', extract(reg));
  const show = async (label, buf, name) => {
    const r = await verify(buf, name);
    console.log(`\nVERIFY (${label}) status ${r.status} -> classified as: ${classify(r)}\n`, JSON.stringify(r.json, null, 2));
  };
  await show('original, expect verified', d.buf, d.name);
  await show('1 byte flipped, expect altered', VARIANTS.byte_flip_middle(d.buf), d.name);
  await show('never registered, expect not_found', crypto.randomBytes(2048), 'unregistered.txt');
  console.log('\nIf any classification above is "unknown" or wrong, edit classify() or the CFG routes/field names.');
}

// ================= COMMAND: tamper =================
async function cmdTamper() {
  const docs = corpus(O.docs), rows = [];
  console.log(`Tamper test on ${docs.length} documents...`);
  for (const [i, d] of docs.entries()) {
    const reg = await register(d.buf, d.name);
    if (!reg.ok && !/already|duplicate/i.test(reg.text)) { console.warn(`  register failed for ${d.name}: ${reg.status} ${reg.text.slice(0, 150)}`); continue; }
    await sleep(CFG.pauseMs);
    const push = (kind, variant, expected, r) => { const got = classify(r);
      rows.push({ doc: d.name, size: d.buf.length, kind, variant, expected, got, detected: kind === 'tamper' ? got !== 'verified' : '',
        label_ok: got === expected, ms: r.ms.toFixed(0) }); };
    push('control_original', 'resubmit_unchanged', 'verified', await verify(d.buf, d.name));
    for (const [v, fn] of Object.entries(VARIANTS)) {
      const t = fn(d.buf);
      if (!t || sha256(t) === sha256(d.buf)) continue;
      push('tamper', v, v.startsWith('full_replacement') ? 'not_found' : 'altered', await verify(t, d.name)); // labelling is similarity-based; a full replacement should look unregistered
    }
    process.stdout.write(`  ${i + 1}/${docs.length}\r`);
  }
  for (let i = 0; i < 5; i++) {
    const b = crypto.randomBytes(2048 + i);
    rows.push({ doc: `unregistered-${i}.bin`, size: b.length, kind: 'control_unregistered', variant: 'never_registered', expected: 'not_found',
      got: '', detected: '', label_ok: '', ms: '' });
    const r = await verify(b, `unregistered-${i}.bin`); const last = rows[rows.length - 1];
    last.got = classify(r); last.label_ok = last.got === 'not_found'; last.ms = r.ms.toFixed(0);
  }
  writeCsv('tamper.csv', ['doc', 'size', 'kind', 'variant', 'expected', 'got', 'detected', 'label_ok', 'ms'], rows);

  const t = rows.filter(r => r.kind === 'tamper'), det = t.filter(r => r.detected === true).length;
  const lab = t.filter(r => r.label_ok === true).length;
  const co = rows.filter(r => r.kind === 'control_original'), cu = rows.filter(r => r.kind === 'control_unregistered');
  const unknown = rows.filter(r => r.got === 'unknown').length;
  const types = Object.keys(VARIANTS);
  const perVar = types.map(v => { const x = t.filter(r => r.variant === v); return [v, x.length, x.filter(r => r.detected === true).length, x.filter(r => r.label_ok === true).length]; }).filter(r => r[1]);
  REPORT.push(`## Tamper detection\n\n` +
    `- Base documents registered: ${new Set(t.map(r => r.doc)).size}; tampered submissions: ${t.length}; alteration types: ${perVar.length}\n` +
    `- **Detection (result ≠ Verified): ${det}/${t.length} = ${(100 * det / t.length).toFixed(1)}%**\n` +
    `- Label as expected (Altered, or Not found for full replacement): ${lab}/${t.length} = ${(100 * lab / t.length).toFixed(1)}%\n` +
    `- Control, unchanged original reported Verified: ${co.filter(r => r.label_ok === true).length}/${co.length} (false positives: ${co.filter(r => r.got !== 'verified').length})\n` +
    `- Control, never-registered file reported Not found/Not verified: ${cu.filter(r => r.label_ok === true).length}/${cu.length}\n` +
    (unknown ? `- WARNING: ${unknown} responses classified 'unknown'. Fix classify().\n` : '') + '\n' +
    mdTable(['Alteration type', 'Trials', 'Detected (not Verified)', 'Label as expected'], perVar.map(r => r.map(String))) +
    `\n\n**Paste-ready:** Tampering was simulated on ${new Set(t.map(r => r.doc)).size} registered documents using ${perVar.length} alteration types (${t.length} altered submissions in total). ${det} of ${t.length} (${(100 * det / t.length).toFixed(1)}%) produced a hash mismatch and were not reported as verified; ${lab} were assigned the Altered label. Unchanged originals were verified in ${co.filter(r => r.label_ok === true).length} of ${co.length} cases.\n`);
  console.log(`\nTamper: detected ${det}/${t.length}, labelled altered ${lab}/${t.length}`);
}

// ================= COMMAND: functional =================
async function cmdFunctional() {
  const out = [];
  // Test 7: unauthorised access
  try {
    const r = await fetch(CFG.base + CFG.adminRoute, { redirect: 'manual' });
    const denied = [301, 302, 303, 307, 308, 401, 403].includes(r.status);
    out.push(['7', 'Unauthorised access to admin route', `HTTP ${r.status}`, r.status === 404 ? 'CHECK: route not found, fix CFG.adminRoute' : denied ? 'Pass' : 'FAIL']);
  } catch (e) { out.push(['7', 'Unauthorised access', String(e), 'ERROR']); }
  // Tests 3, 4, 8: registration, duplicate rejection, IPFS retrieval
  const d = synthDoc(900), reg = await register(d.buf, d.name), x = extract(reg);
  out.push(['3', 'Registration returns success', `HTTP ${reg.status}`, reg.ok ? 'Pass' : 'FAIL']);
  await sleep(CFG.pauseMs);
  const dup = await register(d.buf, d.name);
  out.push(['4', 'Duplicate registration rejected', `HTTP ${dup.status}: ${dup.text.slice(0, 80)}`, (!dup.ok || /already|duplicate/i.test(dup.text)) ? 'Pass' : 'FAIL']);
  if (!x.cid) out.push(['8', 'IPFS retrieval', 'no CID found in response', 'SKIPPED']);
  else if (/^simCID/i.test(String(x.cid))) out.push(['8', 'IPFS retrieval', `CID ${x.cid} is simulated`, 'SKIPPED (IPFS is simulated, see note)']);
  else {
    let ok = false, note = '';
    for (let i = 0; i < 3 && !ok; i++) {
      try { const g = await fetch(CFG.gateway + x.cid); const b = Buffer.from(await g.arrayBuffer()); ok = g.ok && sha256(b) === sha256(d.buf); note = `HTTP ${g.status}`; } catch (e) { note = String(e); }
      if (!ok) await sleep(2000);
    }
    out.push(['8', 'IPFS retrieval matches upload', note, ok ? 'Pass' : 'FAIL']);
  }
  // Test 10: concurrent uploads
  const five = Array.from({ length: 5 }, (_, i) => synthDoc(910 + i));
  const regs = await Promise.all(five.map(f => register(f.buf, f.name)));
  await sleep(CFG.pauseMs);
  const vers = await Promise.all(five.map(f => verify(f.buf, f.name)));
  const okReg = regs.filter(r => r.ok).length, okVer = vers.filter(r => classify(r) === 'verified').length;
  out.push(['10', 'Five simultaneous uploads', `${okReg}/5 registered, ${okVer}/5 verified afterwards`, okReg === 5 && okVer === 5 ? 'Pass' : 'FAIL']);
  REPORT.push('## Functional checks (automated subset)\n\n' + mdTable(['No.', 'Test', 'Observed', 'Status'], out) +
    '\n\nTests 1, 2, 5, 6 and 9 are covered by the tamper/perf runs and your Hardhat unit tests; test 9 (wallet connection) is a manual MetaMask check.\n');
  console.table(out.map(r => ({ No: r[0], Test: r[1], Observed: r[2], Status: r[3] })));
}

// ================= COMMAND: perf =================
async function cmdPerf() {
  const regRows = [], registered = [];
  console.log(`Registration timing: 1 warm-up + ${O.regTrials} trials...`);
  for (let i = 0; i <= O.regTrials; i++) {
    const size = CFG.perfSizes[i % CFG.perfSizes.length], f = randomFile(size, i);
    const th = performance.now(); const h = sha256(f.buf); const hashMs = performance.now() - th;
    const pin = await pinataMs(f.buf, f.name);
    const r = await register(f.buf, f.name), x = extract(r);
    let gas = x.gas ? Number(x.gas) : null; if (!gas && r.ok) gas = await receiptGas(x.tx);
    if (i > 0) regRows.push({ trial: i, size_bytes: f.buf.length, hash_ms: hashMs.toFixed(1), pinata_direct_ms: pin?.toFixed(0) ?? '', register_total_ms: r.ms.toFixed(0),
      gas_used: gas ?? '', status: r.status, cid: x.cid ?? '', server_timings: x.timings ? JSON.stringify(x.timings) : '' });
    if (r.ok) registered.push(f);
    process.stdout.write(`  ${i}/${O.regTrials}\r`); await sleep(CFG.pauseMs);
  }
  writeCsv('perf-register.csv', ['trial', 'size_bytes', 'hash_ms', 'pinata_direct_ms', 'register_total_ms', 'gas_used', 'status', 'cid', 'server_timings'], regRows);

  console.log(`\nVerification timing: ${O.verTrials} sequential + ${O.rounds}x${O.conc} concurrent...`);
  const pool = registered.length ? registered : [synthDoc(0)];
  const verRows = [];
  await verify(pool[0].buf, pool[0].name); // warm-up
  for (let i = 0; i < O.verTrials; i++) {
    const f = pool[i % pool.length], r = await verify(f.buf, f.name);
    verRows.push({ mode: 'sequential', trial: i + 1, size_bytes: f.buf.length, latency_ms: r.ms.toFixed(0), status: r.status, result: classify(r) });
  }
  const small = pool.reduce((a, b) => (a.buf.length <= b.buf.length ? a : b)), roundInfo = [];
  for (let k = 0; k < O.rounds; k++) {
    const t0 = performance.now();
    const rs = await Promise.all(Array.from({ length: O.conc }, () => verify(small.buf, small.name)));
    const wall = performance.now() - t0;
    rs.forEach((r, j) => verVerRow(verRows, k, j, small, r));
    roundInfo.push({ wall, errors: rs.filter(r => !r.ok || classify(r) !== 'verified').length });
    await sleep(500);
  }
  writeCsv('perf-verify.csv', ['mode', 'trial', 'size_bytes', 'latency_ms', 'status', 'result'], verRows);

  const R = k => regRows.map(r => Number(r[k])).filter(v => !isNaN(v) && v !== '');
  const gasS = stats(regRows.map(r => Number(r.gas_used)).filter(v => v > 0));
  const hashS = stats(R('hash_ms')), pinS = stats(regRows.map(r => Number(r.pinata_direct_ms)).filter(v => v > 0));
  const totS = stats(regRows.filter(r => r.status === 200 || r.status === 201).map(r => Number(r.register_total_ms)));
  const seqS = stats(verRows.filter(r => r.mode === 'sequential').map(r => Number(r.latency_ms)));
  const conS = stats(verRows.filter(r => r.mode === 'concurrent').map(r => Number(r.latency_ms)));
  const bySize = CFG.perfSizes.map(s => { const x = regRows.filter(r => Math.abs(r.size_bytes - s) < 200 && (r.status === 200 || r.status === 201));
    return [(s / 1e6).toFixed(1) + ' MB', String(x.length), fmt(stats(x.map(r => Number(r.register_total_ms))))]; });
  const simulated = regRows.some(r => /^simCID/i.test(r.cid));
  REPORT.push(`## Performance (${CFG.label})\n\n` + (simulated ? '**WARNING: CIDs look simulated (simCID...). IPFS timings are not real Pinata timings.**\n\n' : '') +
    mdTable(['Metric', 'Result'], [
      ['Local SHA-256 hashing (Node, all sizes)', fmt(hashS)],
      ['Direct Pinata upload (needs PINATA_JWT)', fmt(pinS)],
      ['End-to-end registration request (hash + IPFS + chain + DB)', fmt(totS)],
      ['Gas per registration (needs RPC_URL or gasUsed in response)', gasS ? `${Math.round(gasS.mean)} ± ${Math.round(gasS.sd)} (min ${gasS.min}, max ${gasS.max}, n = ${gasS.n})` : 'n/a'],
      ['Verification latency, sequential', fmt(seqS)],
      [`Verification latency, ${O.conc} concurrent x ${O.rounds} rounds`, fmt(conS) + (conS ? `; p95 ${sec(conS.p95)} s` : '')],
      ['Concurrent-round errors (non-200 or not Verified)', roundInfo.map(r => r.errors).join(', ')],
      ['Concurrent-round wall time (s)', roundInfo.map(r => sec(r.wall)).join(', ')],
    ]) + '\n\nRegistration by file size:\n\n' + mdTable(['Size', 'n', 'End-to-end registration'], bySize) +
    '\n\nNote: blockchain confirmation time is not measured separately by this script. Either have your backend return `timings` and `gasUsed` (see README), or estimate it as end-to-end registration minus Pinata time minus hashing.\n');
  console.log('Perf done. Verification (sequential):', fmt(seqS));
}
function verVerRow(rows, round, j, f, r) {
  rows.push({ mode: 'concurrent', trial: `${round + 1}.${j + 1}`, size_bytes: f.buf.length, latency_ms: r.ms.toFixed(0), status: r.status, result: classify(r) });
}

// ================= main =================
(async () => {
  if (cmd === 'help' || !['probe', 'tamper', 'functional', 'perf', 'all'].includes(cmd)) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace('#!/usr/bin/env node\n', '')); return;
  }
  if (process.env.TOKEN || process.env.APP_USER) await login();
  else console.log('No APP_USER/TOKEN set: skipping login (assuming /api/register and /api/verify are open, as in start_setup.sh).');
  console.log(`Ready. Target ${CFG.base}, label "${CFG.label}", Node ${process.version}`);
  if (cmd === 'probe') return cmdProbe();
  if (cmd === 'tamper' || cmd === 'all') await cmdTamper();
  if (cmd === 'functional' || cmd === 'all') await cmdFunctional();
  if (cmd === 'perf' || cmd === 'all') await cmdPerf();
  const env = `# Evaluation summary\n\n- Label: ${CFG.label}\n- Date: ${new Date().toISOString()}\n- Machine: ${os.cpus()[0].model}, ${os.cpus().length} threads, ${(os.totalmem() / 2 ** 30).toFixed(1)} GB RAM, ${os.platform()}\n- Node: ${process.version}\n- Target: ${CFG.base}\n- RPC: ${CFG.rpc || 'not set'}\n\n`;
  fs.mkdirSync(RUN_DIR, { recursive: true });
  fs.writeFileSync(path.join(RUN_DIR, 'summary.md'), env + REPORT.join('\n'));
  console.log(`\nResults written to ${RUN_DIR}/ (summary.md plus CSV files)`);
})().catch(e => { console.error('FATAL:', e.message); process.exit(1); });

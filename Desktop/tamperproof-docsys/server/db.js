// Database Layer (Layer 6)
//
// Lightweight relational database storing application-level metadata only.
// The authoritative proof of document authenticity always lives on the
// blockchain (Layer 4); this database is a queryable index over it, so it
// can safely be rebuilt from on-chain events if it is ever lost.
//
// SQLite is used here for zero-configuration portability in a demo/academic
// context; the schema (see below) is intentionally simple enough to port
// directly to PostgreSQL for production, as specified in Chapter Three.

const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");

// Ensure the data directory exists before initializing the database
const dataDir = path.join(__dirname, "..", "data");
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new Database(path.join(dataDir, "docsys.db"));
db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS Users (
  user_id INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('issuer','verifier','admin')),
  wallet_address TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS Documents (
  document_id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES Users(user_id),
  file_name TEXT NOT NULL,
  document_type TEXT,
  sha256_hash TEXT NOT NULL UNIQUE,
  ipfs_cid TEXT NOT NULL,
  blockchain_txid TEXT,
  upload_date TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS Verification_Logs (
  verification_id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER REFERENCES Documents(document_id),
  submitted_hash TEXT NOT NULL,
  requester_id INTEGER REFERENCES Users(user_id),
  result TEXT NOT NULL CHECK(result IN ('verified','not_verified','not_found','altered')),
  verification_time TEXT DEFAULT (datetime('now'))
);
`);

// Migration: older databases created before tamper-detection was added only
// allow ('verified','not_verified','not_found') in Verification_Logs.result.
// SQLite can't alter a CHECK constraint in place, so rebuild the table if needed.
const existingLogsTable = db
  .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='Verification_Logs'")
  .get();
if (existingLogsTable && !existingLogsTable.sql.includes("'altered'")) {
  db.exec(`
    ALTER TABLE Verification_Logs RENAME TO Verification_Logs_old;
    CREATE TABLE Verification_Logs (
      verification_id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id INTEGER REFERENCES Documents(document_id),
      submitted_hash TEXT NOT NULL,
      requester_id INTEGER REFERENCES Users(user_id),
      result TEXT NOT NULL CHECK(result IN ('verified','not_verified','not_found','altered')),
      verification_time TEXT DEFAULT (datetime('now'))
    );
    INSERT INTO Verification_Logs (verification_id, document_id, submitted_hash, requester_id, result, verification_time)
      SELECT verification_id, document_id, submitted_hash, requester_id, result, verification_time FROM Verification_Logs_old;
    DROP TABLE Verification_Logs_old;
  `);
  console.log("== Migrated Verification_Logs to allow 'altered' results ==");
}

function getOrCreateUser({ full_name, email, role, wallet_address }) {
  const existing = db.prepare("SELECT * FROM Users WHERE email = ?").get(email);
  if (existing) return existing;
  const info = db
    .prepare(
      "INSERT INTO Users (full_name, email, role, wallet_address) VALUES (?,?,?,?)"
    )
    .run(full_name, email, role, wallet_address || null);
  return db.prepare("SELECT * FROM Users WHERE user_id = ?").get(info.lastInsertRowid);
}

function insertDocument({ user_id, file_name, document_type, sha256_hash, ipfs_cid, blockchain_txid }) {
  const info = db
    .prepare(
      `INSERT INTO Documents (user_id, file_name, document_type, sha256_hash, ipfs_cid, blockchain_txid)
       VALUES (?,?,?,?,?,?)`
    )
    .run(user_id, file_name, document_type, sha256_hash, ipfs_cid, blockchain_txid);
  return db.prepare("SELECT * FROM Documents WHERE document_id = ?").get(info.lastInsertRowid);
}

function findDocumentByHash(sha256_hash) {
  return db.prepare("SELECT * FROM Documents WHERE sha256_hash = ?").get(sha256_hash);
}

function logVerification({ document_id, submitted_hash, requester_id, result }) {
  db.prepare(
    `INSERT INTO Verification_Logs (document_id, submitted_hash, requester_id, result)
     VALUES (?,?,?,?)`
  ).run(document_id || null, submitted_hash, requester_id || null, result);
}

function allVerificationLogs() {
  return db
    .prepare(
      `SELECT vl.*, d.file_name FROM Verification_Logs vl
       LEFT JOIN Documents d ON d.document_id = vl.document_id
       ORDER BY vl.verification_id DESC`
    )
    .all();
}

function allDocuments() {
  return db.prepare("SELECT * FROM Documents ORDER BY document_id DESC").all();
}

module.exports = {
  db,
  getOrCreateUser,
  insertDocument,
  findDocumentByHash,
  logVerification,
  allVerificationLogs,
  allDocuments,
};
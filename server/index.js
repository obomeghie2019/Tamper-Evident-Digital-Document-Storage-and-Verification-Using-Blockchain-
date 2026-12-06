// Application Layer (Layer 2)
//
// Backend server that handles business logic, request routing, and
// orchestration between the User Interface Layer (Layer 1, served statically
// from /public) and the Hash Generation Engine, Blockchain Smart Contract
// Layer, IPFS Storage Layer, and Database Layer described in Chapter Three.

const path = require("path");
const express = require("express");
const multer = require("multer");

const { generateHash } = require("./hashEngine");
const ipfsLayer = require("./ipfsLayer");
const blockchain = require("./blockchain");
const dbLayer = require("./db");
const auth = require("./auth");
const institutions = require("./institutions");
const tamperDetection = require("./similarity");

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

const { address: contractAddress } = blockchain.init();

// Re-authorize any previously added institutions on the freshly deployed
// contract (the local Hardhat chain -- and therefore its authorization
// list -- resets every time run_demo.sh restarts it).
(async () => {
  for (const inst of institutions.listActiveWithKeys()) {
    if (!inst.privateKey) continue;
    blockchain.addIssuerWallet(inst.issuer_key, inst.privateKey);
    try {
      await blockchain.authorizeIssuerOnChain(inst.wallet_address);
    } catch (err) {
      console.error(`Failed to re-authorize institution "${inst.name}":`, err.message);
    }
  }
})();

// ---------------------------------------------------------------------------
// POST /api/register
// Document Management Module + Hash Generation Engine + Blockchain Module +
// IPFS Storage Layer + Database Layer, orchestrated together.
// ---------------------------------------------------------------------------
app.post("/api/register", upload.single("document"), async (req, res) => {
  try {
    const { issuerName, issuerEmail, issuerKey, documentType } = req.body;
    if (!req.file) return res.status(400).json({ error: "No document file uploaded." });
    if (!blockchain.hasIssuerWallet(issuerKey)) {
      return res.status(400).json({ error: "Unknown or inactive issuing institution." });
    }

    // Step 1: compute the document's cryptographic fingerprint.
    const { hex: hashHex, bytes32: hashBytes32 } = generateHash(req.file.buffer);

    // Step 2: store the original file in the (simulated) IPFS layer.
    const ipfsCID = ipfsLayer.add(req.file.buffer);

    // Step 3: register the hash + CID immutably on-chain.
    const { txHash, issuerAddress } = await blockchain.registerOnChain(
      issuerKey,
      hashBytes32,
      ipfsCID,
      documentType || "Unspecified"
    );

    // Step 4: persist lightweight application metadata in the database layer.
    const user = dbLayer.getOrCreateUser({
      full_name: issuerName || "Unnamed Issuer",
      email: issuerEmail || `${issuerKey}@example.org`,
      role: "issuer",
      wallet_address: issuerAddress,
    });
    const document = dbLayer.insertDocument({
      user_id: user.user_id,
      file_name: req.file.originalname,
      document_type: documentType || "Unspecified",
      sha256_hash: hashHex,
      ipfs_cid: ipfsCID,
      blockchain_txid: txHash,
    });

    res.json({
      message: "Document registered successfully.",
      documentId: document.document_id,
      sha256: hashHex,
      ipfsCID,
      blockchainTxHash: txHash,
      issuerAddress,
      contractAddress,
    });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message || "Registration failed." });
  }
});

// ---------------------------------------------------------------------------
// POST /api/verify
// Verification Module: recompute the hash of a submitted file and compare
// it against the on-chain record.
// ---------------------------------------------------------------------------
app.post("/api/verify", upload.single("document"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: "No document file uploaded." });

    const { hex: hashHex, bytes32: hashBytes32 } = generateHash(req.file.buffer);
    const onChain = await blockchain.verifyOnChain(hashBytes32);
    const localRecord = dbLayer.findDocumentByHash(hashHex);

    let result;
    let matchedDocument = null;
    let similarity = null;

    if (onChain.exists) {
      result = "verified";
    } else if (localRecord) {
      // Exact hash matches a local record but not the chain -- shouldn't
      // normally happen since the chain is the source of truth, but keep
      // the case for completeness.
      result = "not_verified";
    } else {
      // No exact hash match anywhere. Check whether this is an edited copy
      // of something already registered, rather than a file that was never
      // registered at all.
      const likelySource = tamperDetection.findLikelySource(
        req.file.buffer,
        req.file.originalname,
        dbLayer.allDocuments()
      );
      if (likelySource) {
        result = "altered";
        matchedDocument = likelySource.document;
        similarity = likelySource.similarity;
      } else {
        result = "not_found";
      }
    }

    dbLayer.logVerification({
      document_id: localRecord ? localRecord.document_id : matchedDocument ? matchedDocument.document_id : null,
      submitted_hash: hashHex,
      requester_id: null,
      result,
    });

    res.json({
      result,
      sha256: hashHex,
      onChain,
      matchedDocument: matchedDocument
        ? {
            document_id: matchedDocument.document_id,
            file_name: matchedDocument.file_name,
            document_type: matchedDocument.document_type,
            sha256_hash: matchedDocument.sha256_hash,
            upload_date: matchedDocument.upload_date,
          }
        : null,
      similarity,
    });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message || "Verification failed." });
  }
});

// ---------------------------------------------------------------------------
// GET /api/documents  and  GET /api/logs  -- simple audit views
// ---------------------------------------------------------------------------
app.get("/api/documents", (req, res) => res.json(dbLayer.allDocuments()));
app.get("/api/logs", (req, res) => res.json(dbLayer.allVerificationLogs()));

app.get("/api/status", (req, res) => res.json({ status: "ok", contractAddress }));

// ---------------------------------------------------------------------------
// Auth: login page for the User / Admin roles.
// ---------------------------------------------------------------------------
app.post("/api/login", (req, res) => {
  const { username, password } = req.body || {};
  const result = auth.login(username, password);
  if (!result) return res.status(401).json({ error: "Invalid username or password." });
  res.json(result);
});

app.post("/api/logout", (req, res) => {
  auth.logout(auth.tokenFromRequest(req));
  res.json({ ok: true });
});

app.get("/api/me", auth.requireAuth(), (req, res) => {
  res.json({ username: req.session.username, role: req.session.role });
});

// ---------------------------------------------------------------------------
// Institutions: Admin Dashboard feature. Anyone can list active institutions
// (the public register form needs this to populate its issuer dropdown);
// only an authenticated admin can add or revoke one.
// ---------------------------------------------------------------------------
app.get("/api/institutions", (req, res) => {
  res.json(institutions.listInstitutions());
});

app.post("/api/institutions", auth.requireAuth("admin"), async (req, res) => {
  try {
    const { name, email } = req.body || {};
    const created = institutions.addInstitution({ name, email });
    blockchain.addIssuerWallet(created.issuer_key, created.privateKey);
    await blockchain.authorizeIssuerOnChain(created.wallet_address);
    res.json({
      institution_id: created.institution_id,
      name: created.name,
      email: created.email,
      issuer_key: created.issuer_key,
      wallet_address: created.wallet_address,
      status: created.status,
    });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message || "Failed to add institution." });
  }
});

app.post("/api/institutions/:id/revoke", auth.requireAuth("admin"), async (req, res) => {
  try {
    const row = institutions.setStatus(Number(req.params.id), "revoked");
    if (!row) return res.status(404).json({ error: "Institution not found." });
    await blockchain.revokeIssuerOnChain(row.wallet_address);
    res.json({ ok: true, institution: row });
  } catch (err) {
    console.error(err);
    res.status(400).json({ error: err.message || "Failed to revoke institution." });
  }
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`Tamper-Proof Document Verification System running at http://localhost:${PORT}`);
  console.log(`Smart contract address: ${contractAddress}`);
});

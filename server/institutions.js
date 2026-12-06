// Institution Management (new)
//
// Lets an admin add new issuing institutions beyond the two built into the
// demo (University Registrar / Land Registry). Each institution is assigned
// one of Hardhat's well-known, pre-funded local dev accounts so it can sign
// registerDocument transactions -- exactly like "university" and
// "landRegistry" already do in server/blockchain.js. These keys are public
// knowledge and only ever hold funds on this throwaway local chain; never
// reuse this pattern against a real network.

const { db } = require("./db");

db.exec(`
CREATE TABLE IF NOT EXISTS Institutions (
  institution_id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT,
  issuer_key TEXT UNIQUE NOT NULL,
  wallet_address TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','revoked')) DEFAULT 'active',
  created_at TEXT DEFAULT (datetime('now'))
);
`);

// Hardhat's default accounts #2-#19 (accounts #0 and #1 are already used by
// the built-in "university" and "landRegistry" issuers in blockchain.js).
// Fixed, deterministic, and printed by `npx hardhat node` every time.
const HARDHAT_POOL = [
  { address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", privateKey: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a" },
  { address: "0x90F79bf6EB2c4f870365E785982E1f101E93b906", privateKey: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6" },
  { address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", privateKey: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a" },
  { address: "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc", privateKey: "0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba" },
  { address: "0x976EA74026E726554dB657fA54763abd0C3a0aa9", privateKey: "0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e" },
  { address: "0x14dC79964da2C08b23698B3D3cc7Ca32193d9955", privateKey: "0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356" },
  { address: "0x23618e81E3f5cdF7f54C3d65f7FBc0aBf5B21E8f", privateKey: "0xdbda1821b80551c9d65939329250298aa3472ba22feea921c0cf5d620ea67b97" },
  { address: "0xa0Ee7A142d267C1f36714E4a8F75612F20a79720", privateKey: "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6" },
  { address: "0xBcd4042DE499D14e55001CcbB24a551F3b954096", privateKey: "0xf214f2b2cd398c806f84e317254e0f0b801d0643303237d97a22a48e01628897" },
  { address: "0x71bE63f3384f5fb98995898A86B02Fb2426c5788", privateKey: "0x701b615bbdfb9de65240bc28bd21bbc0d996645a3dd57e7b12bc2bdf6f192c82" },
  { address: "0xFABB0ac9d68B0B445fB7357272Ff202C5651694a", privateKey: "0xa267530f49f8280200edf313ee7af6b827f2a8bce2897751d06a843f644967b1" },
  { address: "0x1CBd3b2770909D4e10f157cABC84C7264073C9Ec", privateKey: "0x47c99abed3324a2707c28affff1267e45918ec8c3f20b8aa892e8b065d2942dd" },
  { address: "0xdF3e18d64BC6A983f673Ab319CCaE4f1a57C7097", privateKey: "0xc526ee95bf44d8fc405a158bb884d9d1238d99f0612e9f33d006bb0789009aaa" },
  { address: "0xcd3B766CCDd6AE721141F452C550Ca635964ce71", privateKey: "0x8166f546bab6da521a8369cab06c5d2b9e46670292d85c875ee9ec20e84ffb61" },
  { address: "0x2546BcD3c84621e976D8185a91A922aE77ECEc30", privateKey: "0xea6c44ac03bff858b476bba40716402b03e41b8e97e276d1baec7c37d42484a0" },
  { address: "0xbDA5747bFD65F08deb54cb465eB87D40e51B197E", privateKey: "0x689af8efa8c651a91ad287602527f3af2fe9f6501a7ac4b061667b5a93e037fd" },
  { address: "0xdD2FD4581271e230360230F9337D5c0430Bf44C0", privateKey: "0xde9be858da4a475276426320d5e9262ecfc3ba460bfac56360bfa6c4c28b4ee0" },
  { address: "0x8626f6940E2eb28930eFb4CeF49B2d1F2C9C1199", privateKey: "0xdf57089febbacf7ba0bc227dafbffa9fc08a93fdc68e1e42411a14efcf23656e" },
];

function slugify(name) {
  return (name || "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "institution";
}

function uniqueIssuerKey(base) {
  let candidate = base;
  let suffix = 0;
  while (db.prepare("SELECT 1 FROM Institutions WHERE issuer_key = ?").get(candidate)) {
    suffix += 1;
    candidate = `${base}_${suffix}`;
  }
  return candidate;
}

/** Adds a new institution, assigning it the next unused Hardhat pool wallet. */
function addInstitution({ name, email }) {
  if (!name) throw new Error("Institution name is required.");
  const usedCount = db.prepare("SELECT COUNT(*) AS c FROM Institutions").get().c;
  if (usedCount >= HARDHAT_POOL.length) {
    throw new Error(
      `No more demo blockchain accounts available (max ${HARDHAT_POOL.length} additional institutions on this local chain).`
    );
  }
  const slot = HARDHAT_POOL[usedCount];
  const issuer_key = uniqueIssuerKey(slugify(name));

  const info = db
    .prepare(
      `INSERT INTO Institutions (name, email, issuer_key, wallet_address, status)
       VALUES (?,?,?,?, 'active')`
    )
    .run(name, email || null, issuer_key, slot.address);

  const row = db.prepare("SELECT * FROM Institutions WHERE institution_id = ?").get(info.lastInsertRowid);
  return { ...row, privateKey: slot.privateKey };
}

function listInstitutions() {
  return db
    .prepare(
      "SELECT institution_id, name, email, issuer_key, wallet_address, status, created_at FROM Institutions ORDER BY institution_id DESC"
    )
    .all();
}

/** Active institutions with their private key re-attached, for re-authorizing on a fresh chain at startup. */
function listActiveWithKeys() {
  const rows = db.prepare("SELECT * FROM Institutions WHERE status = 'active'").all();
  return rows.map((row) => {
    const slot = HARDHAT_POOL.find((s) => s.address.toLowerCase() === row.wallet_address.toLowerCase());
    return { ...row, privateKey: slot ? slot.privateKey : null };
  });
}

function setStatus(institution_id, status) {
  db.prepare("UPDATE Institutions SET status = ? WHERE institution_id = ?").run(status, institution_id);
  return db.prepare("SELECT * FROM Institutions WHERE institution_id = ?").get(institution_id);
}

module.exports = { addInstitution, listInstitutions, listActiveWithKeys, setStatus };

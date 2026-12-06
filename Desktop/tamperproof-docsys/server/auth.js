// Authentication Layer (new)
//
// Lightweight username/password login for the demo UI. Two roles:
// 'admin' (can manage issuing institutions) and 'user' (can register/verify
// documents through the existing public UI). This is intentionally simple
// for an academic prototype -- passwords are salted+hashed with Node's
// built-in crypto (no extra native dependency), and sessions are an
// in-memory token map that resets whenever the server restarts.

const crypto = require("crypto");
const { db } = require("./db");

db.exec(`
CREATE TABLE IF NOT EXISTS Accounts (
  account_id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','user')),
  created_at TEXT DEFAULT (datetime('now'))
);
`);

function hashPassword(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

function seedDefaultAccounts() {
  const count = db.prepare("SELECT COUNT(*) AS c FROM Accounts").get().c;
  if (count > 0) return;
  const seeds = [
    { username: "admin", password: "admin123", role: "admin" },
    { username: "user", password: "user123", role: "user" },
  ];
  for (const s of seeds) {
    const salt = crypto.randomBytes(16).toString("hex");
    const password_hash = hashPassword(s.password, salt);
    db.prepare(
      "INSERT INTO Accounts (username, password_hash, salt, role) VALUES (?,?,?,?)"
    ).run(s.username, password_hash, salt, s.role);
  }
  console.log(
    "== Seeded default accounts -> admin/admin123 (admin), user/user123 (user). Change these for anything beyond a demo. =="
  );
}
seedDefaultAccounts();

// token -> { username, role, expiresAt }
const sessions = new Map();
const SESSION_TTL_MS = 8 * 60 * 60 * 1000; // 8 hours

function login(username, password) {
  if (!username || !password) return null;
  const account = db.prepare("SELECT * FROM Accounts WHERE username = ?").get(username);
  if (!account) return null;
  const attempt = hashPassword(password, account.salt);
  if (attempt !== account.password_hash) return null;

  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, {
    username: account.username,
    role: account.role,
    expiresAt: Date.now() + SESSION_TTL_MS,
  });
  return { token, username: account.username, role: account.role };
}

function logout(token) {
  if (token) sessions.delete(token);
}

function getSession(token) {
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (Date.now() > session.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return session;
}

function tokenFromRequest(req) {
  const header = req.headers.authorization || "";
  return header.startsWith("Bearer ") ? header.slice(7) : null;
}

/** Express middleware. requireAuth() = must be logged in. requireAuth('admin') = must be an admin. */
function requireAuth(role) {
  return (req, res, next) => {
    const session = getSession(tokenFromRequest(req));
    if (!session) return res.status(401).json({ error: "Not authenticated." });
    if (role && session.role !== role) {
      return res.status(403).json({ error: "Insufficient privileges." });
    }
    req.session = session;
    next();
  };
}

module.exports = { login, logout, getSession, requireAuth, tokenFromRequest };

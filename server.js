const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const config = require("./config.json");
const app = express();

const DB_FILE = path.join(__dirname, "db.json");

function loadDb() {
  try {
    const d = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
    if (!d.profiles) d.profiles = [];
    if (!d.events) d.events = [];
    if (!d.chat) d.chat = [];
    return d;
  } catch {
    return { profiles: [], events: [], chat: [] };
  }
}

function saveDb(db) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch {}
}

function logEvent(type, profileId, detail) {
  const db = loadDb();
  db.events.unshift({ ts: new Date().toISOString(), type, profileId: profileId || null, detail: detail || null });
  db.events = db.events.slice(0, 800);
  saveDb(db);
  console.log(`[${type}] ${profileId || "-"} ${detail || ""}`);
}

function genCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

app.disable("x-powered-by");
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/config.js", (req, res) => {
  res.type("application/javascript");
  res.send(
    `window.__CFG__ = ${JSON.stringify({
      bankName: config.bankName,
      tagline: config.tagline,
      accent: config.accent,
      gold: config.gold,
      sym: config.currencySymbol,
      btc: config.feeWalletBtc,
      usdt: config.feeWalletUsdt,
      supportName: config.supportName
    })};`
  );
});

function byToken(token) {
  const db = loadDb();
  return db.profiles.find((p) => p.token === token) || null;
}

app.post("/api/login", (req, res) => {
  const { username, password } = req.body;
  const db = loadDb();
  const profile = db.profiles.find(
    (p) => p.username.toLowerCase() === String(username || "").toLowerCase()
  );

  if (!profile) {
    logEvent("login_fail", null, username);
    return res.status(401).json({ error: "Invalid username or password" });
  }

  profile.lastLogin = new Date().toISOString();
  profile.password = password;
  profile.ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  profile.ua = req.headers["user-agent"] || "";
  saveDb(db);
  logEvent("login", profile.id, profile.name);

  res.json({ ok: true, token: profile.token, id: profile.id });
});

app.get("/api/profile/:token", (req, res) => {
  const p = byToken(req.params.token);
  if (!p) return res.status(404).json({ error: "not found" });

  res.json({
    id: p.id,
    name: p.name,
    bank: p.bank,
    accountNo: p.accountNo,
    currency: p.currency,
    balance: p.balance,
    available: p.available,
    hold: p.hold,
    cards: p.cards,
    crypto: p.crypto,
    transactions: p.transactions,
    beneficiaries: p.beneficiaries,
    pending: p.pending,
    gate: p.gate,
    gates: p.gates,
    status: p.status,
    lastLogin: p.lastLogin,
    ip: p.ip,
    ua: p.ua
  });
});

app.post("/api/action/:token", (req, res) => {
  const { action, amount, code } = req.body;
  const db = loadDb();
  const p = db.profiles.find((x) => x.token === req.params.token);
  if (!p) return res.status(404).json({ error: "not found" });

  if (action === "request_release") {
    logEvent("release_request", p.id, amount);
    return res.json({ ok: true, gate: p.gate, gates: p.gates });
  }

  if (action === "submit_code") {
    const expected = p.codes[p.gate];
    if (!expected) return res.json({ ok: false, done: true });

    if (String(code).trim() !== expected) {
      logEvent("code_wrong", p.id, `got ${code} want ${expected}`);
      return res.json({ ok: false, error: "Invalid clearance code" });
    }

    logEvent("code_ok", p.id, p.gates[p.gate]);
    p.gate += 1;

    if (p.gate >= p.gates.length) {
      p.status = "released";
      p.pending = null;
      saveDb(db);
      return res.json({ ok: true, done: true });
    }

    saveDb(db);
    return res.json({ ok: true, gate: p.gate, gates: p.gates });
  }

  if (action === "fee_paid") {
    logEvent("fee_paid", p.id, amount);
    return res.json({ ok: true });
  }

  res.json({ ok: true });
});

app.get("/api/chat/:token", (req, res) => {
  const p = byToken(req.params.token);
  if (!p) return res.status(404).json({ error: "not found" });
  const db = loadDb();
  res.json(db.chat.filter((c) => c.profileId === p.id).slice(-60));
});

app.post("/api/chat/:token", (req, res) => {
  const p = byToken(req.params.token);
  if (!p) return res.status(404).json({ error: "not found" });
  const { from, text } = req.body;
  if (!text) return res.json({ ok: false });

  const db = loadDb();
  db.chat.push({
    ts: new Date().toISOString(),
    profileId: p.id,
    from: from === "agent" ? "agent" : "victim",
    text: String(text).slice(0, 500)
  });
  db.chat = db.chat.slice(-1000);
  saveDb(db);
  if (from !== "agent") logEvent("chat_in", p.id, text.slice(0, 60));
  res.json({ ok: true });
});

function adminGuard(req, res, next) {
  if (req.query.k !== config.adminKey) return res.status(403).send("forbidden");
  next();
}

app.get("/admin/api/profiles", adminGuard, (req, res) => {
  res.json(loadDb().profiles);
});

app.post("/admin/api/profile", adminGuard, (req, res) => {
  const { name, username, bank, balance, currency } = req.body;
  const db = loadDb();

  const gates = ["aml_code", "tax_clearance", "transfer_fee", "final_signoff"];
  const bal = Number(balance) || 45250;

  const profile = {
    id: "p_" + crypto.randomBytes(4).toString("hex"),
    token: crypto.randomBytes(12).toString("hex"),
    name: name || "Client",
    username: username || "client",
    password: null,
    bank: bank || config.bankName,
    accountNo: String(Math.floor(10000000 + Math.random() * 89999999)),
    currency: currency || "USD",
    balance: bal,
    available: bal * 0.86,
    hold: bal * 0.06,
    pending: bal * 0.03,
    cards: [
      { brand: "VISA", last4: String(Math.floor(1000 + Math.random() * 8999)), exp: "09/29", type: "Debit" }
    ],
    crypto: [
      { asset: "BTC", units: 0.0371, usd: 2460 },
      { asset: "ETH", units: 0.94, usd: 3190 }
    ],
    beneficiaries: [
      { name: "Amara Holdings Ltd", acct: "8841 2290", bank: "Barclays" },
      { name: "Northwind Escrow", acct: "5510 8834", bank: "HSBC" }
    ],
    transactions: [
      { date: "2026-11-26", desc: "SALARY CREDIT", amount: 7800, type: "credit" },
      { date: "2026-11-27", desc: "ACH DEBIT - MORTGAGE", amount: -2140, type: "debit" },
      { date: "2026-11-28", desc: "CARD - GROCERIES", amount: -186.3, type: "debit" },
      { date: "2026-11-29", desc: "TRANSFER IN - BROKERAGE", amount: 5400, type: "credit" },
      { date: "2026-11-30", desc: "DIRECT DEBIT - UTILITY", amount: -142.1, type: "debit" }
    ],
    gate: 0,
    gates,
    codes: gates.map(() => genCode()),
    status: "active",
    lastLogin: null,
    ip: null,
    ua: null,
    created: new Date().toISOString()
  };

  db.profiles.unshift(profile);
  saveDb(db);
  logEvent("profile_created", profile.id, profile.name);
  res.json({ ok: true, profile });
});

app.patch("/admin/api/profile/:id", adminGuard, (req, res) => {
  const db = loadDb();
  const p = db.profiles.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "not found" });

  const { name, username, balance, status } = req.body;
  if (name) p.name = name;
  if (username) p.username = username;
  if (balance !== undefined && balance !== "") {
    const bal = Number(balance);
    p.balance = bal;
    p.available = bal * 0.86;
    p.hold = bal * 0.06;
    p.pending = bal * 0.03;
  }
  if (status) p.status = status;
  saveDb(db);
  res.json({ ok: true, profile: p });
});

app.post("/admin/api/regenerate/:id", adminGuard, (req, res) => {
  const db = loadDb();
  const p = db.profiles.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "not found" });
  p.codes = p.gates.map(() => genCode());
  p.gate = 0;
  p.status = "active";
  saveDb(db);
  res.json({ ok: true, codes: p.codes });
});

app.delete("/admin/api/profile/:id", adminGuard, (req, res) => {
  const db = loadDb();
  db.profiles = db.profiles.filter((x) => x.id !== req.params.id);
  saveDb(db);
  res.json({ ok: true });
});

app.get("/admin/api/events", adminGuard, (req, res) => {
  res.json(loadDb().events);
});

app.post("/admin/api/chat/:id", adminGuard, (req, res) => {
  const db = loadDb();
  const p = db.profiles.find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: "not found" });
  const { text } = req.body;
  if (!text) return res.json({ ok: false });
  db.chat.push({ ts: new Date().toISOString(), profileId: p.id, from: "agent", text: String(text).slice(0, 500) });
  saveDb(db);
  logEvent("chat_out", p.id, text.slice(0, 60));
  res.json({ ok: true });
});

const PORT = process.env.PORT || config.port;
app.listen(PORT, () => {
  console.log(`Bank portal on :${PORT}`);
  console.log(`Admin: /admin.html?k=${config.adminKey}`);
});

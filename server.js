"use strict";
/*
 * AI کھاتہ سرور:
 * - مشترکہ کھاتے: مالک کھاتہ بناتا ہے، کوڈ ملتا ہے، دوسرے کوڈ سے شامل ہوتے ہیں۔
 * - ہر رکن کا اپنا ٹوکن ہوتا ہے۔ پاس ورڈ محفوظ نہیں ہوتا۔
 * - اجازت کی سطحیں سرور پر حالت کے فرق سے نافذ ہوتی ہیں (diff.js دیکھیں)۔
 * - ذاتی موڈ میں ایپ ویسے ہی چلتی ہے جیسے پہلے تھی (localStorage)۔
 * - خودکار بیک اپ: ہر کھاتے کی حالت کا روزانہ snapshot (آخری 14)، مالک بحال/ڈاؤن لوڈ کر سکتا ہے۔
 * - حفاظت: کوڈ آزمانے، کھاتہ بنانے اور حالت لکھنے پر شرح کی حد (rate limit)۔
 *
 * createApp(db) ایپ بناتا ہے۔ براہ راست چلانے پر (node server.js) رویہ پہلے جیسا ہے:
 * پورٹ PORT سے، ڈیٹا بیس DATABASE_URL یا مقامی SQLite سے۔
 * Prisma Compute والا انٹری (prisma-app/src/server.ts) یہی createApp استعمال کرتا ہے،
 * مگر پورٹ service.port() سے اور ڈیٹا بیس rawPostgres کی db.url سے لیتا ہے۔
 */
const express = require("express");
const crypto = require("crypto");
const path = require("path");
const defaultDb = require("./db");
const { findViolations } = require("./diff");

function genToken() {
  return crypto.randomBytes(24).toString("hex");
}

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
function genShareCode() {
  let s = "";
  for (let i = 0; i < 8; i++) {
    s += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return s;
}

function blankState() {
  return {
    books: [], members: [], txns: [], items: [], plots: [], todos: [],
    goals: [], budgets: [], quotations: [], trash: [], staff: [],
    cards: [], events: [], contacts: [], payroll: [], recurrings: [],
    rules: [], voiceAuto: false, invoiceSeq: 1001, quoteSeq: 1001,
    cardSeq: 1001, lang: "ur", session: { memberId: null, bookId: null },
  };
}

function permsOf(member) {
  if (member.is_owner) {
    return { can_view: 1, can_add: 1, can_edit: 1, can_delete: 1 };
  }
  return {
    can_view: member.can_view ? 1 : 0,
    can_add: member.can_add ? 1 : 0,
    can_edit: member.can_edit ? 1 : 0,
    can_delete: member.can_delete ? 1 : 0,
  };
}

function publicMember(m) {
  return {
    id: m.id,
    name: m.name,
    isOwner: !!m.is_owner,
    permissions: permsOf(m),
  };
}

function getToken(req) {
  const h = req.headers.authorization || "";
  if (h.startsWith("Bearer ")) return h.slice(7).trim();
  return (req.headers["x-token"] || "").toString().trim() || null;
}

function requireOwner(req, res, next) {
  if (!req.member.is_owner) {
    return res.status(403).json({ error: "owner_only" });
  }
  next();
}

/* ---------- شرح کی حد (rate limit) ----------
 * یادداشت میں سادہ سلائیڈنگ ونڈو: ہر کلید کے واقعات کے اوقات رکھے جاتے ہیں۔
 * سرور دوبارہ شروع ہو تو حدیں صفر سے شروع ہوتی ہیں؛ یہ جان بوجھ کر سادہ رکھا ہے،
 * اصل مقصد کوڈ آزمانے کی رفتار توڑنا ہے، مکمل حفاظتی نظام بنانا نہیں۔
 * کوڈ 8 حروف کا ہے (31 حرفی حروف تہجی، تقریباً 853 ارب امکانات)؛ یاد رکھنے میں
 * آسان رہے اس لیے لمبائی نہیں بڑھائی، اصل حفاظت یہی شرح کی حد ہے۔
 */
function makeLimiter(windowMs, max) {
  const hits = new Map();
  function prune(key, now) {
    const arr = hits.get(key);
    if (!arr) return [];
    const fresh = arr.filter((t) => now - t < windowMs);
    if (fresh.length) hits.set(key, fresh);
    else hits.delete(key);
    return fresh;
  }
  return {
    // حد پوری ہو چکی ہو تو true (اب مزید نہیں)
    exceeded(key) {
      return prune(key, Date.now()).length >= max;
    },
    record(key) {
      const now = Date.now();
      const arr = prune(key, now);
      arr.push(now);
      hits.set(key, arr);
      // یادداشت بے قابو نہ بڑھے: کبھی کبھار پرانی کلیدیں صاف کرو
      if (hits.size > 5000) {
        for (const k of Array.from(hits.keys())) prune(k, now);
      }
    },
    retryAfterSec(key) {
      const arr = prune(key, Date.now());
      if (!arr.length) return 1;
      return Math.max(1, Math.ceil((windowMs - (Date.now() - arr[0])) / 1000));
    },
  };
}

function clientIp(req) {
  // Prisma Compute کے پراکسی کے پیچھے اصل پتہ X-Forwarded-For کے پہلے حصے میں آتا ہے۔
  // احتیاط: اگر سرور کبھی براہ راست انٹرنیٹ پر کھلا ہو تو یہ header جعلی بھی ہو سکتا ہے،
  // تب حد کمزور پڑے گی۔ موجودہ تعیناتی میں درخواست پراکسی سے ہی آتی ہے۔
  const xff = (req.headers["x-forwarded-for"] || "").toString();
  if (xff) {
    const first = xff.split(",")[0].trim();
    if (first) return first;
  }
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

function rateLimited(res, limiter, key) {
  res.setHeader("Retry-After", String(limiter.retryAfterSec(key)));
  return res.status(429).json({ error: "rate_limited" });
}

// ڈیٹا بیس کا created_at: Postgres سے Date، SQLite سے "YYYY-MM-DD HH:MM:SS" (UTC)
function timeOf(v) {
  if (!v) return 0;
  if (v instanceof Date) return v.getTime();
  const s = String(v);
  const t = Date.parse(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? s.replace(" ", "T") + "Z" : s);
  return Number.isNaN(t) ? 0 : t;
}

function createApp(db, options) {
  const opts = options || {};
  const rl = opts.rateLimits || {};
  const joinFailLimiter = makeLimiter(rl.joinFailWindowMs || 15 * 60 * 1000, rl.joinFailMax || 10);
  const createLimiter = makeLimiter(rl.createWindowMs || 60 * 60 * 1000, rl.createMax || 10);
  const putLimiter = makeLimiter(rl.putWindowMs || 60 * 1000, rl.putMax || 120);
  const snapshotKeep = opts.snapshotKeep || 14;
  const snapshotIntervalMs = opts.snapshotIntervalMs || 24 * 60 * 60 * 1000;

  const app = express();
  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "same-origin");
    if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
    // CSP جان بوجھ کر نہیں لگائی: ایپ میں inline script/style اور CDN (Chart.js وغیرہ)
    // ہیں؛ سخت CSP ایپ توڑ دے گی اور ڈھیلی CSP کا فائدہ نہ ہونے کے برابر ہے۔
    next();
  });
  app.use(express.json({ limit: "15mb" }));
  app.use(express.static(path.join(__dirname, "public")));

  async function uniqueShareCode() {
    for (let i = 0; i < 20; i++) {
      const code = genShareCode();
      const existing = await db.getBookByCode(code);
      if (!existing) return code;
    }
    throw new Error("share code generation failed");
  }

  async function requireMember(req, res, next) {
    try {
      const member = await db.getMemberByToken(getToken(req));
      if (!member) return res.status(401).json({ error: "unauthorized" });
      req.member = member;
      next();
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  }

  async function requireBookAccess(req, res, next) {
    try {
      const bookId = Number(req.params.id);
      const book = await db.getBookById(bookId);
      if (!book) return res.status(404).json({ error: "book_not_found" });
      if (Number(req.member.book_id) !== bookId) {
        return res.status(403).json({ error: "not_a_member" });
      }
      req.book = book;
      next();
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  }

  // خودکار روزانہ بیک اپ: آخری snapshot 24 گھنٹے سے پرانا ہو تو نیا بناؤ۔
  // ناکامی پر حالت کی محفوظی نہیں روکی جاتی (وہ ہو چکی ہوتی ہے)، صرف لاگ لکھا جاتا ہے۔
  async function maybeDailySnapshot(bookId, stateJson) {
    try {
      const latest = await db.latestSnapshot(bookId);
      if (latest && Date.now() - timeOf(latest.created_at) < snapshotIntervalMs) return;
      await db.createSnapshot(bookId, stateJson, "daily");
      await db.pruneSnapshots(bookId, snapshotKeep);
    } catch (e) {
      console.error("daily snapshot failed for book " + bookId + ":", e.message);
    }
  }

  app.get("/api/health", (req, res) => {
    res.json({ ok: true, db: db.usePg ? "postgres" : "sqlite" });
  });

  // کھاتہ بناؤ: مالک ٹوکن اور مشترکہ کوڈ واپس ملتا ہے
  app.post("/api/books", async (req, res) => {
    try {
      const ip = clientIp(req);
      if (createLimiter.exceeded(ip)) return rateLimited(res, createLimiter, ip);
      const name = (req.body.name || "").toString().trim();
      const ownerName = (req.body.ownerName || "").toString().trim();
      if (!name || !ownerName) {
        return res.status(400).json({ error: "name_and_owner_required" });
      }
      const code = await uniqueShareCode();
      const bookId = await db.createBook(name, code, JSON.stringify(blankState()));
      createLimiter.record(ip);
      const token = genToken();
      const memberId = await db.createMember(bookId, ownerName, token, true, {
        can_view: 1, can_add: 1, can_edit: 1, can_delete: 1,
      });
      res.status(201).json({
        bookId, bookName: name, shareCode: code, token, memberId, isOwner: true,
        permissions: { can_view: 1, can_add: 1, can_edit: 1, can_delete: 1 },
      });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  // کوڈ سے شامل ہو: نیا رکن پہلے صرف دیکھ سکتا ہے، مالک بعد میں اجازت بڑھاتا ہے
  app.post("/api/books/join", async (req, res) => {
    try {
      const ip = clientIp(req);
      // ناکام کوششیں حد سے بڑھ جائیں تو درست کوڈ بھی کچھ دیر نہیں چلے گا؛
      // یہی کوڈ آزمانے والے کو روکتا ہے۔
      if (joinFailLimiter.exceeded(ip)) return rateLimited(res, joinFailLimiter, ip);
      const code = (req.body.shareCode || "").toString().trim().toUpperCase();
      const name = (req.body.name || "").toString().trim();
      if (!code || !name) {
        return res.status(400).json({ error: "code_and_name_required" });
      }
      const book = await db.getBookByCode(code);
      if (!book) {
        joinFailLimiter.record(ip);
        return res.status(404).json({ error: "code_not_found" });
      }
      const token = genToken();
      const memberId = await db.createMember(book.id, name, token, false, {
        can_view: 1, can_add: 0, can_edit: 0, can_delete: 0,
      });
      res.status(201).json({
        bookId: book.id, bookName: book.name, token, memberId, isOwner: false,
        permissions: { can_view: 1, can_add: 0, can_edit: 0, can_delete: 0 },
      });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  // حالت لو
  app.get("/api/books/:id/state", requireMember, requireBookAccess, (req, res) => {
    const perms = permsOf(req.member);
    if (!perms.can_view) return res.status(403).json({ error: "no_view_permission" });
    let state = null;
    try { state = JSON.parse(req.book.state_json || "null"); } catch (e) { state = null; }
    res.json({
      state: state || blankState(),
      book: { id: req.book.id, name: req.book.name },
      member: publicMember(req.member),
    });
  });

  // حالت محفوظ کرو: اجازت فرق سے جانچی جاتی ہے
  app.put("/api/books/:id/state", (req, res, next) => {
    // حد فی ٹوکن ہے؛ ٹوکن خود کلید نہیں بنتا، اس کا hash بنتا ہے۔
    const token = getToken(req) || "";
    const key = crypto.createHash("sha256").update(token).digest("hex").slice(0, 32);
    if (putLimiter.exceeded(key)) return rateLimited(res, putLimiter, key);
    putLimiter.record(key);
    next();
  }, requireMember, requireBookAccess, async (req, res) => {
    try {
      const perms = permsOf(req.member);
      if (!perms.can_view) return res.status(403).json({ error: "no_view_permission" });
      const newState = req.body.state;
      if (!newState || typeof newState !== "object" || !Array.isArray(newState.books)) {
        return res.status(400).json({ error: "invalid_state" });
      }
      let oldState = null;
      try { oldState = JSON.parse(req.book.state_json || "null"); } catch (e) { oldState = null; }
      const violations = findViolations(oldState || blankState(), newState, perms);
      if (violations.length) {
        return res.status(403).json({ error: "permission_denied", violations: violations.slice(0, 20) });
      }
      const stateJson = JSON.stringify(newState);
      await db.updateBookState(req.book.id, stateJson);
      await maybeDailySnapshot(req.book.id, stateJson);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  // ارکان کی فہرست
  app.get("/api/books/:id/members", requireMember, requireBookAccess, async (req, res) => {
    try {
      const perms = permsOf(req.member);
      if (!perms.can_view) return res.status(403).json({ error: "no_view_permission" });
      const rows = await db.listMembers(req.book.id);
      res.json({ members: rows.map(publicMember), shareCode: req.member.is_owner ? req.book.share_code : null });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  // رکن کی اجازت بدلو: صرف مالک
  app.put("/api/books/:id/members/:memberId", requireMember, requireBookAccess, requireOwner, async (req, res) => {
    try {
      const target = await db.getMemberById(Number(req.params.memberId));
      if (!target || Number(target.book_id) !== Number(req.book.id)) {
        return res.status(404).json({ error: "member_not_found" });
      }
      if (target.is_owner) {
        return res.status(400).json({ error: "owner_permissions_locked" });
      }
      const perms = {
        can_view: req.body.can_view ? 1 : 0,
        can_add: req.body.can_add ? 1 : 0,
        can_edit: req.body.can_edit ? 1 : 0,
        can_delete: req.body.can_delete ? 1 : 0,
      };
      await db.updateMemberPerms(target.id, perms);
      res.json({ ok: true, member: publicMember({ ...target, ...perms }) });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  // رکن ہٹاؤ: صرف مالک، مالک خود نہیں ہٹ سکتا
  app.delete("/api/books/:id/members/:memberId", requireMember, requireBookAccess, requireOwner, async (req, res) => {
    try {
      const target = await db.getMemberById(Number(req.params.memberId));
      if (!target || Number(target.book_id) !== Number(req.book.id)) {
        return res.status(404).json({ error: "member_not_found" });
      }
      if (target.is_owner) {
        return res.status(403).json({ error: "cannot_remove_owner" });
      }
      await db.deleteMember(target.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  // کوڈ بدلو: صرف مالک، پرانا کوڈ فوراً بند ہو جاتا ہے
  app.post("/api/books/:id/regenerate-code", requireMember, requireBookAccess, requireOwner, async (req, res) => {
    try {
      const code = await uniqueShareCode();
      await db.updateBookCode(req.book.id, code);
      res.json({ ok: true, shareCode: code });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  /* ---------- بیک اپ (snapshots): صرف مالک ---------- */

  // بیک اپ کی فہرست، تازہ پہلے
  app.get("/api/books/:id/snapshots", requireMember, requireBookAccess, requireOwner, async (req, res) => {
    try {
      const rows = await db.listSnapshots(req.book.id);
      res.json({
        snapshots: rows.map((r) => ({
          id: r.id,
          created_at: r.created_at,
          reason: r.reason,
          size: Number(r.size) || 0,
        })),
      });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  // بیک اپ بحال کرو: موجودہ حالت پہلے خود محفوظ ہوتی ہے تاکہ بحالی بھی واپس لی جا سکے
  app.post("/api/books/:id/snapshots/:snapId/restore", requireMember, requireBookAccess, requireOwner, async (req, res) => {
    try {
      const snap = await db.getSnapshot(req.book.id, Number(req.params.snapId));
      if (!snap) return res.status(404).json({ error: "snapshot_not_found" });
      let parsed = null;
      try { parsed = JSON.parse(snap.state_json || "null"); } catch (e) { parsed = null; }
      if (!parsed || !Array.isArray(parsed.books)) {
        return res.status(400).json({ error: "snapshot_corrupt" });
      }
      const backupId = await db.createSnapshot(
        req.book.id,
        req.book.state_json || JSON.stringify(blankState()),
        "before-restore"
      );
      await db.updateBookState(req.book.id, snap.state_json);
      await db.pruneSnapshots(req.book.id, snapshotKeep);
      res.json({ ok: true, restoredSnapshotId: snap.id, backupSnapshotId: backupId });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  // بیک اپ JSON فائل کے طور پر اتارو
  app.get("/api/books/:id/snapshots/:snapId/download", requireMember, requireBookAccess, requireOwner, async (req, res) => {
    try {
      const snap = await db.getSnapshot(req.book.id, Number(req.params.snapId));
      if (!snap) return res.status(404).json({ error: "snapshot_not_found" });
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        'attachment; filename="khata-backup-book' + req.book.id + "-snapshot" + snap.id + '.json"'
      );
      res.send(snap.state_json);
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  // کھاتہ حذف کرو: صرف مالک (بیک اپ بھی ساتھ حذف ہوتے ہیں، db.deleteBook دیکھیں)
  app.delete("/api/books/:id", requireMember, requireBookAccess, requireOwner, async (req, res) => {
    try {
      await db.deleteBook(req.book.id);
      res.json({ ok: true });
    } catch (e) {
      res.status(500).json({ error: "server_error" });
    }
  });

  return app;
}

if (require.main === module) {
  const PORT = process.env.PORT || 3000;

  defaultDb.init()
    .then(() => {
      createApp(defaultDb).listen(PORT, () => {
        console.log("AI Khata server listening on port " + PORT + " (db: " + (defaultDb.usePg ? "postgres" : "sqlite") + ")");
      });
    })
    .catch((e) => {
      console.error("Database init failed:", e.message);
      process.exit(1);
    });
}

module.exports = { createApp, createDb: defaultDb.createDb };

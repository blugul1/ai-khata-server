"use strict";
/*
 * AI کھاتہ سرور:
 * - مشترکہ کھاتے: مالک کھاتہ بناتا ہے، کوڈ ملتا ہے، دوسرے کوڈ سے شامل ہوتے ہیں۔
 * - ہر رکن کا اپنا ٹوکن ہوتا ہے۔ پاس ورڈ محفوظ نہیں ہوتا۔
 * - اجازت کی سطحیں سرور پر حالت کے فرق سے نافذ ہوتی ہیں (diff.js دیکھیں)۔
 * - ذاتی موڈ میں ایپ ویسے ہی چلتی ہے جیسے پہلے تھی (localStorage)۔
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

function createApp(db) {
  const app = express();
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

  app.get("/api/health", (req, res) => {
    res.json({ ok: true, db: db.usePg ? "postgres" : "sqlite" });
  });

  // کھاتہ بناؤ: مالک ٹوکن اور مشترکہ کوڈ واپس ملتا ہے
  app.post("/api/books", async (req, res) => {
    try {
      const name = (req.body.name || "").toString().trim();
      const ownerName = (req.body.ownerName || "").toString().trim();
      if (!name || !ownerName) {
        return res.status(400).json({ error: "name_and_owner_required" });
      }
      const code = await uniqueShareCode();
      const bookId = await db.createBook(name, code, JSON.stringify(blankState()));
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
      const code = (req.body.shareCode || "").toString().trim().toUpperCase();
      const name = (req.body.name || "").toString().trim();
      if (!code || !name) {
        return res.status(400).json({ error: "code_and_name_required" });
      }
      const book = await db.getBookByCode(code);
      if (!book) return res.status(404).json({ error: "code_not_found" });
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
  app.put("/api/books/:id/state", requireMember, requireBookAccess, async (req, res) => {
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
      await db.updateBookState(req.book.id, JSON.stringify(newState));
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

  // کھاتہ حذف کرو: صرف مالک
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

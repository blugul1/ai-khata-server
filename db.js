"use strict";
/*
 * ڈیٹا بیس تہہ:
 * - DATABASE_URL موجود ہو تو Postgres (Neon وغیرہ)۔
 * - ورنہ مقامی SQLite فائل (صرف مقامی آزمائش کے لیے)۔
 * جدولیں:
 *   books(id, name, share_code, state_json, created_at)
 *   members(id, book_id, name, token, is_owner, can_view, can_add, can_edit, can_delete, created_at)
 *   snapshots(id, book_id, state_json, created_at, reason)  -- خودکار بیک اپ
 *
 * createDb(options): options.url دیا جائے تو وہی کنکشن سٹرنگ استعمال ہوتی ہے
 * (Prisma Compute پر rawPostgres سے ملی ہوئی db.url)؛ ورنہ DATABASE_URL پڑھا جاتا ہے۔
 * بغیر آپشن کے بنایا گیا ڈیفالٹ انسٹنس پہلے جیسا ہی برتاؤ کرتا ہے۔
 */
const path = require("path");

function b(v) { return v ? 1 : 0; }

function createDb(options) {
  const opts = options || {};
  const url = opts.url !== undefined ? opts.url : process.env.DATABASE_URL;
  const usePg = !!url;
  let pool = null;
  let sqlite = null;

  async function init() {
    if (usePg) {
      const { Pool } = require("pg");
      const ssl = /sslmode=require|neon\.tech|render\.com|supabase|prisma\.io/i.test(url)
        ? { rejectUnauthorized: false }
        : undefined;
      const poolOpts = { connectionString: url, ssl };
      if (opts.url !== undefined) {
        // Prisma Compute صفر پر سو جاتا ہے اور خالی کنکشن بند کر دیتا ہے،
        // اس لیے پول چھوٹا اور دوبارہ جڑنے کے قابل رکھا ہے۔
        poolOpts.max = 3;
        poolOpts.idleTimeoutMillis = 10000;
      }
      pool = new Pool(poolOpts);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS books(
          id SERIAL PRIMARY KEY,
          name TEXT NOT NULL,
          share_code TEXT UNIQUE NOT NULL,
          state_json TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS members(
          id SERIAL PRIMARY KEY,
          book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          token TEXT UNIQUE NOT NULL,
          is_owner INTEGER NOT NULL DEFAULT 0,
          can_view INTEGER NOT NULL DEFAULT 1,
          can_add INTEGER NOT NULL DEFAULT 0,
          can_edit INTEGER NOT NULL DEFAULT 0,
          can_delete INTEGER NOT NULL DEFAULT 0,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
      await pool.query(`
        CREATE TABLE IF NOT EXISTS snapshots(
          id SERIAL PRIMARY KEY,
          book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          state_json TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          reason TEXT NOT NULL DEFAULT 'daily'
        )`);
    } else {
      const Database = require("better-sqlite3");
      const file = process.env.SQLITE_FILE || path.join(__dirname, "khata.db");
      sqlite = new Database(file);
      sqlite.pragma("foreign_keys = ON");
      sqlite.exec(`
        CREATE TABLE IF NOT EXISTS books(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          share_code TEXT UNIQUE NOT NULL,
          state_json TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS members(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          token TEXT UNIQUE NOT NULL,
          is_owner INTEGER NOT NULL DEFAULT 0,
          can_view INTEGER NOT NULL DEFAULT 1,
          can_add INTEGER NOT NULL DEFAULT 0,
          can_edit INTEGER NOT NULL DEFAULT 0,
          can_delete INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS snapshots(
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          state_json TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          reason TEXT NOT NULL DEFAULT 'daily'
        );`);
    }
  }

  async function q(sql, params) {
    if (usePg) {
      const r = await pool.query(sql, params);
      return r.rows;
    }
    // SQLite: $1, $2 کو ? میں بدلو
    const s = sql.replace(/\$\d+/g, "?");
    const stmt = sqlite.prepare(s);
    if (/^\s*(insert|update|delete)/i.test(s)) {
      const info = stmt.run(...params);
      return [{ id: Number(info.lastInsertRowid) }];
    }
    return stmt.all(...params);
  }

  async function createBook(name, shareCode, stateJson) {
    const rows = await q(
      "INSERT INTO books(name, share_code, state_json) VALUES($1,$2,$3) RETURNING id",
      [name, shareCode, stateJson]
    );
    return rows[0].id;
  }

  async function getBookById(id) {
    const rows = await q("SELECT * FROM books WHERE id=$1", [id]);
    return rows[0] || null;
  }

  async function getBookByCode(code) {
    const rows = await q("SELECT * FROM books WHERE share_code=$1", [code]);
    return rows[0] || null;
  }

  async function updateBookState(id, stateJson) {
    await q("UPDATE books SET state_json=$1 WHERE id=$2", [stateJson, id]);
  }

  async function updateBookCode(id, code) {
    await q("UPDATE books SET share_code=$1 WHERE id=$2", [code, id]);
  }

  async function deleteBook(id) {
    // صارف کا ڈیٹا، صارف کا حذف: بیک اپ اور ارکان بھی ساتھ ختم ہوں۔
    // FK cascade بھی موجود ہے، مگر واضح حذف اس لیے ہے کہ پرانے ڈیٹا بیس
    // یا بند foreign_keys پر بھی کچھ باقی نہ رہے۔
    await q("DELETE FROM snapshots WHERE book_id=$1", [id]);
    await q("DELETE FROM members WHERE book_id=$1", [id]);
    await q("DELETE FROM books WHERE id=$1", [id]);
  }

  async function createMember(bookId, name, token, isOwner, perms) {
    const rows = await q(
      "INSERT INTO members(book_id, name, token, is_owner, can_view, can_add, can_edit, can_delete) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [bookId, name, token, b(isOwner), b(perms.can_view), b(perms.can_add), b(perms.can_edit), b(perms.can_delete)]
    );
    return rows[0].id;
  }

  async function getMemberByToken(token) {
    if (!token) return null;
    const rows = await q("SELECT * FROM members WHERE token=$1", [token]);
    return rows[0] || null;
  }

  async function getMemberById(id) {
    const rows = await q("SELECT * FROM members WHERE id=$1", [id]);
    return rows[0] || null;
  }

  async function listMembers(bookId) {
    return q("SELECT * FROM members WHERE book_id=$1 ORDER BY id", [bookId]);
  }

  async function updateMemberPerms(memberId, perms) {
    await q(
      "UPDATE members SET can_view=$1, can_add=$2, can_edit=$3, can_delete=$4 WHERE id=$5",
      [b(perms.can_view), b(perms.can_add), b(perms.can_edit), b(perms.can_delete), memberId]
    );
  }

  async function deleteMember(memberId) {
    await q("DELETE FROM members WHERE id=$1", [memberId]);
  }

  /* ---------- بیک اپ (snapshots) ---------- */

  async function createSnapshot(bookId, stateJson, reason) {
    const rows = await q(
      "INSERT INTO snapshots(book_id, state_json, reason) VALUES($1,$2,$3) RETURNING id",
      [bookId, stateJson, reason || "daily"]
    );
    return rows[0].id;
  }

  async function listSnapshots(bookId) {
    // size بائٹس میں: Postgres میں octet_length، SQLite میں blob کی لمبائی
    const sizeExpr = usePg ? "octet_length(state_json)" : "length(CAST(state_json AS BLOB))";
    return q(
      "SELECT id, created_at, reason, " + sizeExpr + " AS size FROM snapshots WHERE book_id=$1 ORDER BY id DESC",
      [bookId]
    );
  }

  async function getSnapshot(bookId, snapshotId) {
    const rows = await q(
      "SELECT * FROM snapshots WHERE book_id=$1 AND id=$2",
      [bookId, snapshotId]
    );
    return rows[0] || null;
  }

  async function latestSnapshot(bookId) {
    const rows = await q(
      "SELECT id, created_at, reason FROM snapshots WHERE book_id=$1 ORDER BY id DESC LIMIT 1",
      [bookId]
    );
    return rows[0] || null;
  }

  async function pruneSnapshots(bookId, keep) {
    const k = Math.max(1, Math.floor(Number(keep)) || 14);
    await q(
      "DELETE FROM snapshots WHERE book_id=$1 AND id NOT IN " +
        "(SELECT id FROM snapshots WHERE book_id=$2 ORDER BY id DESC LIMIT " + k + ")",
      [bookId, bookId]
    );
  }

  return {
    usePg,
    init,
    createBook,
    getBookById,
    getBookByCode,
    updateBookState,
    updateBookCode,
    deleteBook,
    createMember,
    getMemberByToken,
    getMemberById,
    listMembers,
    updateMemberPerms,
    deleteMember,
    createSnapshot,
    listSnapshots,
    getSnapshot,
    latestSnapshot,
    pruneSnapshots,
  };
}

const defaultDb = createDb();
module.exports = defaultDb;
module.exports.createDb = createDb;

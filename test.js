"use strict";
/*
 * مقامی ٹیسٹ: سرور خود چلاتا ہے (SQLite، عارضی فائل)، پھر یہ معاملے آزماتا ہے:
 * - کھاتہ بنانا، کوڈ سے شامل ہونا
 * - صرف انٹری والا رکن: انٹری منظور، ترمیم اور حذف مسترد
 * - صرف دیکھنے والا رکن: لکھنا مسترد
 * - صرف ڈیلیٹ والا رکن: حذف منظور، انٹری مسترد
 * - فل کنٹرول والا رکن: ترمیم منظور، مگر کھاتہ حذف اور مالک ہٹانا مسترد
 * - کوڈ بدلنے کے بعد پرانا کوڈ ناکام
 * - رکن ہٹانے کے بعد اس کا ٹوکن ناکام
 * - خودکار بیک اپ: بنتا ہے، اسی دن دوسرا نہیں بنتا، بحالی اور ڈاؤن لوڈ صرف مالک کے لیے
 * - شرح کی حد: ناکام join، کھاتہ بنانا اور حالت لکھنا حد کے بعد 429 (چھوٹی حدوں والا دوسرا سرور)
 * - بیک اپ برقرار رکھنا: حد سے زیادہ پر پرانے حذف؛ کھاتہ حذف ہو تو بیک اپ بھی حذف
 */
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

const PORT = 3456;
const BASE = "http://localhost:" + PORT;
const DBFILE = path.join(os.tmpdir(), "khata-test-" + Date.now() + ".db");

let passed = 0, failed = 0;
const results = [];

function check(name, cond, detail) {
  if (cond) { passed++; results.push("PASS  " + name); }
  else { failed++; results.push("FAIL  " + name + (detail ? "  (" + detail + ")" : "")); }
}

async function apiAt(base, method, p, token, body) {
  const r = await fetch(base + p, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = {};
  try { j = await r.json(); } catch (e) {}
  return { status: r.status, body: j, headers: r.headers };
}

async function api(method, p, token, body) {
  return apiAt(BASE, method, p, token, body);
}

function blankState() {
  return {
    books: [{ id: "b1", name: "ٹیسٹ دکان", mode: "shop" }],
    members: [], txns: [], items: [], plots: [], todos: [], goals: [],
    budgets: [], quotations: [], trash: [], staff: [], cards: [],
    events: [], contacts: [], payroll: [], recurrings: [], rules: [],
    voiceAuto: false, invoiceSeq: 1001, quoteSeq: 1001, cardSeq: 1001,
    lang: "ur", session: { memberId: null, bookId: "b1" },
  };
}
function txn(id, amount) {
  return { id, bookId: "b1", kind: "expense", amount, category: "دکان کا خرچ", date: "2026-12-02", note: "ٹیسٹ", method: "نقد", author: "ٹیسٹ" };
}
function clone(x) { return JSON.parse(JSON.stringify(x)); }

async function waitHealth() {
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(BASE + "/api/health");
      if (r.ok) return await r.json();
    } catch (e) {}
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error("server did not start");
}

async function main() {
  const health = await waitHealth();
  check("health: سرور چل رہا ہے", health.ok === true, JSON.stringify(health));
  check("health: مقامی ڈیٹا بیس SQLite ہے", health.db === "sqlite", health.db);

  // کھاتہ بناؤ
  const created = await api("POST", "/api/books", null, { name: "ٹیسٹ دکان", ownerName: "مالک" });
  check("کھاتہ بنا (201)", created.status === 201, "status=" + created.status);
  const bookId = created.body.bookId;
  const code = created.body.shareCode;
  const ownerToken = created.body.token;
  const ownerMemberId = created.body.memberId;
  check("مالک کو کوڈ اور ٹوکن ملا", !!code && !!ownerToken && !!bookId);

  // مالک ابتدائی حالت لکھے
  let st = blankState();
  st.txns.push(txn("t1", 5000));
  let r = await api("PUT", "/api/books/" + bookId + "/state", ownerToken, { state: st });
  check("مالک: ابتدائی اندراج منظور", r.status === 200, "status=" + r.status);

  // رکن A شامل ہو (پہلے صرف دیکھنا)
  const joinA = await api("POST", "/api/books/join", null, { shareCode: code, name: "رکن انٹری" });
  check("رکن A کوڈ سے شامل ہوا", joinA.status === 201, "status=" + joinA.status);
  const tokenA = joinA.body.token;
  const idA = joinA.body.memberId;

  r = await api("GET", "/api/books/" + bookId + "/state", tokenA);
  check("رکن A: حالت دیکھ سکتا ہے", r.status === 200 && r.body.state.txns.length === 1);

  let stA = clone(r.body.state);
  stA.txns.push(txn("tX", 100));
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenA, { state: stA });
  check("رکن A (صرف دیکھنا): انٹری مسترد", r.status === 403, "status=" + r.status);

  // مالک A کو صرف انٹری دے
  r = await api("PUT", "/api/books/" + bookId + "/members/" + idA, ownerToken,
    { can_view: 1, can_add: 1, can_edit: 0, can_delete: 0 });
  check("مالک: A کی اجازت صرف انٹری کر دی", r.status === 200, "status=" + r.status);

  // A انٹری کرے: منظور
  r = await api("GET", "/api/books/" + bookId + "/state", tokenA);
  stA = clone(r.body.state);
  stA.txns.push(txn("t2", 750));
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenA, { state: stA });
  check("رکن A (صرف انٹری): نیا اندراج منظور", r.status === 200, "status=" + r.status + " " + JSON.stringify(r.body.violations || ""));

  // A ترمیم کرے: مسترد
  r = await api("GET", "/api/books/" + bookId + "/state", tokenA);
  stA = clone(r.body.state);
  stA.txns[0].amount = 9999;
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenA, { state: stA });
  check("رکن A (صرف انٹری): ترمیم مسترد", r.status === 403, "status=" + r.status);

  // A حذف کرے: مسترد
  r = await api("GET", "/api/books/" + bookId + "/state", tokenA);
  stA = clone(r.body.state);
  const removed = stA.txns.shift();
  stA.trash.push({ id: "tr1", bookId: "b1", kind: "txn", item: removed, deletedAt: "2026-12-02" });
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenA, { state: stA });
  check("رکن A (صرف انٹری): حذف مسترد", r.status === 403, "status=" + r.status);

  // رکن B: صرف دیکھنا
  const joinB = await api("POST", "/api/books/join", null, { shareCode: code, name: "رکن دیکھنا" });
  const tokenB = joinB.body.token;
  const idB = joinB.body.memberId;
  r = await api("GET", "/api/books/" + bookId + "/state", tokenB);
  check("رکن B (صرف دیکھنا): حالت ملتی ہے", r.status === 200);
  let stB = clone(r.body.state);
  stB.txns.push(txn("tB", 50));
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenB, { state: stB });
  check("رکن B (صرف دیکھنا): انٹری مسترد", r.status === 403, "status=" + r.status);
  r = await api("GET", "/api/books/" + bookId + "/state", tokenB);
  stB = clone(r.body.state);
  stB.txns[0].amount = 1;
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenB, { state: stB });
  check("رکن B (صرف دیکھنا): ترمیم مسترد", r.status === 403, "status=" + r.status);

  // رکن C: صرف ڈیلیٹ
  const joinC = await api("POST", "/api/books/join", null, { shareCode: code, name: "رکن ڈیلیٹ" });
  const tokenC = joinC.body.token;
  const idC = joinC.body.memberId;
  r = await api("PUT", "/api/books/" + bookId + "/members/" + idC, ownerToken,
    { can_view: 1, can_add: 0, can_edit: 0, can_delete: 1 });
  check("مالک: C کی اجازت صرف ڈیلیٹ کر دی", r.status === 200);
  r = await api("GET", "/api/books/" + bookId + "/state", tokenC);
  let stC = clone(r.body.state);
  const t2idx = stC.txns.findIndex((t) => t.id === "t2");
  const t2 = stC.txns.splice(t2idx, 1)[0];
  stC.trash.push({ id: "tr2", bookId: "b1", kind: "txn", item: t2, deletedAt: "2026-12-02" });
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenC, { state: stC });
  check("رکن C (صرف ڈیلیٹ): حذف منظور", r.status === 200, "status=" + r.status + " " + JSON.stringify(r.body.violations || ""));
  r = await api("GET", "/api/books/" + bookId + "/state", tokenC);
  stC = clone(r.body.state);
  stC.txns.push(txn("tC", 10));
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenC, { state: stC });
  check("رکن C (صرف ڈیلیٹ): انٹری مسترد", r.status === 403, "status=" + r.status);

  // رکن D: فل کنٹرول
  const joinD = await api("POST", "/api/books/join", null, { shareCode: code, name: "رکن فل" });
  const tokenD = joinD.body.token;
  const idD = joinD.body.memberId;
  r = await api("PUT", "/api/books/" + bookId + "/members/" + idD, ownerToken,
    { can_view: 1, can_add: 1, can_edit: 1, can_delete: 1 });
  check("مالک: D کی اجازت فل کنٹرول کر دی", r.status === 200);
  r = await api("GET", "/api/books/" + bookId + "/state", tokenD);
  let stD = clone(r.body.state);
  stD.txns[0].amount = 6000;
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenD, { state: stD });
  check("رکن D (فل کنٹرول): ترمیم منظور", r.status === 200, "status=" + r.status);
  r = await api("DELETE", "/api/books/" + bookId, tokenD);
  check("رکن D (فل کنٹرول): کھاتہ حذف مسترد", r.status === 403, "status=" + r.status);
  r = await api("DELETE", "/api/books/" + bookId + "/members/" + ownerMemberId, tokenD);
  check("رکن D (فل کنٹرول): مالک ہٹانا مسترد", r.status === 403, "status=" + r.status);
  r = await api("POST", "/api/books/" + bookId + "/regenerate-code", tokenD);
  check("رکن D (فل کنٹرول): کوڈ بدلنا مسترد", r.status === 403, "status=" + r.status);
  r = await api("PUT", "/api/books/" + bookId + "/members/" + idA, tokenD,
    { can_view: 1, can_add: 1, can_edit: 1, can_delete: 1 });
  check("رکن D (فل کنٹرول): دوسرے کی اجازت بدلنا مسترد", r.status === 403, "status=" + r.status);

  // مالک کوڈ بدلے: پرانا کوڈ ناکام
  r = await api("POST", "/api/books/" + bookId + "/regenerate-code", ownerToken);
  check("مالک: کوڈ بدلا", r.status === 200 && r.body.shareCode && r.body.shareCode !== code, "status=" + r.status);
  const newCode = r.body.shareCode;
  r = await api("POST", "/api/books/join", null, { shareCode: code, name: "دیر سے آنے والا" });
  check("پرانے کوڈ سے شامل ہونا ناکام", r.status === 404, "status=" + r.status);
  r = await api("POST", "/api/books/join", null, { shareCode: newCode, name: "نیا رکن" });
  check("نئے کوڈ سے شامل ہونا منظور", r.status === 201, "status=" + r.status);

  // مالک B کو ہٹائے: B کا ٹوکن ناکام
  r = await api("DELETE", "/api/books/" + bookId + "/members/" + idB, ownerToken);
  check("مالک: رکن B ہٹایا", r.status === 200, "status=" + r.status);
  r = await api("GET", "/api/books/" + bookId + "/state", tokenB);
  check("ہٹائے گئے رکن کا ٹوکن ناکام", r.status === 401, "status=" + r.status);

  // ٹوکن کے بغیر اور غلط کھاتے کا ٹوکن
  r = await api("GET", "/api/books/" + bookId + "/state", null);
  check("ٹوکن کے بغیر حالت نہیں ملتی", r.status === 401, "status=" + r.status);
  const other = await api("POST", "/api/books", null, { name: "دوسرا کھاتہ", ownerName: "کوئی اور" });
  r = await api("GET", "/api/books/" + bookId + "/state", other.body.token);
  check("دوسرے کھاتے کا ٹوکن یہاں نہیں چلتا", r.status === 403, "status=" + r.status);

  /* ---------- خودکار بیک اپ ---------- */
  r = await api("GET", "/api/books/" + bookId + "/snapshots", ownerToken);
  check("بیک اپ: مالک کو فہرست ملتی ہے", r.status === 200 && Array.isArray(r.body.snapshots) && r.body.snapshots.length >= 1, "status=" + r.status);
  const snapCount1 = r.body.snapshots.length;
  const firstSnap = r.body.snapshots[r.body.snapshots.length - 1];
  check("بیک اپ: اندراج میں وقت، وجہ اور سائز ہے",
    !!firstSnap.created_at && firstSnap.reason === "daily" && firstSnap.size > 0,
    JSON.stringify(firstSnap));

  // اسی دن دوسری لکھائی پر نیا خودکار بیک اپ نہیں بنتا
  r = await api("GET", "/api/books/" + bookId + "/state", ownerToken);
  const stS = clone(r.body.state);
  stS.txns.push(txn("tS", 10));
  r = await api("PUT", "/api/books/" + bookId + "/state", ownerToken, { state: stS });
  check("بیک اپ جانچ: مالک کی نئی لکھائی منظور", r.status === 200, "status=" + r.status);
  r = await api("GET", "/api/books/" + bookId + "/snapshots", ownerToken);
  check("بیک اپ: اسی دن دوسرا خودکار نہیں بنا", r.body.snapshots.length === snapCount1,
    "پہلے=" + snapCount1 + " اب=" + r.body.snapshots.length);

  // غیر مالک (فل کنٹرول بھی) بیک اپ نہیں دیکھ سکتا، بحال نہیں کر سکتا
  r = await api("GET", "/api/books/" + bookId + "/snapshots", tokenD);
  check("بیک اپ: غیر مالک کو فہرست مسترد", r.status === 403, "status=" + r.status);
  r = await api("POST", "/api/books/" + bookId + "/snapshots/" + firstSnap.id + "/restore", tokenD);
  check("بیک اپ: غیر مالک کی بحالی مسترد", r.status === 403, "status=" + r.status);
  r = await api("GET", "/api/books/" + bookId + "/snapshots/" + firstSnap.id + "/download", tokenD);
  check("بیک اپ: غیر مالک کا ڈاؤن لوڈ مسترد", r.status === 403, "status=" + r.status);

  // مالک ڈاؤن لوڈ کرے: JSON فائل
  const dl = await fetch(BASE + "/api/books/" + bookId + "/snapshots/" + firstSnap.id + "/download", {
    headers: { Authorization: "Bearer " + ownerToken },
  });
  const dlJson = await dl.json().catch(() => null);
  check("بیک اپ: مالک کا ڈاؤن لوڈ JSON فائل ہے",
    dl.status === 200 &&
    (dl.headers.get("content-disposition") || "").includes("attachment") &&
    !!dlJson && Array.isArray(dlJson.books),
    "status=" + dl.status);

  // مالک پہلا بیک اپ بحال کرے: حالت واپس پہلی والی (t1 = 5000، ایک اندراج)
  r = await api("POST", "/api/books/" + bookId + "/snapshots/" + firstSnap.id + "/restore", ownerToken);
  check("بیک اپ: مالک کی بحالی منظور", r.status === 200 && !!r.body.backupSnapshotId, "status=" + r.status);
  r = await api("GET", "/api/books/" + bookId + "/state", ownerToken);
  check("بیک اپ: بحال شدہ حالت درست ہے",
    r.status === 200 && r.body.state.txns.length === 1 && r.body.state.txns[0].amount === 5000,
    JSON.stringify(r.body.state && r.body.state.txns));
  r = await api("GET", "/api/books/" + bookId + "/snapshots", ownerToken);
  check("بیک اپ: بحالی سے پہلے کی حالت خود محفوظ ہوئی",
    r.body.snapshots.length === snapCount1 + 1 && r.body.snapshots[0].reason === "before-restore",
    JSON.stringify(r.body.snapshots[0]));

  // حفاظتی headers
  const hh = await fetch(BASE + "/api/health");
  check("headers: nosniff، referrer اور no-store موجود ہیں",
    hh.headers.get("x-content-type-options") === "nosniff" &&
    !!hh.headers.get("referrer-policy") &&
    (hh.headers.get("cache-control") || "").includes("no-store"),
    JSON.stringify({
      xcto: hh.headers.get("x-content-type-options"),
      rp: hh.headers.get("referrer-policy"),
      cc: hh.headers.get("cache-control"),
    }));

  // مالک کھاتہ حذف کرے
  r = await api("DELETE", "/api/books/" + bookId, ownerToken);
  check("مالک: کھاتہ حذف منظور", r.status === 200, "status=" + r.status);
  r = await api("GET", "/api/books/" + bookId + "/state", ownerToken);
  check("حذف کے بعد حالت نہیں ملتی", r.status === 401 || r.status === 404, "status=" + r.status);

  // فرنٹ اینڈ فائل ملتی ہے
  const page = await fetch(BASE + "/");
  const html = await page.text();
  check("فرنٹ اینڈ: صفحہ ملتا ہے اور دروازہ موجود ہے", page.status === 200 && html.includes("مشترکہ کھاتہ بنائیں") && html.includes("ai_khata_github_v1"));

  await limitedTests();
}

/* چھوٹی حدوں والا دوسرا سرور اسی عمل میں: شرح کی حد اور بیک اپ برقرار رکھنا */
async function limitedTests() {
  const dbFile2 = path.join(os.tmpdir(), "khata-test-limit-" + Date.now() + ".db");
  delete process.env.DATABASE_URL;
  process.env.SQLITE_FILE = dbFile2;
  const { createApp, createDb } = require("./server.js");
  const db2 = createDb({});
  await db2.init();
  const app2 = createApp(db2, {
    snapshotKeep: 3,
    rateLimits: { joinFailMax: 3, createMax: 2, putMax: 3 },
  });
  const srv2 = app2.listen(0);
  const base2 = "http://localhost:" + srv2.address().port;
  try {
    // کھاتہ بنانے کی حد: 2 منظور، تیسرا 429
    const c1 = await apiAt(base2, "POST", "/api/books", null, { name: "حد والا کھاتہ", ownerName: "مالک" });
    check("حد: پہلا کھاتہ بنا", c1.status === 201, "status=" + c1.status);
    const c2 = await apiAt(base2, "POST", "/api/books", null, { name: "دوسرا", ownerName: "مالک" });
    check("حد: دوسرا کھاتہ بنا", c2.status === 201, "status=" + c2.status);
    const c3 = await apiAt(base2, "POST", "/api/books", null, { name: "تیسرا", ownerName: "مالک" });
    check("حد: تیسرا کھاتہ 429", c3.status === 429 && c3.body.error === "rate_limited", "status=" + c3.status);

    // ناکام join کی حد: 3 بار 404، چوتھی بار 429، درست کوڈ بھی بند
    let statuses = [];
    for (let i = 0; i < 3; i++) {
      const jr = await apiAt(base2, "POST", "/api/books/join", null, { shareCode: "00000000", name: "آزمانے والا" });
      statuses.push(jr.status);
    }
    check("حد: تین ناکام join پر 404", statuses.join(",") === "404,404,404", statuses.join(","));
    let jr = await apiAt(base2, "POST", "/api/books/join", null, { shareCode: "00000000", name: "آزمانے والا" });
    check("حد: چوتھی ناکام کوشش پر 429", jr.status === 429 && jr.body.error === "rate_limited", "status=" + jr.status);
    jr = await apiAt(base2, "POST", "/api/books/join", null, { shareCode: c1.body.shareCode, name: "اصل رکن" });
    check("حد: بندش کے دوران درست کوڈ بھی 429", jr.status === 429, "status=" + jr.status);

    // حالت لکھنے کی حد فی ٹوکن: 3 منظور، چوتھی 429
    const st = blankState();
    st.txns.push(txn("t1", 100));
    statuses = [];
    for (let i = 0; i < 3; i++) {
      const pr = await apiAt(base2, "PUT", "/api/books/" + c1.body.bookId + "/state", c1.body.token, { state: st });
      statuses.push(pr.status);
    }
    check("حد: تین لکھائیاں منظور", statuses.join(",") === "200,200,200", statuses.join(","));
    const pr4 = await apiAt(base2, "PUT", "/api/books/" + c1.body.bookId + "/state", c1.body.token, { state: st });
    check("حد: چوتھی لکھائی 429", pr4.status === 429 && pr4.body.error === "rate_limited", "status=" + pr4.status);

    // بیک اپ برقرار رکھنا: keep=3، بار بار بحالی پر بھی فہرست 3 سے آگے نہیں بڑھتی
    let sr = await apiAt(base2, "GET", "/api/books/" + c1.body.bookId + "/snapshots", c1.body.token);
    check("بیک اپ: حد والے سرور پر روزانہ بیک اپ بنا", sr.status === 200 && sr.body.snapshots.length === 1,
      "status=" + sr.status + " count=" + (sr.body.snapshots || []).length);
    let restoreOk = true;
    for (let i = 0; i < 5; i++) {
      sr = await apiAt(base2, "GET", "/api/books/" + c1.body.bookId + "/snapshots", c1.body.token);
      const latestId = sr.body.snapshots[0].id;
      const rr = await apiAt(base2, "POST", "/api/books/" + c1.body.bookId + "/snapshots/" + latestId + "/restore", c1.body.token);
      if (rr.status !== 200) restoreOk = false;
    }
    check("بیک اپ: بار بار بحالی منظور", restoreOk);
    sr = await apiAt(base2, "GET", "/api/books/" + c1.body.bookId + "/snapshots", c1.body.token);
    check("بیک اپ: پرانے حذف ہو کر آخری 3 رہ گئے", sr.body.snapshots.length === 3,
      "count=" + sr.body.snapshots.length);

    // کھاتہ حذف ہو تو بیک اپ بھی حذف
    const dr = await apiAt(base2, "DELETE", "/api/books/" + c1.body.bookId, c1.body.token);
    check("بیک اپ جانچ: کھاتہ حذف منظور", dr.status === 200, "status=" + dr.status);
    const left = await db2.listSnapshots(c1.body.bookId);
    check("بیک اپ: کھاتہ حذف ہونے پر بیک اپ بھی ختم", left.length === 0, "باقی=" + left.length);
  } finally {
    srv2.close();
    try { fs.unlinkSync(dbFile2); } catch (e) {}
  }
}

const server = spawn("node", ["server.js"], {
  cwd: __dirname,
  env: { ...process.env, PORT: String(PORT), SQLITE_FILE: DBFILE, DATABASE_URL: "" },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => { serverLog += d; });
server.stderr.on("data", (d) => { serverLog += d; });

main()
  .catch((e) => {
    failed++;
    results.push("FAIL  ٹیسٹ خود رک گیا: " + e.message);
  })
  .finally(() => {
    server.kill("SIGTERM");
    try { fs.unlinkSync(DBFILE); } catch (e) {}
    console.log(results.join("\n"));
    console.log("----");
    console.log("کامیاب: " + passed + "، ناکام: " + failed);
    if (failed > 0) {
      console.log("سرور لاگ:\n" + serverLog.slice(-2000));
      process.exit(1);
    }
  });

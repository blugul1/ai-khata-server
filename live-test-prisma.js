// Live test against the Prisma deployment. Creates a test book, exercises
// sharing + permissions, then deletes the book.
const BASE = "https://fp3zo97pz5yxdie3zb2skjfp.sin.prisma.build";
let pass = 0, fail = 0;
function check(name, ok, extra) {
  console.log((ok ? "PASS" : "FAIL") + " | " + name + (extra ? " | " + extra : ""));
  ok ? pass++ : fail++;
}
async function api(method, p, token, body) {
  const r = await fetch(BASE + p, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let j = {};
  try { j = await r.json(); } catch (e) {}
  return { status: r.status, body: j };
}
function blankState() {
  return {
    books: [{ id: "b1", name: "لائیو ٹیسٹ", mode: "shop" }],
    members: [], txns: [], items: [], plots: [], todos: [], goals: [],
    budgets: [], quotations: [], trash: [], staff: [], cards: [],
    events: [], contacts: [], payroll: [], recurrings: [], rules: [],
    voiceAuto: false, invoiceSeq: 1001, quoteSeq: 1001, cardSeq: 1001,
    lang: "ur", session: { memberId: null, bookId: "b1" },
  };
}
function txn(id, amount) {
  return { id, bookId: "b1", kind: "expense", amount, category: "ٹیسٹ", date: "2026-12-02", note: "لائیو ٹیسٹ", method: "نقد", author: "ٹیسٹ" };
}
const clone = (x) => JSON.parse(JSON.stringify(x));

(async () => {
  const t0 = Date.now();
  const h = await api("GET", "/api/health");
  check("health ok", h.status === 200 && h.body.ok === true, JSON.stringify(h.body));
  check("health db is postgres", h.body.db === "postgres", h.body.db);
  console.log("first response ms:", Date.now() - t0);

  const page = await (await fetch(BASE + "/")).text();
  check("page has Urdu gate", page.includes("مشترکہ کھاتہ بنائیں"));
  check("page has auto-refresh", page.includes("visibilitychange"));
  check("page has barcode scan", page.includes("بار کوڈ اسکین"));
  check("page has app", page.length > 100000, "bytes=" + page.length);
  const sw = await fetch(BASE + "/sw.js");
  check("sw.js 200", sw.status === 200, "status=" + sw.status);
  const mf = await fetch(BASE + "/manifest.webmanifest");
  check("manifest 200", mf.status === 200, "status=" + mf.status);

  const created = await api("POST", "/api/books", null, { name: "لائیو ٹیسٹ دکان", ownerName: "مالک" });
  check("create book 201", created.status === 201, "status=" + created.status);
  const { bookId, shareCode: code, token: ownerToken } = created.body;
  check("got code+token", !!code && !!ownerToken && !!bookId);

  let st = blankState();
  st.txns.push(txn("t1", 5000));
  let r = await api("PUT", "/api/books/" + bookId + "/state", ownerToken, { state: st });
  check("owner write 200", r.status === 200, "status=" + r.status);

  const join = await api("POST", "/api/books/join", null, { shareCode: code, name: "رکن ٹیسٹ" });
  check("member join 201", join.status === 201, "status=" + join.status);
  const tokenA = join.body.token, idA = join.body.memberId;

  r = await api("GET", "/api/books/" + bookId + "/state", tokenA);
  check("member read 200 with 1 txn", r.status === 200 && r.body.state.txns.length === 1);

  let stA = clone(r.body.state);
  stA.txns.push(txn("tX", 100));
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenA, { state: stA });
  check("view-only member write rejected 403", r.status === 403, "status=" + r.status);

  r = await api("PUT", "/api/books/" + bookId + "/members/" + idA, ownerToken, { can_view: 1, can_add: 1, can_edit: 0, can_delete: 0 });
  check("owner grants add-only 200", r.status === 200, "status=" + r.status);

  r = await api("GET", "/api/books/" + bookId + "/state", tokenA);
  stA = clone(r.body.state);
  stA.txns.push(txn("t2", 750));
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenA, { state: stA });
  check("add-only member add 200", r.status === 200, "status=" + r.status);

  r = await api("GET", "/api/books/" + bookId + "/state", tokenA);
  stA = clone(r.body.state);
  stA.txns[0].amount = 9999;
  r = await api("PUT", "/api/books/" + bookId + "/state", tokenA, { state: stA });
  check("add-only member edit rejected 403", r.status === 403, "status=" + r.status);

  r = await api("GET", "/api/books/" + bookId + "/snapshots", ownerToken);
  check("owner snapshot list 200 with >=1", r.status === 200 && Array.isArray(r.body.snapshots) && r.body.snapshots.length >= 1,
    "status=" + r.status + " count=" + (r.body.snapshots ? r.body.snapshots.length : "?"));
  const snapId = r.body.snapshots && r.body.snapshots[0] && r.body.snapshots[0].id;

  r = await api("GET", "/api/books/" + bookId + "/snapshots", tokenA);
  check("non-owner snapshot list rejected 403", r.status === 403, "status=" + r.status);

  if (snapId) {
    r = await api("POST", "/api/books/" + bookId + "/snapshots/" + snapId + "/restore", ownerToken, {});
    check("owner restore 200", r.status === 200, "status=" + r.status);
    r = await api("GET", "/api/books/" + bookId + "/snapshots", ownerToken);
    check("before-restore snapshot exists", r.status === 200 && r.body.snapshots.some((s) => s.reason === "before-restore"));
    const dl = await fetch(BASE + "/api/books/" + bookId + "/snapshots/" + snapId + "/download",
      { headers: { Authorization: "Bearer " + ownerToken } });
    check("owner snapshot download 200", dl.status === 200, "status=" + dl.status);
  }

  r = await api("DELETE", "/api/books/" + bookId, ownerToken);
  check("owner deletes test book 200", r.status === 200, "status=" + r.status);

  console.log("TOTAL pass=" + pass + " fail=" + fail);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error("ERROR", e.message); process.exit(1); });

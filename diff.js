"use strict";
/*
 * حالت کے فرق سے اجازت کی جانچ۔
 * پرانی حالت اور نئی حالت کا موازنہ کر کے بتاتا ہے کہ کون سی تبدیلی کس اجازت سے جڑی ہے:
 * - نیا اندراج شامل ہوا  -> can_add چاہیے
 * - اندراج بدلا          -> can_edit چاہیے
 * - اندراج حذف ہوا       -> can_delete چاہیے
 * خاص اصول:
 * - trash (ریسائیکل بن) میں شامل یا حذف ہونا حذف ہی گنا جاتا ہے، کیونکہ ایپ میں حذف شدہ چیز وہیں جاتی ہے۔
 * - members (ایپ کے اندر کے ارکان) شامل یا بدلنا ترمیم گنا جاتا ہے، حذف کرنا حذف گنا جاتا ہے۔
 * - session, lang, voiceAuto اور سلسلہ نمبر (invoiceSeq وغیرہ) جانچ سے باہر ہیں:
 *   یہ ہر صارف کی اپنی سکرین کی حالت اور خودکار گنتی ہیں، کھاتے کا اصل ڈیٹا نہیں۔
 */
const COLLECTIONS = [
  "books", "members", "txns", "items", "plots", "todos", "goals",
  "budgets", "quotations", "trash", "staff", "cards", "events",
  "contacts", "payroll", "recurrings", "rules",
];
const IGNORE_KEYS = new Set([
  "session", "lang", "voiceAuto", "invoiceSeq", "quoteSeq", "cardSeq",
]);

function stable(x) {
  return JSON.stringify(x === undefined ? null : x);
}

function indexById(arr) {
  const map = new Map();
  let ok = true;
  for (const item of arr || []) {
    if (!item || typeof item !== "object" || item.id === undefined || item.id === null) {
      ok = false;
      break;
    }
    map.set(String(item.id), item);
  }
  return { map, ok };
}

function neededPerm(collection, kind) {
  if (collection === "trash") {
    return kind === "changed" ? "can_edit" : "can_delete";
  }
  if (collection === "members") {
    return kind === "removed" ? "can_delete" : "can_edit";
  }
  if (kind === "added") return "can_add";
  if (kind === "removed") return "can_delete";
  return "can_edit";
}

/*
 * واپس کرتا ہے: خلاف ورزیوں کی فہرست [{collection, kind, id, needs}]
 * خالی فہرست کا مطلب ہے تبدیلی اجازت کے اندر ہے۔
 */
function findViolations(oldState, newState, perms) {
  const violations = [];
  const oldS = oldState && typeof oldState === "object" ? oldState : {};
  const newS = newState && typeof newState === "object" ? newState : {};

  for (const coll of COLLECTIONS) {
    const oldArr = Array.isArray(oldS[coll]) ? oldS[coll] : [];
    const newArr = Array.isArray(newS[coll]) ? newS[coll] : [];
    const o = indexById(oldArr);
    const n = indexById(newArr);

    if (!o.ok || !n.ok) {
      // کسی اندراج کی id نہیں: پورا مجموعہ بدلا تو ترمیم گنو
      if (stable(oldArr) !== stable(newArr) && !perms.can_edit) {
        violations.push({ collection: coll, kind: "changed", id: null, needs: "can_edit" });
      }
      continue;
    }

    for (const [id, item] of n.map) {
      if (!o.map.has(id)) {
        const needs = neededPerm(coll, "added");
        if (!perms[needs]) violations.push({ collection: coll, kind: "added", id, needs });
      } else if (stable(o.map.get(id)) !== stable(item)) {
        const needs = neededPerm(coll, "changed");
        if (!perms[needs]) violations.push({ collection: coll, kind: "changed", id, needs });
      }
    }
    for (const id of o.map.keys()) {
      if (!n.map.has(id)) {
        const needs = neededPerm(coll, "removed");
        if (!perms[needs]) violations.push({ collection: coll, kind: "removed", id, needs });
      }
    }
  }

  // باقی اوپر والی قدریں (مجموعوں اور نظر انداز شدہ کلیدوں کے سوا) بدلنا ترمیم ہے
  const keys = new Set([...Object.keys(oldS), ...Object.keys(newS)]);
  for (const k of keys) {
    if (COLLECTIONS.includes(k) || IGNORE_KEYS.has(k)) continue;
    if (stable(oldS[k]) !== stable(newS[k]) && !perms.can_edit) {
      violations.push({ collection: k, kind: "changed", id: null, needs: "can_edit" });
    }
  }

  return violations;
}

module.exports = { COLLECTIONS, IGNORE_KEYS, findViolations };

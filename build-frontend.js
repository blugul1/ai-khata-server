"use strict";
/*
 * فرنٹ اینڈ بناتا ہے:
 * موجودہ سٹیٹک ایپ کی کاپی لے کر اس کے <body> کے فوراً بعد
 * مشترکہ موڈ والا حصہ (frontend/gate-snippet.html) لگا کر
 * public/index.html لکھتا ہے۔
 * ماخذ کا راستہ APP_SOURCE سے بدلا جا سکتا ہے۔
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC =
  process.env.APP_SOURCE ||
  path.join(
    os.homedir(),
    "workspace/your_files/ai-khhth-ddysh-bwrdd-2/ai-khhth-ddysh-bwrdd-2.html"
  );
const SNIPPET = path.join(__dirname, "frontend", "gate-snippet.html");
const OUT = path.join(__dirname, "public", "index.html");

if (!fs.existsSync(SRC)) {
  console.error("App source not found: " + SRC);
  process.exit(1);
}
const app = fs.readFileSync(SRC, "utf8");
const snippet = fs.readFileSync(SNIPPET, "utf8");

const marker = "<body>";
const idx = app.indexOf(marker);
if (idx < 0) {
  console.error("Could not find <body> in app source.");
  process.exit(1);
}
const out = app.slice(0, idx + marker.length) + "\n" + snippet + "\n" + app.slice(idx + marker.length);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out, "utf8");
console.log("public/index.html written (" + out.length + " chars) from " + SRC);

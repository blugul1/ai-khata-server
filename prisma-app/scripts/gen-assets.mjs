// public/ کی فائلیں پڑھ کر src/assets.ts لکھتا ہے، تاکہ فرنٹ اینڈ
// Prisma Compute کے بنڈل کے اندر شامل ہو جائے (وہاں public/ فولڈر نہیں ہوتا)۔
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, '..', '..', 'public');

const files = [
  { route: '/', file: 'index.html', contentType: 'text/html; charset=utf-8', base64: false },
  { route: '/index.html', file: 'index.html', contentType: 'text/html; charset=utf-8', base64: false },
  { route: '/manifest.webmanifest', file: 'manifest.webmanifest', contentType: 'application/manifest+json', base64: false },
  { route: '/sw.js', file: 'sw.js', contentType: 'text/javascript; charset=utf-8', base64: false },
  { route: '/icon-192.png', file: 'icon-192.png', contentType: 'image/png', base64: true },
  { route: '/icon-512.png', file: 'icon-512.png', contentType: 'image/png', base64: true },
  { route: '/icon-512-maskable.png', file: 'icon-512-maskable.png', contentType: 'image/png', base64: true },
  { route: '/apple-touch-icon.png', file: 'apple-touch-icon.png', contentType: 'image/png', base64: true },
];

const assets = {};
for (const f of files) {
  const buf = readFileSync(join(pub, f.file));
  assets[f.route] = {
    contentType: f.contentType,
    base64: f.base64,
    body: f.base64 ? buf.toString('base64') : buf.toString('utf8'),
  };
}

const out =
  '// یہ فائل scripts/gen-assets.mjs سے خود بنتی ہے۔ ہاتھ سے نہ بدلیں۔\n' +
  'export const assets: Record<string, { contentType: string; base64: boolean; body: string }> = ' +
  JSON.stringify(assets) +
  ';\n';

mkdirSync(join(here, '..', 'src'), { recursive: true });
writeFileSync(join(here, '..', 'src', 'assets.ts'), out, 'utf8');
console.log('src/assets.ts written:', Object.keys(assets).length, 'assets');

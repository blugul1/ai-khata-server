import service from './service.ts';

import khata from '../../server.js';

import { assets } from './assets.ts';

const { db } = service.load();

const khataDb = khata.createDb({ url: db.url });

const app = khata.createApp(khataDb);

// Prisma Compute پر public/ فولڈر موجود نہیں ہوتا، اس لیے فرنٹ اینڈ فائلیں
// بلڈ کے وقت بنڈل میں شامل ہوتی ہیں (scripts/gen-assets.mjs دیکھیں)۔
for (const [route, asset] of Object.entries(assets)) {

  app.get(route, (_req, res) => {

    res.setHeader('Content-Type', asset.contentType);

    res.setHeader('Cache-Control', route === '/sw.js' ? 'no-cache' : 'public, max-age=3600');

    res.send(asset.base64 ? Buffer.from(asset.body, 'base64') : asset.body);

  });

}

await khataDb.init();

app.listen(service.port(), '0.0.0.0', () => {

  console.log('AI Khata server (Prisma Compute) listening on port ' + service.port());

});

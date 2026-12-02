import { appRoot } from '@prisma/composer';

import { publicUrl, rawPostgres } from '@prisma/composer-prisma-cloud';

import webService from './src/service.ts';

export default appRoot('ai-khata-server', ({ provision }) => {

  const db = provision(rawPostgres({ name: 'database' }));

  const web = provision(webService, { deps: { db } });

  provision(publicUrl({ id: 'site', url: publicUrl.prismaBuild(), target: web.http }));

});

import { defineConfig as composer } from '@prisma/composer/config';

import { nodeBuild } from '@prisma/composer/node/control';

import { prismaCloud, prismaState } from '@prisma/composer-prisma-cloud/control';

import { definePrismaConfig } from 'prisma/config';

export default definePrismaConfig({

  composer: composer({

    entry: './module.ts',

    // ریجن: ap-southeast-1 (سنگاپور) پاکستان کے قریب ترین دستیاب ریجن ہے۔
    extensions: [prismaCloud({ region: 'ap-southeast-1' }), nodeBuild()],

    state: prismaState(),

  }),

});

import 'dotenv/config';
import { defineConfig } from 'prisma/config';

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations'
  },
  datasource: {
    url:
      process.env['DATABASE_URL'] ??
      'postgresql://aidlc:aidlc_local_dev_password@localhost:5432/aidlc?schema=public'
  }
});

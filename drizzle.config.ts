import dotenv from 'dotenv';
import path from 'node:path';
import { defineConfig } from 'drizzle-kit';

dotenv.config({
  path: process.env.NODE_ENV === 'production' ? '.env' : '.env.development',
});
dotenv.config();

const dataDir = path.resolve(process.env.DATA_DIR ?? './data');

export default defineConfig({
  schema: './src/server/db/schema.ts',
  out: './drizzle',
  dialect: 'sqlite',
  dbCredentials: {
    url: path.join(dataDir, 'app.db'),
  },
});

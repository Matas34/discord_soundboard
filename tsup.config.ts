import { defineConfig } from 'tsup';

export default defineConfig({
  entry: {
    index: 'src/server/index.ts',
    backup: 'scripts/backup.ts',
  },
  outDir: 'dist/server',
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  clean: true,
  splitting: false,
  external: ['better-sqlite3'],
});

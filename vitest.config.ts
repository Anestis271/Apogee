import { resolve } from 'node:path';
import solidPlugin from 'vite-plugin-solid';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;

export default defineConfig({
  plugins: [solidPlugin()],
  resolve: {
    alias: {
      '@apogee/protocol': resolve(root, 'packages/generated-types/src/index.ts'),
      '@apogee/kernel': resolve(root, 'packages/kernel/src/index.ts'),
      '@apogee/motion': resolve(root, 'packages/motion/src/index.ts'),
      '@apogee/soft-glass': resolve(root, 'packages/soft-glass/src/index.ts'),
      '@apogee/ui-kit': resolve(root, 'packages/ui-kit/src/index.tsx'),
    },
  },
  test: {
    environment: 'happy-dom',
    include: ['packages/**/*.test.{ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', 'crates/**'],
  },
});

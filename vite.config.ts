import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import solidPlugin from 'vite-plugin-solid';

const root = import.meta.dirname;
const outDir = resolve(root, 'crates/apogee-daemon/embedded-dist');

export default defineConfig({
  plugins: [
    solidPlugin(),
    {
      name: 'apogee-preserve-gitkeep',
      closeBundle() {
        writeFileSync(
          resolve(outDir, '.gitkeep'),
          '// Placeholder keepfile so rust-embed compiles cleanly before `npm run build`.\n'
        );
      },
    },
  ],
  resolve: {
    alias: {
      '@apogee/protocol': resolve(root, 'packages/generated-types/src/index.ts'),
      '@apogee/kernel': resolve(root, 'packages/kernel/src/index.ts'),
      '@apogee/motion': resolve(root, 'packages/motion/src/index.ts'),
      '@apogee/soft-glass': resolve(root, 'packages/soft-glass/src/index.ts'),
      '@apogee/ui-kit': resolve(root, 'packages/ui-kit/src/index.tsx'),
    },
  },
  css: {
    transformer: 'lightningcss',
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'esnext',
    minify: 'esbuild',
    cssMinify: 'lightningcss',
    lib: false,
    rollupOptions: {
      preserveEntrySignatures: 'strict',
      input: {
        kernel: resolve(root, 'packages/kernel/src/index.ts'),
        'plugins/theme-optics': resolve(root, 'packages/plugins/theme-optics/src/index.ts'),
        'plugins/console': resolve(root, 'packages/plugins/console/src/index.tsx'),
        'plugins/wallpaper': resolve(root, 'packages/plugins/wallpaper/src/index.ts'),
        'plugins/mascot': resolve(root, 'packages/plugins/mascot/src/index.ts'),
        'plugins/host-i18n': resolve(root, 'packages/plugins/host-i18n/src/index.ts'),
      },
      output: {
        format: 'es',
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});

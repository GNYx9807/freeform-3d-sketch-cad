import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Injects all built hashed JS/CSS chunks (including lazy-loaded dynamic import chunks)
 * into dist/sw.js so offline PWA users never fail when opening Export/Import/AI/Slice offline.
 */
function precacheSwPlugin() {
  return {
    name: 'precache-sw-assets',
    closeBundle() {
      const distDir = path.resolve('dist');
      const swPath = path.join(distDir, 'sw.js');
      const assetsDir = path.join(distDir, 'assets');
      if (!fs.existsSync(swPath) || !fs.existsSync(assetsDir)) return;

      const assetFiles = fs
        .readdirSync(assetsDir)
        .filter((f) => f.endsWith('.js') || f.endsWith('.css'))
        .sort()
        .map((f) => `./assets/${f}`);

      const swSrc = fs.readFileSync(swPath, 'utf8');
      const patched = swSrc.replace(
        '/* __PRECACHE_ASSETS__ */ []',
        JSON.stringify(assetFiles)
      );
      fs.writeFileSync(swPath, patched, 'utf8');
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [precacheSwPlugin()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
  server: {
    port: 5173,
    strictPort: false,
  },
});

import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { cloudflare } from '@cloudflare/vite-plugin';
import { SITE_URL } from './src/lib/siteUrl';
const criticalShellPath = fileURLToPath(new URL('./src/critical-shell.css', import.meta.url));

function perfFirstPaintPlugin() {
  return {
    name: 'perf-first-paint',
    transformIndexHtml: {
      order: 'post',
      handler(html: string) {
        const critical = readFileSync(criticalShellPath, 'utf-8');
        const next = html.replace(
          /(<meta name="viewport"[^>]*\/>)\s*/,
          `$1\n    <style id="critical-shell">${critical}</style>\n`,
        );
        return next;
      },
    },
  };
}

function emitSeoArtifacts(base: string): Plugin {
  return {
    name: 'emit-seo-artifacts',
    closeBundle() {
      if (this.environment.name !== 'client') return;
      const paths = ['/', '/work', '/about', '/contact'];
      const locs = paths.map((p) => `  <url>\n    <loc>${base}${p === '/' ? '/' : p}</loc>\n  </url>`);
      const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${locs.join('\n')}\n</urlset>\n`;
      const robots = `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`;
      const outDir = resolve(this.environment.config.build.outDir);
      writeFileSync(resolve(outDir, 'sitemap.xml'), sitemap);
      writeFileSync(resolve(outDir, 'robots.txt'), robots);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const base = (env.VITE_SITE_URL || SITE_URL).replace(/\/$/, '');
  if (mode === 'production' && (!base.startsWith('https://') || new URL(base).hostname === 'localhost' || new URL(base).hostname === '127.0.0.1')) {
    throw new Error('Production VITE_SITE_URL must be a public HTTPS origin');
  }
  return {
    plugins: [react(), perfFirstPaintPlugin(), emitSeoArtifacts(base), cloudflare()],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return;
            if (id.includes('react-router')) return 'vendor-router';
            if (id.includes('react-helmet-async')) return 'vendor-helmet';
            if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
              return 'vendor-react';
            }
          },
        },
      },
    },
    server: {
      proxy: {
        // `bun run dev` starts the Bun API on 3001; use `bun run dev:site` for Vite only
        '/api': { target: 'http://127.0.0.1:3001', changeOrigin: true },
      },
    },
  };
});

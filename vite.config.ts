import { initialSearchBody, startPersonalizedSearch } from './lib/searchStartup';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react-swc';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';

/** Fetch both lazy route levels alongside the entry script on direct search visits. */
function preloadSearch(): Plugin {
  let start = '';
  return {
    name: 'preload-search',
    configResolved(config) {
      if (!config.env.VITE_API_URL) {
        start = `(${startPersonalizedSearch.toString()})(${JSON.stringify(initialSearchBody)});`;
      }
    },
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        if (!bundle) return html;
        const files = new Set<string>();
        function visit(file: string) {
          const chunk = bundle?.[file];
          if (!chunk || chunk.type !== 'chunk' || files.has(file)) return;
          files.add(file);
          chunk.imports.forEach(visit);
        }
        for (const chunk of Object.values(bundle)) {
          if (
            chunk.type === 'chunk' &&
            /\/(AppProvidersLayout|pages\/SearchPage)\.tsx$/.test(chunk.facadeModuleId ?? '')
          ) {
            visit(chunk.fileName);
          }
        }
        const urls = [...files]
          .map((file) => '/' + file)
          .filter((url) => !html.includes('"' + url + '"'));
        return [
          {
            tag: 'script',
            injectTo: 'head',
            children: `if(location.pathname==='/search'||location.pathname==='/search/'){
            ${start}
            for(const href of ${JSON.stringify(urls)}){
              const link=document.createElement('link');
              link.rel='modulepreload';link.crossOrigin='';link.href=href;
              document.head.append(link);
            }
          }`,
          },
        ];
      },
    },
  };
}

/** Let the inline home hero paint before the extracted application CSS arrives. */
function deferAppCss(): Plugin {
  return {
    name: 'defer-app-css',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace(
          /<link rel="stylesheet" crossorigin href="(\/assets\/[^"]+\.css)">/g,
          (_match, href: string) =>
            [
              `<link rel="preload" href="${href}" as="style" onload="this.onload=null;this.rel='stylesheet'">`,
              `<noscript><link rel="stylesheet" href="${href}"></noscript>`,
            ].join('\n    ')
        );
      },
    },
  };
}

export default defineConfig(() => ({
  server: {
    host: '::',
    port: 5173,
  },
  preview: {
    proxy: {
      '/api': {
        target: 'https://anime.significanthobbies.com',
        changeOrigin: true,
      },
    },
  },
  plugins: [react(), tailwindcss(), deferAppCss(), preloadSearch()],
  css: {
    transformer: 'lightningcss',
    lightningcss: {
      drafts: { customMedia: true },
    },
  },
  build: {
    cssMinify: 'lightningcss',
    modulePreload: { polyfill: false },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('posthog-js')) return 'posthog';
            if (id.includes('@tanstack/react-router')) return 'router';
            const packagePath = id.split('/node_modules/').at(-1);
            if (packagePath?.startsWith('react/') || packagePath?.startsWith('react-dom/')) {
              return 'react';
            }
          }
        },
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '.'),
    },
  },
}));

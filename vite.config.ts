import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { validateFrontendEnvironment } from './scripts/frontend-env.mjs';

// https://vitejs.dev/config/
export default defineConfig({
  base: '/',
  plugins: [
    {
      name: 'validate-frontend-environment',
      configResolved(config) {
        validateFrontendEnvironment(config.env);
      },
    },
    react(),
  ],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      'jose': fileURLToPath(new URL('./node_modules/jose', import.meta.url)),
    },
  },
  optimizeDeps: {
    exclude: ['lucide-react'],
    include: [
      'react',
      'react-dom',
      'react/jsx-runtime',
      'react-router-dom',
      'framer-motion',
      'react-icons/ri',
      'react-icons/fa',
      'react-icons/md',
      'react-icons/io',
      'react-icons/ai',
      'react-icons/bs',
      'react-icons/hi',
      'react-icons/fi',
    ],
  },
  build: {
    sourcemap: false,
    minify: 'oxc',
    chunkSizeWarningLimit: 1000,
    target: 'esnext',
    rolldownOptions: {
      onwarn(warning, warn) {
        // Suppress "use client" directive warnings from third-party libraries
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE') return;
        if (warning.message && warning.message.includes("Can't resolve original location of error")) return;
        warn(warning);
      },
      output: {
        // Remove unused debug calls while preserving argument side effects,
        // used return values, and warning/error diagnostics.
        minify: {
          compress: {
            dropDebugger: true,
            treeshake: {
              manualPureFunctions: ['console.log', 'console.debug', 'console.info'],
            },
          },
        },
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash].[ext]',
        codeSplitting: {
          groups: [{
            name(id) {
              if (id.includes('commonjsHelpers')) {
                return 'vendor-react';
              }
              if (id.includes('vite/preload-helper')) {
                return 'vendor';
              }
              if (!id.includes('node_modules')) return undefined;

              // Extract package name from node_modules path
              const parts = id.split('node_modules/')[1]?.split('/') ?? [];
              if (!parts.length) return 'vendor';

              // Get the actual package name (handle scoped packages like @supabase/supabase-js)
              const packageName = parts[0].startsWith('@') && parts.length > 1
                ? `${parts[0]}/${parts[1]}`
                : parts[0];

              // React core - keep together to avoid circular deps
              if (packageName === 'react' || packageName === 'react-dom' ||
                packageName === 'react-router-dom' || packageName === 'react-is' ||
                packageName === 'scheduler') {
                return 'vendor-react';
              }

              // Supabase - group together
              if (packageName.startsWith('@supabase/')) {
                return 'vendor-supabase';
              }

              // Charts share dependencies with other vendor modules. Keeping them
              // together avoids circular chunk initialization at application startup.
              if (packageName.startsWith('victory') || packageName === 'victory-vendor' ||
                packageName.startsWith('d3-') || packageName === 'recharts' ||
                packageName === 'apexcharts' || packageName === 'react-apexcharts') {
                return 'vendor';
              }

              // UI/Animation libraries - group together
              if (packageName === 'framer-motion' || packageName === 'gsap' ||
                packageName === 'lottie-react' || packageName.startsWith('@tsparticles/') ||
                packageName.startsWith('@lottiefiles/')) {
                return 'vendor-animation';
              }

              // PDF/Document libraries - group together
              if (packageName === 'jspdf' || packageName === 'jspdf-autotable' ||
                packageName === 'pdfjs-dist' || packageName === 'pdf-lib' ||
                packageName === 'html2canvas' || packageName === 'docx') {
                return 'vendor-pdf';
              }

              // Icons - group together
              if (packageName === 'react-icons' || packageName === '@heroicons/react' ||
                packageName === 'lucide-react') {
                return 'vendor-icons';
              }

              // Split large data libraries into separate chunks to stay under 25MB limit
              if (packageName === 'country-state-city') {
                return 'vendor-geo-data';
              }

              if (packageName === 'xlsx') {
                return 'vendor-xlsx';
              }

              if (packageName === 'papaparse' || packageName === 'csv-parse') {
                return 'vendor-csv';
              }

              // Everything else
              return 'vendor';
            },
          }],
        },
      },
    },
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: [
      'localhost',
      '127.0.0.1',
      '.preview.emergentagent.com',
      'vscode-3e173968-b5c6-4add-bbe3-b1d06d0f0aa4.preview.emergentagent.com'
    ],
    hmr: {
      port: 3000
    },
    watch: {
      // Exclude large non-source directories so Vite doesn't exhaust the
      // OS inotify file-watcher limit (ENOSPC: too many watchers).
      ignored: [
        '**/node_modules/**',
        '**/.git/**',
        '**/dist/**',
        '**/ai_department/**',   // contains a Python .venv with 100k+ files
        '**/docs/**',
        '**/.venv/**',
        '**/.wrangler/**',
        '**/cloudflare-workers/*/node_modules/**',
        '**/scripts/**',
        '**/tests/**',
        '**/*.py',
      ],
    },
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: true,
        secure: false,
        ws: true,
      },
    },
  },
});

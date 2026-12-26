import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'url'
import { dirname, resolve } from 'path'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

// Staff-only printing code reached through the @ury/core barrel. The customer
// app never calls it; marking it side-effect free lets rollup drop it
// (jsrsasign + qz-tray were ~490 kB of the vendor chunk).
const STAFF_ONLY = /\/node_modules\/(qz-tray|jsrsasign)\/|\/packages\/core\/src\/print\//

const VENDOR_CHUNKS: Record<string, string[]> = {
  react: ['react', 'react-dom', 'scheduler', 'react-router', 'react-router-dom'],
  realtime: ['socket.io-client', 'engine.io-client', 'socket.io-parser'],
  icons: ['lucide-react'],
}

// Service worker cache version: changes on every build so old caches drop.
const ORDER_SW_VERSION = process.env.ORDER_SW_VERSION || Date.now().toString(36)

export default defineConfig({
  plugins: [react()],
  define: {
    __ORDER_SW_VERSION__: JSON.stringify(ORDER_SW_VERSION),
  },
  resolve: {
    alias: {
      "@": resolve(__dirname, "./src"),
    },
    dedupe: ['react', 'react-dom'],
  },
  server: {
    fs: {
      allow: ['..'],
    },
  },
  build: {
    outDir: "../ury/public/order",
    emptyOutDir: true,
    rollupOptions: {
      treeshake: {
        moduleSideEffects: (id) => !STAFF_ONLY.test(id),
      },
      // sw.js is a separate entry with a fixed name (served via ury/www/order_sw.py).
      input: {
        index: resolve(__dirname, 'index.html'),
        sw: resolve(__dirname, 'src/sw/sw.ts'),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
        // Vendor libraries change less often than app code: separate chunks
        // keep them cached across app releases.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined
          for (const [chunk, pkgs] of Object.entries(VENDOR_CHUNKS)) {
            if (pkgs.some((p) => id.includes(`/node_modules/${p}/`))) return chunk
          }
          return 'vendor'
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
})

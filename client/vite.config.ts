import { defineConfig } from 'vite'
import { fileURLToPath, URL } from 'node:url'

// 客户端直接引用 shared 的 TypeScript 源文件（而非其 CommonJS 产物），
// 由 Vite/esbuild 以 ESM 打包，规避 CJS 命名导出互操作问题；类型经 tsconfig paths 对齐同一份源。
export default defineConfig({
  resolve: {
    alias: {
      '@bnb/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)),
    },
  },
  server: {
    port: 5173,
    host: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    target: 'es2021',
  },
})

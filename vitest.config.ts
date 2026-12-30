/// <reference types="vitest" />
import { resolve } from 'path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

// tests/build-artifacts.test.ts checks dist/ and so needs a fresh build. It runs
// only through `npm run test:build` (scripts/test-build.js sets the variable
// below after building); `npm test` never depends on build output.
const BUILD_ARTIFACTS_TEST = 'tests/build-artifacts.test.ts'
const buildArtifactsRun = process.env.VITEST_BUILD_ARTIFACTS === '1'

export default defineConfig({
  plugins: [react()],
  define: {
    __TARGET_BROWSER__: JSON.stringify('chrome'),
  },
  resolve: {
    alias: {
      '@core': resolve(__dirname, 'src/core'),
      '@app': resolve(__dirname, 'src/app'),
      '@shared': resolve(__dirname, 'src/shared'),
    },
  },
  test: {
    globals: true,
    environment: buildArtifactsRun ? 'node' : 'jsdom',
    setupFiles: buildArtifactsRun ? [] : ['./tests/setup.ts'],
    include: buildArtifactsRun
      ? [BUILD_ARTIFACTS_TEST]
      : ['tests/**/*.test.{ts,tsx}', 'src/**/*.test.{ts,tsx}'],
    exclude: [
      'tests/integration/**',
      'node_modules/**',
      'dist/**',
      ...(buildArtifactsRun ? [] : [BUILD_ARTIFACTS_TEST]),
    ],
  },
})

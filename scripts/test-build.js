// `npm run test:build`: builds both targets as for release, then runs the
// build-output checks in tests/build-artifacts.test.ts against the fresh dist/.
// The checks are kept out of `npm test` (see vitest.config.ts) so that unit
// tests never depend on build output.
import { execSync } from 'child_process'
import { resolve } from 'path'
import { fileURLToPath } from 'url'
import process from 'process'

const rootDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '..')

// A release-like build: no debug flag, so no source maps.
/** @type {NodeJS.ProcessEnv} */
const buildEnv = { ...process.env }
delete buildEnv.VITE_DEBUG
delete buildEnv.NODE_ENV

execSync('node scripts/build.js --all', { stdio: 'inherit', cwd: rootDir, env: buildEnv })
execSync('npx vitest run tests/build-artifacts.test.ts', {
  stdio: 'inherit',
  cwd: rootDir,
  env: { ...process.env, VITEST_BUILD_ARTIFACTS: '1' },
})

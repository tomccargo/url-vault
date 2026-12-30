import { execSync, spawn } from 'child_process'
import process from 'process'

const args = process.argv.slice(2)
const watch = args.includes('--watch')

// Determine which targets to build
let buildChrome = args.includes('--chrome')
let buildFirefox = args.includes('--firefox')
const buildAll = args.includes('--all') || (!buildChrome && !buildFirefox)

if (buildAll) {
  buildChrome = true
  buildFirefox = true
}

/**
 * @param {string} command
 * @param {Record<string, string>} [envOverrides]
 * @returns {import('child_process').ChildProcess | null}
 */
function runCommand(command, envOverrides = {}) {
  const env = { ...process.env, ...envOverrides }
  if (watch) {
    const parts = command.split(' ')
    const child = spawn(parts[0], parts.slice(1), { stdio: 'inherit', env, shell: true })
    return child
  } else {
    execSync(command, { stdio: 'inherit', env })
    return null
  }
}

async function run() {
  /** @type {import('child_process').ChildProcess[]} */
  const children = []

  if (buildChrome) {
    console.log('\n--- Building URL Vault for Chrome ---')
    const child = runCommand(watch ? 'npx vite build --watch' : 'npx vite build', {
      TARGET_BROWSER: 'chrome',
    })
    if (child) children.push(child)
  }

  if (buildFirefox) {
    console.log('\n--- Building URL Vault for Firefox ---')
    if (watch) {
      // In watch mode, we need to watch both the UI and background script builds
      const childUi = runCommand('npx vite build --watch', {
        TARGET_BROWSER: 'firefox',
        BUILD_BACKGROUND: 'false',
      })
      if (childUi) children.push(childUi)

      const childBg = runCommand('npx vite build --watch', {
        TARGET_BROWSER: 'firefox',
        BUILD_BACKGROUND: 'true',
      })
      if (childBg) children.push(childBg)
    } else {
      console.log('Building Firefox UI...')
      runCommand('npx vite build', { TARGET_BROWSER: 'firefox', BUILD_BACKGROUND: 'false' })

      console.log('Building Firefox background...')
      runCommand('npx vite build', { TARGET_BROWSER: 'firefox', BUILD_BACKGROUND: 'true' })
    }
  }

  if (watch) {
    console.log('\nWatching for changes...')
    // Handle graceful shutdown on interrupt
    process.on('SIGINT', () => {
      children.forEach((child) => {
        try {
          child.kill()
        } catch {
          // the child has already exited
        }
      })
      process.exit()
    })
  } else {
    console.log('\nBuild completed successfully.')
  }
}

run().catch((err) => {
  console.error('Build failed:', err)
  process.exit(1)
})

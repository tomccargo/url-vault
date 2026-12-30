// Builds both targets and zips dist/chrome and dist/firefox for store upload.
//
// One implementation for every platform: entry names always use forward
// slashes (AMO rejects backslash separators) and source maps are left out.
// The Chrome zip drops the manifest "key" field: it only pins the ID of an
// unpacked development build, and the store item carries its own key.
import { execSync } from 'child_process'
import { readFileSync, readdirSync, existsSync, rmSync, statSync, writeFileSync } from 'fs'
import { resolve, join, relative, sep } from 'path'
import { fileURLToPath } from 'url'
import { zipSync } from 'fflate'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const rootDir = resolve(__dirname, '..')
const manifest = JSON.parse(readFileSync(join(rootDir, 'manifest.json'), 'utf-8'))
const version = manifest.version

const EXCLUDED = [/\.map$/i]

/**
 * Lists every file below `dir`, as absolute paths.
 * @param {string} dir
 * @returns {string[]}
 */
function listFiles(dir) {
  /** @type {string[]} */
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFiles(full))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

/**
 * Zips the contents of `sourceDir` (not the directory itself) into `outZip`.
 * `transform(name, bytes)` may return replacement bytes for an entry.
 * @param {string} sourceDir
 * @param {string} outZip
 * @param {(name: string, bytes: Uint8Array) => Uint8Array} [transform]
 */
function zipDirectory(sourceDir, outZip, transform = (_name, bytes) => bytes) {
  if (!existsSync(sourceDir)) {
    throw new Error(`Source directory ${sourceDir} does not exist`)
  }
  if (existsSync(outZip)) rmSync(outZip)

  /** @type {import('fflate').Zippable} */
  const entries = {}
  for (const file of listFiles(sourceDir)) {
    const name = relative(sourceDir, file).split(sep).join('/')
    if (EXCLUDED.some((re) => re.test(name))) continue
    entries[name] = [transform(name, new Uint8Array(readFileSync(file))), { level: 9 }]
  }
  if (!entries['manifest.json']) {
    throw new Error(`${sourceDir} has no manifest.json at its root`)
  }

  writeFileSync(outZip, zipSync(entries))
  const sizeKb = (statSync(outZip).size / 1024).toFixed(1)
  console.log(`Created: ${outZip} (${Object.keys(entries).length} files, ${sizeKb} KB)`)
}

/**
 * @param {string} name
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
function stripManifestKey(name, bytes) {
  if (name !== 'manifest.json') return bytes
  const m = JSON.parse(new TextDecoder().decode(bytes))
  if (!('key' in m)) return bytes
  delete m.key
  return new TextEncoder().encode(JSON.stringify(m, null, 2))
}

function main() {
  console.log('Building both targets for packaging...')
  execSync('npm run build', { stdio: 'inherit', cwd: rootDir })

  console.log('\nPackaging Chrome release...')
  zipDirectory(
    join(rootDir, 'dist', 'chrome'),
    join(rootDir, `url-vault-chrome-${version}.zip`),
    stripManifestKey,
  )

  console.log('\nPackaging Firefox release...')
  zipDirectory(join(rootDir, 'dist', 'firefox'), join(rootDir, `url-vault-firefox-${version}.zip`))

  console.log('\nPackaging complete!')
}

main()

import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const apiDir = path.resolve(__dirname, '..')
const require = createRequire(import.meta.url)

function loadEsbuild() {
  try {
    return require('esbuild')
  } catch {
    const wranglerPkg = require.resolve('wrangler/package.json')
    return createRequire(wranglerPkg)('esbuild')
  }
}

const esbuild = loadEsbuild()

await esbuild.build({
  entryPoints: [path.join(apiDir, 'src', 'selfhost.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  banner: {
    js: "import { createRequire as __wyckoffCreateRequire } from 'node:module'; const require = __wyckoffCreateRequire(import.meta.url);",
  },
  outfile: path.join(apiDir, 'dist', 'selfhost.mjs'),
})

console.log('Built dist/selfhost.mjs')

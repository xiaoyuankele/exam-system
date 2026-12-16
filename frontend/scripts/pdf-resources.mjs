import { cpSync } from 'node:fs'

// PDF.js fetches CMaps and fonts by their original names at render time.
for (const name of ['cmaps', 'standard_fonts', 'wasm', 'iccs', 'LICENSE']) {
  cpSync('node_modules/pdfjs-dist/' + name, 'dist/pdfjs/' + name, { recursive: true })
}

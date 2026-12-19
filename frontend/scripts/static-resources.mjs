import { cpSync } from 'node:fs'

// PDF.js fetches CMaps and fonts by their original names at render time.
for (const name of ['cmaps', 'standard_fonts', 'wasm', 'iccs', 'LICENSE']) {
  cpSync('node_modules/pdfjs-dist/' + name, 'dist/pdfjs/' + name, { recursive: true })
}

// Vite bundles the selected font files. Keep their unmodified OFL notices with them.
for (const pkg of ['@fontsource-variable/noto-serif-sc', '@fontsource/ma-shan-zheng']) {
  cpSync('node_modules/' + pkg + '/LICENSE', 'dist/assets/' + pkg.split('/')[1] + '-OFL.txt')
}

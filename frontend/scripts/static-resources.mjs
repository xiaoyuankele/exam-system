import { cpSync } from 'node:fs'

// PDF.js fetches CMaps and fonts by their original names at render time.
for (const name of ['cmaps', 'standard_fonts', 'wasm', 'iccs', 'LICENSE']) {
  cpSync('node_modules/pdfjs-dist/' + name, 'dist/pdfjs/' + name, { recursive: true })
}

// Vite bundles the selected font files. Keep their unmodified OFL notices with them.
for (const pkg of ['@fontsource-variable/noto-serif-sc', '@fontsource/ma-shan-zheng']) {
  cpSync('node_modules/' + pkg + '/LICENSE', 'dist/assets/' + pkg.split('/')[1] + '-OFL.txt')
}

// The offline editor includes local rendering, fonts, graph layout and ZIP code.
for (const pkg of ['markdown-it','katex','fflate','@dagrejs/dagre','@dagrejs/graphlib',
  'mdurl','entities','linkify-it','punycode.js','uc.micro']) {
  const file = pkg === 'punycode.js' ? 'LICENSE-MIT.txt' : pkg === 'uc.micro' ? 'LICENSE.txt' : 'LICENSE'
  cpSync('node_modules/' + pkg + '/' + file, 'dist/assets/' + pkg.split('/').at(-1) + '-LICENSE.txt')
}

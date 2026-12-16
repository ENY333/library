const fs = require('fs');
const path = require('path');
const JavaScriptObfuscator = require('javascript-obfuscator');
const CleanCSS = require('clean-css');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const BUILD_ID = Date.now().toString(36);

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// Bọc IIFE để toàn bộ tên hàm/biến bị đổi thành mã hex, không để lộ tên gốc
const rawJs = `(() => {\n${fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8')}\n})();`;

const obfuscatedJs = JavaScriptObfuscator.obfuscate(rawJs, {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.75,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 0.4,
  debugProtection: true,
  debugProtectionInterval: 2000,
  disableConsoleOutput: true,
  domainLock: ['libraryen.vercel.app'],
  domainLockRedirectUrl: 'about:blank',
  identifierNamesGenerator: 'hexadecimal',
  numbersToExpressions: true,
  renameGlobals: false,
  selfDefending: true,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 4,
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayCallsTransformThreshold: 1,
  stringArrayEncoding: ['rc4'],
  stringArrayIndexShift: true,
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayWrappersCount: 3,
  stringArrayWrappersChainedCalls: true,
  stringArrayWrappersParametersMaxCount: 4,
  stringArrayWrappersType: 'function',
  stringArrayThreshold: 1,
  transformObjectKeys: true,
  unicodeEscapeSequence: true,
  sourceMap: false
}).getObfuscatedCode();

fs.writeFileSync(path.join(DIST, 'app.js'), obfuscatedJs, 'utf8');

const rawCss = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const minCss = new CleanCSS({ level: 2 }).minify(rawCss);
if (minCss.errors && minCss.errors.length) {
  throw new Error('Lỗi nén CSS: ' + minCss.errors.join('; '));
}
fs.writeFileSync(path.join(DIST, 'style.css'), minCss.styles, 'utf8');

let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
html = html
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/(href=["'](?:\.\/)?style\.css)(?:\?[^"']*)?(["'])/gi, `$1?v=${BUILD_ID}$2`)
  .replace(/(src=["'](?:\.\/)?app\.js)(?:\?[^"']*)?(["'])/gi, `$1?v=${BUILD_ID}$2`)
  .split('\n')
  .map((line) => line.trim())
  .filter(Boolean)
  .join('\n');

fs.writeFileSync(path.join(DIST, 'index.html'), html, 'utf8');

for (const dir of ['covers', 'pdfs']) {
  const srcDir = path.join(ROOT, dir);
  if (fs.existsSync(srcDir)) {
    fs.cpSync(srcDir, path.join(DIST, dir), { recursive: true });
  }
}

for (const file of ['favicon.ico', 'favicon.png', 'favicon.svg', 'robots.txt']) {
  const srcFile = path.join(ROOT, file);
  if (fs.existsSync(srcFile)) {
    fs.copyFileSync(srcFile, path.join(DIST, file));
  }
}

console.log(`Hardcore build xong (v=${BUILD_ID}) -> dist/`);

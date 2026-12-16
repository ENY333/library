const fs = require('fs');
const path = require('path');
const JavaScriptObfuscator = require('javascript-obfuscator');
const CleanCSS = require('clean-css');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const BUILD_ID = Date.now().toString(36);

// Xóa bản build cũ và tạo thư mục dist mới
fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

// 1. Làm rối app.js (tắt sourceMap, giữ ổn định cho PDF.js và di động)
const rawJs = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
const obfuscatedJs = JavaScriptObfuscator.obfuscate(rawJs, {
  compact: true,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 0.4,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: true,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  selfDefending: false,
  simplify: true,
  splitStrings: true,
  splitStringsChunkLength: 8,
  stringArray: true,
  stringArrayCallsTransform: true,
  stringArrayEncoding: ['base64'],
  stringArrayRotate: true,
  stringArrayShuffle: true,
  stringArrayThreshold: 0.75,
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
  sourceMap: false
}).getObfuscatedCode();

fs.writeFileSync(path.join(DIST, 'app.js'), obfuscatedJs, 'utf8');

// 2. Nén gọn style.css
const rawCss = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
const minCss = new CleanCSS({ level: 2 }).minify(rawCss);
if (minCss.errors && minCss.errors.length) {
  throw new Error('Lỗi nén CSS: ' + minCss.errors.join('; '));
}
fs.writeFileSync(path.join(DIST, 'style.css'), minCss.styles, 'utf8');

// 3. Nén nhẹ index.html và tự gắn ?v=... để trình duyệt không dính cache cũ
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

// 4. Sao chép các thư mục và file tĩnh cần thiết (không copy README, build.js, package.json)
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

console.log(`Build thành công (v=${BUILD_ID}) -> dist/`);

const fs = require('fs');
const path = require('path');
const JsConfuser = require('js-confuser');
const CleanCSS = require('clean-css');

const ROOT = __dirname;
const DIST = path.join(ROOT, 'dist');
const BUILD_ID = Date.now().toString(36);

async function build() {
  fs.rmSync(DIST, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });

  // Bọc IIFE để giấu sạch tên hàm/biến nội bộ mà không làm hỏng pdfjsLib
  const rawJs = `(() => {\n${fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8')}\n})();`;

  const result = await JsConfuser.obfuscate(rawJs, {
    target: 'browser',
    preset: 'high',
    compact: true,
    renameVariables: true,
    renameGlobals: false,
    identifierGenerator: 'randomized',
    globalConcealing: true,
    stringConcealing: true,
    stringCompression: true,
    stringSplitting: 0.5,
    controlFlowFlattening: 0.75,
    dispatcher: 0.75,
    opaquePredicates: 0.75,
    deadCode: 0.35,
    movedDeclarations: true,
    objectExtraction: true,
    lock: {
      selfDefending: true,
      antiDebug: true,
      integrity: true,
      domainLock: [/libraryen\.vercel\.app/i]
    }
  });

  const obfuscatedJs = typeof result === 'string' ? result : result.code;
  fs.writeFileSync(path.join(DIST, 'app.js'), obfuscatedJs, 'utf8');

  // Nén gọn style.css
  const rawCss = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  const minCss = new CleanCSS({ level: 2 }).minify(rawCss);
  if (minCss.errors && minCss.errors.length) {
    throw new Error('Lỗi nén CSS: ' + minCss.errors.join('; '));
  }
  fs.writeFileSync(path.join(DIST, 'style.css'), minCss.styles, 'utf8');

  // Nén nhẹ index.html và gắn ?v=... chống cache cũ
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

  // Copy tài nguyên tĩnh cần thiết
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

  console.log(`js-confuser build xong (v=${BUILD_ID}) -> dist/`);
}

build().catch((err) => {
  console.error('Build thất bại:', err);
  process.exit(1);
});

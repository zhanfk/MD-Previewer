// 预览模式图表（Mermaid）悬浮工具条验证：
// 复制源码、栅格化后经 IPC 复制图片、全屏查看、滚轮缩放、拖拽平移、
// 一键还原居中、主题重绘后工具条保留、导出不夹带工具条。
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

import { configJson, desktopCss, desktopScript, pageHtml, root } from './desktop-page.mjs';

const enhanceJs = await readFile(new URL('../frontend/preview-enhance.js', import.meta.url), 'utf8');

if (!/\.mdp-mermaid-actions\s*\{\s*display:\s*none\s*!important;/.test(desktopCss)) {
  throw new Error('Print styles must hide the diagram action toolbar');
}

function assemblePage() {
  const html = pageHtml
    .replace('{{base_tag}}', () => '')
    .replace('{{css_light}}', () => '')
    .replace('{{css_dark}}', () => '')
    .replace('{{sidebar_width}}', () => '240')
    .replace('{{css}}', () => desktopCss)
    .replace('{{body_class}}', () => 'has-tabs')
    .replace('{{config_json}}', () => configJson())
    .replace('{{preview_html}}', () => '<p>Initial</p>')
    .replace('{{raw_md_escaped}}', () => 'Initial')
    .replace('{{needs_math}}', () => 'false')
    .replace('{{needs_mermaid}}', () => 'true')
    .replace('{{preview_enhance_js}}', () => enhanceJs)
    .replace('{{js}}', () => desktopScript)
    .replace(/\{\{[a-zA-Z0-9_]+\}\}/g, 'label');
  const stub = '<script>window.__messages = []; window.ipc = { postMessage(m) { window.__messages.push(m); } };</script>';
  return html.replace('<body class="has-tabs">', `<body class="has-tabs">${stub}`);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
page.on('pageerror', (error) => console.error('PAGE ERROR:', error.message));
await page.setContent(assemblePage());
await page.addScriptTag({ path: join(root, 'assets', 'mermaid', 'mermaid.min.js') });
if (!(await page.evaluate(() => !!(window.mermaid && window.mermaid.render)))) {
  throw new Error('Bundled Mermaid asset did not expose window.mermaid');
}

const source = 'flowchart LR\n  A[Open document] --> B{Markdown?}\n  B -->|yes| C[Render preview]\n  B -->|no| D[Plain text]';
await page.evaluate((mermaidSource) => {
  const html = '<h1>Diagram</h1><pre><code class="language-mermaid">' + mermaidSource + '</code></pre>';
  window.__setContent(html, '```mermaid\n' + mermaidSource + '\n```', '', false, true);
}, source);
await page.waitForSelector('.mdp-mermaid svg', { timeout: 8000 });

// 1. 工具条出现在图表右上角，三个按钮顺序与无障碍名称正确
const toolbar = await page.evaluate(() => {
  const box = document.querySelector('.mdp-mermaid');
  const bar = box && box.querySelector('.mdp-mermaid-actions');
  if (!box || !bar) return null;
  const boxRect = box.getBoundingClientRect();
  const barRect = bar.getBoundingClientRect();
  return {
    actions: Array.from(bar.querySelectorAll('button')).map((b) => b.getAttribute('data-mermaid-action')),
    labels: Array.from(bar.querySelectorAll('button')).map((b) => b.getAttribute('aria-label')),
    inside: barRect.left >= boxRect.left && barRect.right <= boxRect.right + 1 && barRect.top >= boxRect.top && barRect.bottom <= boxRect.bottom + 1,
    topGap: Math.round(barRect.top - boxRect.top),
    rightGap: Math.round(boxRect.right - barRect.right),
    toolbarCount: box.querySelectorAll('.mdp-mermaid-actions').length,
  };
});
if (!toolbar || JSON.stringify(toolbar.actions) !== JSON.stringify(['code', 'copy-image', 'fullscreen'])) {
  throw new Error(`Diagram action buttons mismatch: ${JSON.stringify(toolbar)}`);
}
if (toolbar.toolbarCount !== 1 || !toolbar.inside || toolbar.topGap < 0 || toolbar.topGap > 16 || toolbar.rightGap < 0 || toolbar.rightGap > 16) {
  throw new Error(`Diagram toolbar is not anchored to the top-right corner: ${JSON.stringify(toolbar)}`);
}
if (toolbar.labels.join('|') !== 'Copy code|Copy image|View fullscreen') {
  throw new Error(`Diagram action labels mismatch: ${JSON.stringify(toolbar.labels)}`);
}

// 2. 代码图标复制原始 Mermaid 源码并给出反馈
await page.evaluate(() => {
  window.__copiedText = '';
  window.__mdp.copyText = function (text, callback) {
    window.__copiedText = text;
    if (callback) callback();
  };
});
await page.locator('.mdp-mermaid-action[data-mermaid-action="code"]').click();
const codeResult = await page.evaluate(() => ({
  copied: window.__copiedText,
  toast: document.getElementById('mdp-toast').textContent,
  toastVisible: document.getElementById('mdp-toast').style.display === 'block',
  flashed: document.querySelector('.mdp-mermaid-action[data-mermaid-action="code"]').classList.contains('copied'),
}));
if (codeResult.copied !== source) {
  throw new Error(`Copy code did not use the original Mermaid source: ${JSON.stringify(codeResult)}`);
}
if (!codeResult.toastVisible || codeResult.toast !== 'Code copied' || !codeResult.flashed) {
  throw new Error(`Copy code feedback missing: ${JSON.stringify(codeResult)}`);
}

// 3. 复制图标把 SVG 栅格化为 PNG，经 IPC 交给 Rust 写入系统剪贴板
await page.locator('.mdp-mermaid-action[data-mermaid-action="copy-image"]').click();
await page.waitForFunction(() => window.__messages.some((m) => typeof m === 'string' && m.startsWith('copy-image\n')), null, { timeout: 8000 });
const copyMessage = await page.evaluate(() => window.__messages.find((m) => typeof m === 'string' && m.startsWith('copy-image\n')));
const pngBase64 = copyMessage.slice('copy-image\n'.length);
if (!pngBase64 || pngBase64.includes(',')) {
  throw new Error('copy-image IPC must carry raw base64 PNG after the prefix');
}
const pngBytes = Buffer.from(pngBase64, 'base64');
const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
if (pngBytes.length < 1000 || !pngBytes.subarray(0, 8).equals(pngMagic)) {
  throw new Error(`copy-image payload is not a rendered PNG: ${pngBytes.length} bytes`);
}
const pngMeta = await page.evaluate(async (dataUrl) => {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let nonBackground = 0;
  for (let i = 4; i < data.length; i += 4 * 97) {
    if (data[i - 4] !== data[0] || data[i - 3] !== data[1] || data[i - 2] !== data[2]) nonBackground++;
  }
  return { width: img.naturalWidth, height: img.naturalHeight, opaque: data[3], nonBackground };
}, `data:image/png;base64,${pngBase64}`);
if (pngMeta.width < 100 || pngMeta.height < 40 || pngMeta.opaque !== 255 || pngMeta.nonBackground === 0) {
  throw new Error(`Copied PNG is empty or transparent: ${JSON.stringify(pngMeta)}`);
}

// 4. 全屏图标打开灯箱并显示矢量图；滚轮缩放、拖拽平移
await page.locator('.mdp-mermaid-action[data-mermaid-action="fullscreen"]').click();
await page.waitForFunction(() => {
  const img = document.getElementById('lb-img');
  return document.getElementById('lightbox').style.display === 'flex' && img.complete && img.naturalWidth > 0;
}, null, { timeout: 5000 });
const fullInit = await page.evaluate(() => {
  const lightbox = document.getElementById('lightbox');
  const stage = lightbox.querySelector('.lightbox-stage');
  const img = document.getElementById('lb-img');
  const rect = img.getBoundingClientRect();
  const frame = lightbox.getBoundingClientRect();
  const stageRect = stage.getBoundingClientRect();
  return {
    open: lightbox.style.display === 'flex' && document.body.classList.contains('lightbox-open'),
    fullClass: lightbox.classList.contains('lightbox-full'),
    stageFillsWindow: Math.abs(stageRect.left - frame.left) < 1 && Math.abs(stageRect.top - frame.top) < 1 &&
      Math.abs(stageRect.width - frame.width) < 1 && Math.abs(stageRect.height - frame.height) < 1,
    imageFillsAxis: rect.width >= frame.width - 2 || rect.height >= frame.height - 2,
    nativeFullscreenRequested: window.__messages.includes('lightbox-fullscreen:1'),
    scrollLocked: document.documentElement.classList.contains('lightbox-open') && getComputedStyle(document.documentElement).overflow === 'hidden',
    src: img.getAttribute('src').slice(0, 32),
    scaleLabel: document.getElementById('lb-zoom-reset').textContent,
    insideViewport: rect.left >= frame.left && rect.top >= frame.top && rect.right <= frame.right && rect.bottom <= frame.bottom,
    centerX: rect.left + rect.width / 2,
    centerY: rect.top + rect.height / 2,
    viewportW: frame.width,
    viewportH: frame.height,
    imageW: rect.width,
    imageH: rect.height,
  };
});
if (!fullInit.open || !fullInit.src.startsWith('data:image/svg+xml') || fullInit.scaleLabel !== '100%') {
  throw new Error(`Fullscreen viewer did not open with the vector diagram: ${JSON.stringify(fullInit)}`);
}
if (!fullInit.fullClass || !fullInit.stageFillsWindow || !fullInit.imageFillsAxis || !fullInit.nativeFullscreenRequested || !fullInit.scrollLocked) {
  throw new Error(`Fullscreen viewer did not use the whole window: ${JSON.stringify(fullInit)}`);
}
if (!fullInit.insideViewport || Math.abs(fullInit.centerX - fullInit.viewportW / 2) > 2 || Math.abs(fullInit.centerY - fullInit.viewportH / 2) > 2) {
  throw new Error(`Fullscreen diagram is not centered / fully visible: ${JSON.stringify(fullInit)}`);
}

await page.locator('#lightbox').dispatchEvent('wheel', { deltaY: -120 });
const afterWheel = await page.locator('#lb-img').evaluate((img) => img.style.transform);
const wheelLabel = await page.locator('#lb-zoom-reset').textContent();
if (afterWheel === 'translate(0px, 0px) scale(1)' || wheelLabel === '100%') {
  throw new Error(`Mouse wheel did not zoom the fullscreen diagram: ${afterWheel} ${wheelLabel}`);
}

const box = await page.locator('#lb-img').boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.down();
await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 45, { steps: 4 });
await page.mouse.up();
const afterDrag = await page.locator('#lb-img').evaluate((img) => img.style.transform);
if (afterDrag.includes('translate(0px, 0px)')) {
  throw new Error(`Dragging did not pan the fullscreen diagram: ${afterDrag}`);
}

// 5. 一键还原：回到 100%、平移归零、居中且完整可见
await page.locator('#lb-zoom-reset').click();
await page.waitForTimeout(300);
const afterReset = await page.evaluate(() => {
  const img = document.getElementById('lb-img');
  const rect = img.getBoundingClientRect();
  const frame = document.getElementById('lightbox').getBoundingClientRect();
  return {
    transform: img.style.transform,
    label: document.getElementById('lb-zoom-reset').textContent,
    inside: rect.left >= frame.left - 1 && rect.top >= frame.top - 1 && rect.right <= frame.right + 1 && rect.bottom <= frame.bottom + 1,
    offsetX: Math.abs(rect.left + rect.width / 2 - (frame.left + frame.width / 2)),
    offsetY: Math.abs(rect.top + rect.height / 2 - (frame.top + frame.height / 2)),
  };
});
if (afterReset.transform !== 'translate(0px, 0px) scale(1)' || afterReset.label !== '100%' || !afterReset.inside || afterReset.offsetX > 2 || afterReset.offsetY > 2) {
  throw new Error(`Reset did not restore a centered full view: ${JSON.stringify(afterReset)}`);
}
await page.keyboard.press('Escape');
const afterClose = await page.evaluate(() => ({
  hidden: document.getElementById('lightbox').style.display === 'none',
  fullClassRemoved: !document.getElementById('lightbox').classList.contains('lightbox-full'),
  nativeRestoreRequested: window.__messages.includes('lightbox-fullscreen:0'),
  scrollReleased: !document.documentElement.classList.contains('lightbox-open') && getComputedStyle(document.documentElement).overflowY === 'scroll',
}));
if (!afterClose.hidden || !afterClose.fullClassRemoved || !afterClose.nativeRestoreRequested || !afterClose.scrollReleased) {
  throw new Error(`Escape did not close the fullscreen diagram viewer and release native fullscreen: ${JSON.stringify(afterClose)}`);
}

// 6. 切换深色主题重绘后，旧的工具条不累积、新工具条仍可操作
await page.emulateMedia({ colorScheme: 'dark' });
await page.waitForSelector('.mdp-mermaid[data-mermaid-theme="dark"] svg', { timeout: 8000 });
await page.waitForFunction(() => document.querySelectorAll('.mdp-mermaid .mdp-mermaid-actions').length === 1, null, { timeout: 3000 });
const afterTheme = await page.evaluate(() => ({
  toolbars: document.querySelectorAll('.mdp-mermaid .mdp-mermaid-actions').length,
  buttons: document.querySelectorAll('.mdp-mermaid .mdp-mermaid-action').length,
}));
if (afterTheme.toolbars !== 1 || afterTheme.buttons !== 3) {
  throw new Error(`Toolbar was lost or duplicated after Mermaid theme rerender: ${JSON.stringify(afterTheme)}`);
}

// 7. 导出的离线 HTML 不夹带悬浮工具条
const exported = await page.evaluate(() => window.__buildStandaloneHtml());
if (exported.includes('mdp-mermaid-actions') || !exported.includes('mdp-mermaid')) {
  throw new Error('Standalone HTML export must keep the diagram but strip its action toolbar');
}

await browser.close();
console.log('OK diagram actions: code copy, PNG clipboard IPC, full-window fullscreen zoom/pan/reset, theme rerender, export cleanup');

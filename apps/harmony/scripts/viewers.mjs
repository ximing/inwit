import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';

const pdf = resolve(import.meta.dirname, '../node_modules/pdfjs-dist');
const content = path => readFileSync(join(pdf, path), 'utf8');
const policy = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; ' +
  'script-src \'unsafe-inline\' blob:; worker-src blob:; style-src \'unsafe-inline\'; ' +
  'font-src data: blob:; img-src data: blob: https:; media-src blob: https:; ' +
  'connect-src https: blob: data:; base-uri \'none\'; form-action \'none\'; frame-src \'none\'">';
const restrict = (html, extraHead = '') => html.replace('<head>', '<head>\n' + policy + extraHead);

function pdfViewer(html) {
  const version = JSON.parse(content('package.json')).version;
  if (!html.includes("const PDFJS_VERSION = '" + version + "';")) throw new Error('Check mobile PDF.js version');
  const data = {};
  for (const dir of ['cmaps', 'standard_fonts']) {
    for (const name of readdirSync(join(pdf, dir)).sort()) {
      if (name.startsWith('LICENSE')) continue;
      data[name] = readFileSync(join(pdf, dir, name)).toString('base64');
    }
  }
  // Preserve the existing viewer, gestures, text layer and annotation bridge.
  // Embed the pinned ESM bundle and load its worker from a local blob. No CDN
  // bootstrap, remote script evaluation, file access or account credentials.
  const library = content('build/pdf.min.mjs').replaceAll('import.meta.url', 'document.baseURI')
    .replace(/export\{[^}]*\};?\s*$/, '');
  const worker = content('build/pdf.worker.min.mjs');
  if (/<\/script/i.test(library + worker)) throw new Error('Check PDF.js script escaping');
  const definitions = `const resources = ${JSON.stringify(data)};
    function bytes(name) {
      if (!Object.prototype.hasOwnProperty.call(resources, name)) throw new Error('Missing PDF resource');
      return Uint8Array.from(atob(resources[name]), c => c.charCodeAt(0));
    }
    class LocalMap {
      async fetch({name}) { return { cMapData: bytes(name + '.bcmap'), isCompressed: true }; }
    }
    class LocalFont {
      async fetch({filename}) { return bytes(filename); }
    }
    `;
  const load = `async function loadPdfJs() {
      (() => {
        ${library}
      })();
      const lib = globalThis.pdfjsLib;
      const src = URL.createObjectURL(new Blob([${JSON.stringify(worker)}], { type: 'text/javascript' }));
      lib.GlobalWorkerOptions.workerSrc = src;
      return lib;
    }
    `;
  const output = html.replace(/\/\/ pdf\.js .*?const MAX_RENDER/s, () => definitions + 'const MAX_RENDER')
    .replace(/async function evalClassic.*?function destroyDocument/s, () => load + 'function destroyDocument')
    .replace(/cMapUrl: CMAP_URL,[^;]+?standardFontDataUrl: FONT_URL,/,
      'CMapReaderFactory: LocalMap, StandardFontDataFactory: LocalFont, useWorkerFetch: false, isEvalSupported: false,');
  if (/(cdnjs\.cloudflare|cdn\.jsdelivr|evalClassic|CMAP_URL|FONT_URL)/.test(output) ||
    !output.includes('LocalMap, StandardFontDataFactory')) throw new Error('Check PDF viewer bootstrap');
  return restrict(output);
}

export function buildViewers(mobile, out) {
  const asset = file => readFileSync(resolve(mobile, 'assets', file), 'utf8');
  // Paint the page once in ArkUI. ArkWeb can round the same RGB color differently.
  const paper = '<style>body.is-native { background-color: transparent }</style>';
  writeFileSync(join(out, 'doc-engine.html'), restrict(asset('doc-engine.html'), paper));
  writeFileSync(join(out, 'pdf-viewer.html'), pdfViewer(asset('pdf-viewer.html')));
  const licenses = ['LICENSE', 'cmaps/LICENSE', 'standard_fonts/LICENSE_FOXIT', 'standard_fonts/LICENSE_LIBERATION'];
  writeFileSync(join(out, 'pdfjs-notices.txt'), licenses.map(name => name + '\n' + content(name)).join('\n\n'));
}

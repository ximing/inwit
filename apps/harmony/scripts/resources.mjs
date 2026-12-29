// Reuse the monorepo's brand and mobile palette. No network requests at startup.
import { buildViewers } from './viewers.mjs';
import { Resvg } from '@resvg/resvg-js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as lucide from 'lucide-react';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const res = resolve(root, 'entry/src/main/resources');
const mobile = resolve(root, '../mobile');
const mark = readFileSync(resolve(root, '../../packages/brand/src/logo.svg'), 'utf8')
  .replaceAll('currentColor', '#B3402A');
const paper = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#fffaf2"/></svg>';
function raster(file, svg) {
  writeFileSync(file, new Resvg(svg, { fitTo: { mode: 'width', value: 512 } }).render().asPng());
}
for (const path of [res + '/base/media', root + '/AppScope/resources/base/media']) {
  mkdirSync(path, { recursive: true });
  raster(path + '/background.png', paper);
  copyFileSync(mobile + '/assets/adaptive-icon.png', path + '/foreground.png');
}
raster(res + '/base/media/startIcon.png', mark);
const palette = readFileSync(mobile + '/src/theme/tokens.ts', 'utf8');
for (const mode of ['light', 'dark']) {
  const body = palette.split('const ' + mode + 'Colors = {')[1].split('}')[0];
  const color = Array.from(body.matchAll(/(\w+): '(#\w+)'/g), ([, name, value]) => ({
    name: name === 'bg' ? 'paper' : name.replace(/[A-Z]/g, c => '_' + c.toLowerCase()), value,
  }));
  // Secondary text and filled controls need stronger contrast at phone sizes.
  const light = mode === 'light';
  color.push({ name: 'hint_text', value: light ? '#71685c' : '#b6aa98' },
    { name: 'amber_text', value: light ? '#86601e' : '#d4a44a' },
    { name: 'success_text', value: light ? '#326e49' : '#6faf84' },
    { name: 'on_fill', value: light ? '#ffffff' : '#231510' });
  const dir = mode === 'light' ? 'base' : 'dark';
  mkdirSync(res + '/' + dir + '/element', { recursive: true });
  writeFileSync(res + '/' + dir + '/element/color.json', JSON.stringify({ color }, null, 2) + '\n');
}
// Resolve only the icons named by ArkUI. Their stroke paths remain the same
// as the React clients, including the app's stroke width and rounded ends.
const ets = resolve(root, 'entry/src/main/ets');
const icons = new Set();
for (const name of readdirSync(ets, { recursive: true }).filter(file => file.endsWith('.ets'))) {
  const source = readFileSync(resolve(ets, name), 'utf8');
  for (const match of source.matchAll(/app\.media\.ic_([a-z0-9_]+)/g)) icons.add(match[1]);
}
// Match clean builds when the last reference to a generated icon is removed.
for (const file of readdirSync(res + '/base/media')) {
  const id = /^ic_([a-z0-9_]+)\.svg$/.exec(file)?.[1];
  if (!id || icons.has(id)) continue;
  const path = resolve(res, 'base/media', file);
  if (readFileSync(path, 'utf8').includes('class="lucide lucide-')) rmSync(path, { force: true });
}
for (const name of [...icons].sort()) {
  const icon = name.replace(/(^|_)([a-z])/g, (_, prefix, letter) => letter.toUpperCase());
  if (!lucide[icon]) throw new Error('Missing Lucide icon ' + icon);
  const svg = renderToStaticMarkup(createElement(lucide[icon], { color: '#000000', strokeWidth: 1.8 }));
  writeFileSync(res + '/base/media/ic_' + name + '.svg', svg);
}
mkdirSync(res + '/rawfile', { recursive: true });
buildViewers(mobile, res + '/rawfile');

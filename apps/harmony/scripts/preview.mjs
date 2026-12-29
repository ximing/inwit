// Render compiled ArkUI against synthetic records, never an account or a
// production service. The preview transport only exists in a temporary copy.
import { article } from '../tests/article.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { closeSync, cpSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '..');
const sdk = join(process.env.DEVECO_CLI_CLT_PATH ?? process.env.HARMONY_CLI_26 ??
  join(process.env.HOME, 'harmony-cli-26/command-line-tools'), 'sdk/default');
const bin = join(sdk, 'openharmony/previewer/common/bin/Previewer');
const [page = 'today', ...sizes] = process.argv.slice(2);
if (!/^[a-zA-Z]+$/.test(page)) throw new Error('Specify a screen name');
const out = mkdtempSync(join(tmpdir(), 'inwit-preview-'));
const project = join(out, 'harmony');
console.log('Preview:', out);
execFileSync(process.execPath, ['scripts/prepare.mjs'], { cwd: root });
for (const part of ['entry/src', 'entry/oh-package.json5', 'entry/build-profile.json5', 'entry/hvigorfile.ts',
  'entry/obfuscation-rules.txt', 'hvigor', 'hvigorfile.ts', 'AppScope', 'build-profile.json5',
  'oh-package.json5', 'scripts/build.sh']) {
  cpSync(join(root, part), join(project, part), { recursive: true });
}
const ets = join(project, 'entry/src/main/ets');
const readers = ['reader', 'readerMenu', 'readerIndex', 'readerCards', 'readerNotes'];
const isReader = readers.includes(page);
let data = readFileSync(join(root, 'tests/preview.ets'), 'utf8').replace('PREVIEW_SCREEN', page);
if (isReader) {
  data = data.replace(/"contentJson":\{.*?\},"cards":/, () => '"contentJson":' + JSON.stringify(article) + ',"cards":')
    .replace('"questions":[],"acceptance":"accepted"', '"questions":[],"anchorText":"熟悉感","acceptance":"proposed"');
}
writeFileSync(join(ets, 'core/Platform.ets'), data);
writeFileSync(join(ets, 'core/DraftFiles.ets'),
  readFileSync(join(root, 'tests/preview-drafts.ets'), 'utf8').replace('PREVIEW_SCREEN', page));
const tabs = ['today', 'docs', 'review', 'topics', 'jobs', 'me'];
const index = join(ets, 'pages/Index.ets');
const initial = page === 'login' ? '' : tabs.includes(page)
  ? 'this.app.switchTab(' + tabs.indexOf(page) + ')'
  : page === 'create' || page === 'filters' ? 'this.app.switchTab(1)'
  : isReader ? "this.app.open('reader', 'doc-1')"
  : page === 'answer' ? "this.app.open('session')"
  : page === 'chat' ? "this.app.open('chat', '', 'history:chat-1')" : "this.app.open('" + page + "', 'doc-1')";
writeFileSync(index, readFileSync(index, 'utf8').replace('this.app.enter(await restoreAccount())',
  "this.app.draftDir = 'preview'\n      this.app.enter(await restoreAccount())\n      " + initial));
if (page === 'create' || page === 'filters') {
  const documents = join(ets, 'pages/Documents.ets');
  const state = page === 'create' ? 'creating' : 'filters';
  writeFileSync(documents, readFileSync(documents, 'utf8')
    .replace('@State ' + state + ': boolean = false', '@State ' + state + ': boolean = true'));
}
if (page === 'answer') {
  const session = join(ets, 'pages/Session.ets');
  const source = readFileSync(session, 'utf8');
  const initialState = 'this.state = applyToday(today)';
  if (!source.includes(initialState)) throw new Error('Check review preview entry point');
  writeFileSync(session, source.replace(initialState, 'this.state = applyFlip(applyToday(today))'));
}
const ability = join(ets, 'entryability/EntryAbility.ets');
const theme = process.env.DARK ? 'dark' : 'light';
writeFileSync(ability, readFileSync(ability, 'utf8').replace(
  "store.getSync('theme', 'system') as string", "'" + theme + "'"));
const frames = sizes.length ? sizes : ['360x780', '820x780'];
if (frames.some(size => !/^\d{3,4}x\d{3,4}$/.test(size))) throw new Error('Expected WIDTHxHEIGHT in vp');
if (isReader) {
  // The native previewer greys out the entire window for Web. Render the
  // unmodified HTML/bridge in Chrome, then let ArkUI lay out the actual bars.
  const reader = join(ets, 'pages/Reader.ets');
  const source = readFileSync(reader, 'utf8');
  const bar = Number(/readonly reader = (\d+)/.exec(readFileSync(join(ets, 'core/Layout.ts'), 'utf8'))?.[1]);
  if (!bar || !source.includes('if (this.renderWeb) {')) throw new Error('Check the native reading layout');
  const shots = frames.map(size => {
    const [width, height] = size.split('x').map(Number);
    const file = 'article-' + size + '.png';
    return { file, path: join(ets, '../resources/rawfile', file), width, height: height - bar, theme,
      outline: page === 'readerIndex' };
  });
  execFileSync(process.execPath, ['scripts/check-viewers.mjs'], { cwd: root, stdio: 'inherit',
    env: { ...process.env, INWIT_READER_PREVIEWS: JSON.stringify(shots) } });
  const elements = shots.map(shot =>
    'if (this.previewWidth === ' + shot.width + ' && this.previewHeight === ' + shot.height + ') {\n' +
    "  Image($rawfile('" + shot.file + "')).objectFit(ImageFit.Contain).width('100%').height('100%')\n}").join(' else ');
  const content = 'Column() {\n' + elements + "\n}.width('100%').height('100%').onAreaChange((_, area) => {\n" +
    'this.previewWidth = Math.round(Number(area.width)); this.previewHeight = Math.round(Number(area.height))\n})';
  const start = source.indexOf('if (this.renderWeb) {');
  const end = source.indexOf('if (this.webError || !this.ready)', start);
  if (end < 0) throw new Error('Check reader status layer');
  writeFileSync(reader, (source.slice(0, start) + content + '\n        ' + source.slice(end))
    .replace('@State ready: boolean = false',
      '@State previewWidth: number = 0\n  @State previewHeight: number = 0\n  @State ready: boolean = false')
    .replace('if (doc.status ===', 'this.ready = true\n      if (doc.status ===')
    .replace('@State tab: number = 0', '@State tab: number = ' + (page === 'readerCards' ? 1 : page === 'readerNotes' ? 2 : 0))
    .replace('@State actionMenu: boolean = false', '@State actionMenu: boolean = ' + (page === 'readerMenu')));
}
const buildLog = openSync(join(out, 'build.log'), 'w');
try {
  execFileSync('bash', ['scripts/build.sh'], { cwd: project, stdio: ['ignore', buildLog, buildLog] });
} finally { closeSync(buildLog); }

async function capture(size) {
  if (!/^\d{3,4}x\d{3,4}$/.test(size)) throw new Error('Expected WIDTHxHEIGHT in vp');
  const [width, height] = size.split('x').map(Number);
  const w = String(width * 2), h = String(height * 2);
  const base = join(project, 'entry/build/default/intermediates');
  const id = 'inwit_' + process.pid + '_' + size;
  const port = 41500 + process.pid % 6500;
  const pipe = createServer(client => { client.on('error', () => {}); client.resume(); });
  await new Promise((ok, fail) => {
    pipe.on('error', fail);
    pipe.listen('/tmp/' + id + '_commandPipe', ok);
  });
  const log = openSync(join(out, size + '.log'), 'w');
  const args = ['-refresh', 'full', '-j', join(base, 'loader_out/default/ets'), '-device', width >= 1000 ? 'tablet' : 'phone',
    '-shape', 'rect', '-sd', '320', '-or', w, h, '-cr', w, h, '-n', 'entry', '-av', 'ACE_2_0',
    '-url', 'pages/Index', '-pages', 'main_pages', '-arp', join(base, 'res/default'), '-pm', 'Stage',
    '-hsp', join(sdk, 'hms/previewer'), '-ljPath', join(base, 'loader/default/loader.json'), '-l', 'zh_CN',
    '-cm', process.env.DARK ? 'dark' : 'light', '-o', width > height ? 'landscape' : 'portrait',
    '-sm', 'dynamic', '-s', id, '-lws', String(port)];
  if (width >= 600 && width < 1000) args.push('-foldable', 'true', '-foldStatus', 'unfold', '-fr', '720', h);
  const engine = spawn(bin, args, { cwd: dirname(bin), stdio: ['ignore', log, log] });
  let socket, frame, done = false;
  let launchError;
  engine.on('error', error => { launchError = error; });
  const connect = () => {
    if (done) return;
    socket = new WebSocket('ws://127.0.0.1:' + port + '/');
    socket.binaryType = 'arraybuffer';
    socket.onerror = () => setTimeout(connect, 160);
    socket.onmessage = ({ data }) => {
      const buffer = Buffer.from(data);
      const start = buffer.indexOf(Buffer.from([255, 216, 255]));
      const end = buffer.lastIndexOf(Buffer.from([255, 217]));
      if (start !== -1 && end > start) frame = buffer.subarray(start, end + 2);
    };
  };
  try {
    setTimeout(connect, 120);
    const end = Date.now() + 45000;
    while (!launchError && !frame && engine.exitCode === null && Date.now() < end) await pause(80);
    if (launchError) throw launchError;
    if (!frame) throw new Error('Missing frame. See ' + out + '/' + size + '.log');
    await pause(1900);
    const gallery = join(root, 'build/previews');
    mkdirSync(gallery, { recursive: true });
    const image = join(gallery, page + '-' + theme + '-' + size + '.jpg');
    writeFileSync(image, frame);
    console.log(image);
  } finally {
    done = true;
    socket?.close();
    engine.kill();
    closeSync(log);
    pipe.close();
  }
}

for (const size of frames) await capture(size);
// Keep logs and the disposable copy only when a capture fails.
rmSync(out, { recursive: true, force: true, maxRetries: 3 });
await import('./gallery.mjs');

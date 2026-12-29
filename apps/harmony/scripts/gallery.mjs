// Bundle the Previewer captures into a single, offline, shareable HTML file.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = resolve(import.meta.dirname, '../build/previews');
const brand = readFileSync(resolve(import.meta.dirname, '../../../packages/brand/src/logo.svg'), 'utf8');
const titles = {
  today: '今日', docs: '文档', create: '速记与导入', drafts: '本机草稿', review: '复习统计', session: '回想问题', answer: '翻面评分', topics: '主题', topic: '知识地图',
  jobs: '任务队列', chat: '对话', me: '我的', login: '登录', import: '导入', search: '搜索', card: '卡片',
  reader: '阅读', readerMenu: '阅读设置', readerIndex: '文章目录', readerCards: '文档卡片', readerNotes: '批注', filters: '文档筛选', job: '任务详情', node: '知识节点', topicEdit: '编辑主题', reviewSettings: '复习设置',
  memory: '记忆', archive: '回收站', appearance: '外观', models: '模型配置', ocr: '文档解析',
  profile: '个人资料', tokens: '接口令牌',
};
const order = Object.keys(titles);
const shots = readdirSync(dir).flatMap(file => {
  const match = /^([a-zA-Z]+)-(light|dark)-(\d{3,4})x(\d{3,4})\.jpg$/.exec(file);
  if (!match || !order.includes(match[1])) return [];
  const [, name, theme, width, height] = match;
  const device = +width >= 1000 ? '平板' : +width >= 600 ? '折叠屏' : +width < 350 ? '窄屏' : '手机';
  const group = device + (theme === 'dark' ? ' · 深色' : '');
  return [{ file, name, width, height, group, device }];
}).sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name) || +a.width - +b.width);
if (!shots.length) throw new Error('Run pnpm preview first');
const groups = [...new Set(shots.map(s => s.group))].sort((a, b) => {
  const rank = s => ['手机', '手机 · 深色', '窄屏', '折叠屏', '折叠屏 · 深色', '平板'].indexOf(s);
  return rank(a) - rank(b);
});
const tabs = groups.map((group, i) => `<button data-group="${group}" aria-pressed="${!i}">${group}</button>`);
const figures = shots.map(({ file, name, group, width, height }) => {
  const data = readFileSync(resolve(dir, file)).toString('base64');
  const label = titles[name] + ' · ' + group + ' · ' + width + ' × ' + height + ' vp';
  return `<figure data-group="${group}"${group !== groups[0] ? ' hidden' : ''}>
  <button aria-label="放大${label}"><img width="${width}" height="${height}" src="data:image/jpeg;base64,${data}" alt="${label}"></button>
  <figcaption>${titles[name]} <small>${width} × ${height} vp</small></figcaption></figure>`;
});
const target = resolve(dir, 'index.html');
writeFileSync(target, `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>Inwit · 鸿蒙版界面预览</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;max-width:1360px;padding:clamp(20px,4vw,56px);background:#f6f3ec;color:#221d16;font:15px/1.5 system-ui,sans-serif}
header,nav,figcaption,dialog footer,h1{display:flex;align-items:center;gap:14px}header,figcaption,dialog footer{justify-content:space-between}
header,nav{flex-wrap:wrap}h1{font-size:28px;letter-spacing:-.04em;margin:0;gap:8px}h1 span{font-size:17px;font-weight:500;letter-spacing:0}
h1 svg{height:42px;color:#b3402a;margin-left:-8px}small,header p{font-size:13px;color:#665e50;margin:0}
nav{margin:28px 0;gap:8px;border-bottom:1px solid #d8d1c3;padding-bottom:15px}
button{border:0;font:inherit;cursor:pointer;color:inherit;padding:0;background:none}
button:focus-visible{outline:3px solid #d98066;outline-offset:4px}
nav button,footer button{padding:7px 16px;border-radius:28px}nav button:hover,footer button:hover{background:#ebe5da}
button[aria-pressed=true],button[aria-pressed=true]:hover{background:#a23722;color:white}
main{display:grid;align-items:start;grid-template-columns:repeat(auto-fit,minmax(min(250px,100%),1fr));gap:36px 24px}
main.wide{grid-template-columns:repeat(auto-fit,minmax(min(490px,100%),1fr))}
figure{margin:0 auto;max-width:375px;width:100%}main.wide figure{max-width:840px}
figure button{border:1px solid #d3ccbe;border-radius:20px;overflow:hidden;background:white;width:100%;display:block;cursor:zoom-in}
figure button:hover{border-color:#b3402a;box-shadow:0 6px 25px #57391612}
figure img{width:100%;height:auto;display:block}figcaption{padding:12px 4px 0;font-weight:600}small{font-weight:400;font-variant-numeric:tabular-nums}
dialog{padding:0;background:#fffdf8;border:0;border-radius:14px;max-height:98dvh;max-width:98vw;color:inherit}
dialog::backdrop{background:#19140fde}dialog img{display:block;width:100%;height:calc(94dvh - 102px);object-fit:contain;background:#221d16}
dialog footer{padding:4px 10px 10px;gap:0}output{display:block;text-align:center;padding-top:10px;font-size:14px}
@media(max-width:580px){nav button{padding:6px 11px}main{gap:30px}dialog img{height:calc(89dvh - 108px)}}
</style>
<header><h1>${brand}Inwit <span>鸿蒙版</span></h1><p>ArkUI 原生预览 · 示例数据 · ${shots.length} 张</p></header>
<nav aria-label="设备与外观">${tabs.join('')}</nav>
<main>${figures.join('\n')}</main>
<dialog aria-label="查看原图"><img alt=""><output aria-live="polite"></output>
<footer><button id="prev">上一张</button><button id="close" autofocus>关闭</button><button id="next">下一张</button></footer></dialog>
<script>
const one = s => document.querySelector(s);
const figures = Array.from(document.querySelectorAll('figure'));
const tabs = Array.from(document.querySelectorAll('nav button'));
const modal = one('dialog');
let current;
function show(figure) {
  current = figure;
  const img = figure.querySelector('img');
  one('dialog img').src = img.src;
  one('dialog img').alt = img.alt;
  one('output').textContent = img.alt;
  if (!modal.open) modal.showModal();
}
function move(by) {
  const list = figures.filter(f => !f.hidden);
  show(list[(list.indexOf(current) + by + list.length) % list.length]);
}
for (const f of figures) f.querySelector('button').onclick = () => show(f);
for (const tab of tabs) tab.onclick = () => {
  tabs.forEach(t => t.setAttribute('aria-pressed', String(t === tab)));
  figures.forEach(f => f.hidden = f.dataset.group !== tab.dataset.group);
  one('main').classList.toggle('wide', /折叠屏|平板/.test(tab.dataset.group));
};
tabs[0].click();
one('#close').onclick = () => modal.close();
one('#prev').onclick = () => move(-1);
one('#next').onclick = () => move(1);
modal.onkeydown = e => {
  if (e.key === 'ArrowLeft') move(-1);
  if (e.key === 'ArrowRight') move(1);
};
</script></html>\n`);
console.log(target);

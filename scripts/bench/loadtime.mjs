// Times how long each Studio module takes to appear (docs/native-port/11 section 2): node scripts/bench/loadtime.mjs <devUrl | distDir> [views]
// "cold" = a fresh browser profile; "again" = the same profile reloading (what a second app start does);
// "switch" = opening the module from an already running Studio.
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';

const target = process.argv[2];
const VIEWS = (process.argv[3] ?? 'data,model,prepflow,dashboard,experiments,pipelines,deploy,finetune,research').split(',');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
let base = target;
let server;
if (!target.startsWith('http')) {
    const DIST = resolve(target);
    server = createServer((req, res) => {
        const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        const file = normalize(join(DIST, path));
        if (!file.startsWith(DIST + sep) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
        createReadStream(file).pipe(res);
    });
    await new Promise((d) => server.listen(0, '127.0.0.1', d));
    base = `http://127.0.0.1:${server.address().port}`;
}
const browser = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
const profile = mkdtempSync(join(tmpdir(), 'dlway-load-'));
const child = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1400,900', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((done) => { let b = ''; child.stderr.on('data', (c) => { b += c; const m = b.match(/DevTools listening on (ws:\/\/\S+)/); if (m) done(m[1]); }); });
const ws = new WebSocket(wsUrl);
await new Promise((d) => ws.addEventListener('open', d, { once: true }));
let n = 0; const pending = new Map(); let requests = 0; let bytes = 0;
ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id !== undefined) { pending.get(m.id)?.(m.result); pending.delete(m.id); return; }
    if (m.method === 'Network.requestWillBeSent') requests++;
    if (m.method === 'Network.loadingFinished') bytes += m.params.encodedDataLength;
});
const send = (method, params = {}, sessionId) => new Promise((d) => { const id = ++n; pending.set(id, d); ws.send(JSON.stringify({ id, method, params, sessionId })); });
const sleep = (ms) => new Promise((d) => setTimeout(d, ms));

async function open() {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    for (const d of ['Runtime', 'Network', 'Page']) await send(`${d}.enable`, {}, sessionId);
    return { targetId, sessionId };
}
const READY = (v) => `(() => { const p = document.querySelector('[data-studio-view="${v}"]'); if (!p) return false; const t = p.innerText.trim(); return t.length > 20 && !/^Loading/.test(t) && !/Loading…$/.test(t); })()`;
async function until(sessionId, view, limit = 120000) {
    const start = Date.now();
    while (Date.now() - start < limit) {
        const r = await send('Runtime.evaluate', { expression: READY(view), returnByValue: true }, sessionId);
        if (r?.result?.value === true) return Date.now() - start;
        await sleep(25);
    }
    return -1;
}
async function timeLoad(view) {
    const tab = await open();
    requests = 0; bytes = 0;
    const start = Date.now();
    await send('Page.navigate', { url: `${base}/studio.html?root=load-project#${view}` }, tab.sessionId);
    const ok = await until(tab.sessionId, view);
    const out = { ms: ok < 0 ? -1 : Date.now() - start, requests, mb: +(bytes / 1048576).toFixed(1), tab };
    return out;
}
console.log(`target: ${target}`);
const first = await timeLoad(VIEWS[0]);
console.log(`cold start, first module (${VIEWS[0]}): ${first.ms} ms, ${first.requests} requests, ${first.mb} MB`);
await sleep(Number(process.env.SETTLE ?? 1500));
for (const view of VIEWS.slice(1)) {
    requests = 0; bytes = 0;
    await send('Runtime.evaluate', { expression: `location.hash = '#${view}'` }, first.tab.sessionId);
    const ms = await until(first.tab.sessionId, view);
    console.log(`  switch to ${view.padEnd(12)} ${String(ms).padStart(6)} ms  ${String(requests).padStart(5)} requests  ${(bytes / 1048576).toFixed(1)} MB`);
    await sleep(300);
}
await send('Target.closeTarget', { targetId: first.tab.targetId });
const again = await timeLoad(VIEWS[0]);
console.log(`second start (cache warm), ${VIEWS[0]}: ${again.ms} ms, ${again.requests} requests, ${again.mb} MB`);
ws.close(); child.kill(); server?.close();
setTimeout(() => { try { rmSync(profile, { recursive: true, force: true }); } catch {} process.exit(0); }, 600);

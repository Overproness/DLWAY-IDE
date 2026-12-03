#!/usr/bin/env node
// Opens every Studio module from a production build in a headless Chromium browser and reports
// crashes, uncaught errors and failed requests. Screenshots are written next to the report.
//
//   node scripts/studio-smoke.mjs [--dist dist] [--out <folder>] [--only data,model] [--no-csp]
//
// Pages are served with the app's Content Security Policy, as Tauri serves them.
//
// Chrome or Edge is used; set BROWSER_PATH to choose another Chromium browser.

import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';

const args = process.argv.slice(2);
const option = (name, fallback) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : fallback;
};
const DIST = resolve(option('dist', 'dist'));
const OUT = resolve(option('out', join(tmpdir(), 'dlway-studio-smoke')));
const VIEWS = option('only', 'data,connections,prepflow,model,experiments,pipelines,research,dashboard,deploy,finetune').split(',');
const WAIT_MS = Number(option('wait', '6000'));
const CSP = args.includes('--no-csp')
    ? null
    : JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8')).app.security.csp;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.ttf': 'font/ttf' };

if (!existsSync(join(DIST, 'studio.html'))) {
    console.error(`No studio.html in ${DIST}. Build first (npm run build).`);
    process.exit(1);
}

const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const file = normalize(join(DIST, path === '/' ? 'index.html' : path));
    if (!file.startsWith(DIST + sep) || !existsSync(file) || !statSync(file).isFile()) {
        res.writeHead(404);
        res.end('not found');
        return;
    }
    const headers = { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' };
    if (file.endsWith('.html') && CSP) {
        // As Tauri serves it: the app's CSP on HTML only, with each __TAURI_SCRIPT_NONCE__ replaced by a nonce.
        const nonces = [];
        const html = readFileSync(file, 'utf8').replace(/__TAURI_SCRIPT_NONCE__/g, () => {
            const nonce = String(Math.floor(Math.random() * 1e12));
            nonces.push(nonce);
            return nonce;
        });
        headers['content-security-policy'] = nonces.length
            ? CSP.replace(/script-src [^;]+/, (d) => `${d} ${nonces.map((n) => `'nonce-${n}'`).join(' ')}`)
            : CSP;
        res.writeHead(200, headers);
        res.end(html);
        return;
    }
    res.writeHead(200, headers);
    createReadStream(file).pipe(res);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = [
    process.env.BROWSER_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
].find((p) => p && existsSync(p));
if (!browser) {
    console.error('No Chromium browser found; set BROWSER_PATH.');
    process.exit(1);
}
const profile = mkdtempSync(join(tmpdir(), 'dlway-smoke-profile-'));
const child = spawn(browser, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--window-size=1400,900', '--enable-unsafe-swiftshader', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const wsUrl = await new Promise((done, fail) => {
    let buffer = '';
    child.stderr.on('data', (chunk) => {
        buffer += chunk;
        const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) done(match[1]);
    });
    setTimeout(() => fail(new Error('browser did not start')), 20000);
});

const ws = new WebSocket(wsUrl);
await new Promise((done) => ws.addEventListener('open', done, { once: true }));
let nextId = 0;
const pending = new Map();
const listeners = [];
ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id !== undefined) {
        const { done, fail } = pending.get(message.id) ?? {};
        pending.delete(message.id);
        if (message.error) fail?.(new Error(message.error.message));
        else done?.(message.result);
    } else listeners.forEach((l) => l(message));
});
const send = (method, params = {}, sessionId) =>
    new Promise((done, fail) => {
        const id = ++nextId;
        pending.set(id, { done, fail });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
    });

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
for (const domain of ['Runtime', 'Log', 'Network', 'Page']) await send(`${domain}.enable`, {}, sessionId);

let current = { errors: [], failed: [] };
listeners.push((message) => {
    if (message.sessionId !== sessionId) return;
    const p = message.params;
    if (message.method === 'Runtime.exceptionThrown') current.errors.push(p.exceptionDetails.exception?.description?.split('\n')[0] ?? p.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && p.type === 'error') current.errors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
    if (message.method === 'Network.responseReceived' && p.response.status >= 400) current.failed.push(`${p.response.status} ${p.response.url.replace(base, '')}`);
});

mkdirSync(OUT, { recursive: true });
const results = [];
for (const view of VIEWS) {
    current = { errors: [], failed: [] };
    await send('Page.navigate', { url: `${base}/studio.html?root=smoke-project#${view}` }, sessionId);
    await new Promise((done) => setTimeout(done, WAIT_MS));
    const { result } = await send(
        'Runtime.evaluate',
        {
            returnByValue: true,
            expression: `(() => {
                const page = document.querySelector('[data-studio-view="${view === 'connections' ? 'data' : view}"]');
                const crashed = document.querySelector('[data-studio-error]');
                return {
                    mounted: !!page,
                    crashed: crashed ? crashed.innerText.slice(0, 400) : null,
                    text: (page || document.body).innerText.replace(/\\s+/g, ' ').slice(0, 220),
                };
            })()`,
        },
        sessionId,
    );
    const shot = await send('Page.captureScreenshot', { format: 'png' }, sessionId);
    writeFileSync(join(OUT, `${view}.png`), Buffer.from(shot.data, 'base64'));
    results.push({ view, ...result.value, errors: [...new Set(current.errors)].slice(0, 8), failed: [...new Set(current.failed)].slice(0, 8) });
}

writeFileSync(join(OUT, 'report.json'), JSON.stringify(results, null, 2));
for (const r of results) {
    const ok = r.mounted && !r.crashed;
    console.log(`${ok ? 'OK  ' : 'FAIL'} ${r.view.padEnd(12)} ${r.crashed ?? r.text}`);
    for (const e of r.errors) console.log(`       error: ${e}`);
    for (const f of r.failed) console.log(`       request: ${f}`);
}
console.log(`screenshots and report: ${OUT}`);

ws.close();
child.kill();
server.close();
setTimeout(() => {
    try {
        rmSync(profile, { recursive: true, force: true });
    } catch {
        // The browser may still hold a file for a moment.
    }
    process.exit(results.some((r) => !r.mounted || r.crashed) ? 1 : 0);
}, 500);

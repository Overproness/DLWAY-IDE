// Drives a test instance of the real DLWAY window (WebView2) through its remote debugging port.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((d) => setTimeout(d, ms));

export async function attach({ port = 9333, out } = {}) {
    if (out) mkdirSync(out, { recursive: true });
    let targets;
    for (let i = 0; i < 120; i++) {
        try {
            targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
            if (targets.some((t) => t.type === 'page')) break;
        } catch { /* not up yet */ }
        await sleep(2000);
    }
    const target = targets.find((t) => t.type === 'page');
    if (!target) throw new Error('no page target');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((d) => ws.addEventListener('open', d, { once: true }));
    let n = 0;
    const pending = new Map();
    const contexts = new Map();
    const log = [];
    ws.addEventListener('message', (e) => {
        const m = JSON.parse(e.data);
        if (m.id !== undefined) {
            const p = pending.get(m.id);
            pending.delete(m.id);
            m.error ? p?.[1](new Error(m.error.message)) : p?.[0](m.result);
            return;
        }
        if (m.method === 'Runtime.executionContextCreated') contexts.set(m.params.context.id, m.params.context);
        if (m.method === 'Runtime.executionContextDestroyed') contexts.delete(m.params.executionContextId);
        if (m.method === 'Runtime.executionContextsCleared') contexts.clear();
        if (m.method === 'Runtime.exceptionThrown') log.push('exception: ' + (m.params.exceptionDetails.exception?.description?.split('\n')[0] ?? m.params.exceptionDetails.text));
        if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) log.push(m.params.type + ': ' + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
    });
    const send = (method, params = {}) => new Promise((a, b) => { const id = ++n; pending.set(id, [a, b]); ws.send(JSON.stringify({ id, method, params })); });
    await send('Runtime.enable');
    await send('Page.enable');
    await sleep(500);

    const run = async (expression, contextId) => {
        const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, contextId, timeout: 600000 });
        if (r.exceptionDetails) return 'EVAL ERROR: ' + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
    };
    const frameContext = () => [...contexts.values()].find((c) => /studio\.html/.test(c.origin + (c.auxData?.frameId ?? '')) || /studio\.html/.test(c.name ?? ''));
    return {
        log,
        contexts,
        eval: (expression) => run(expression),
        /** Evaluate in the Studio iframe (found by its URL). */
        frame: async (expression) => {
            const url = await run(`document.querySelector('iframe[title="DLWAY Studio"]')?.contentWindow?.location.href ?? ''`);
            if (!url) return 'EVAL ERROR: no studio frame';
            const frameId = (await send('Page.getFrameTree')).frameTree.childFrames?.find((f) => f.frame.url.includes('studio.html'))?.frame.id;
            const ctx = [...contexts.values()].find((c) => c.auxData?.frameId === frameId && c.auxData?.isDefault);
            if (!ctx) return 'EVAL ERROR: no studio context';
            return run(expression, ctx.id);
        },
        shot: async (name) => writeFileSync(join(out, `${name}.png`), Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).data, 'base64')),
        send,
        close: () => ws.close(),
    };
}

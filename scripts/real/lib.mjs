// Shared steps for the real-window checks.
import { attach, sleep } from './cdp.mjs';
export { sleep };

export async function start(out) {
    const h = await attach({ port: Number(process.env.DLWAY_CDP_PORT || 9333), out });
    h.say = (label, value) => console.log(`\n== ${label}\n${typeof value === 'string' ? value : JSON.stringify(value)}`);
    for (let i = 0; i < 90; i++) {
        if (await h.eval(`!!(window.__dlwayTauri && document.querySelector('#activity-bar'))`) === true) break;
        await sleep(1000);
    }
    // Records every engine command the Studio sends, with failures.
    await h.eval(`(() => {
        const bridge = window.__dlwayTauri;
        if (bridge.__recorded) return;
        const original = bridge.invoke;
        window.__engineLog = [];
        bridge.invoke = (command, args, options) => {
            const reply = original(command, args, options);
            if (String(command).startsWith('engine_')) {
                const entry = { command, sql: args?.sql ?? args?.name, error: null, ms: 0 };
                window.__engineLog.push(entry);
                const at = performance.now();
                reply.then(() => (entry.ms = Math.round(performance.now() - at)), (e) => (entry.error = String(e).slice(0, 300)));
            }
            return reply;
        };
        bridge.__recorded = true;
    })()`);
    h.engine = async (label) => {
        const log = JSON.parse(await h.eval('JSON.stringify(window.__engineLog.splice(0))'));
        const count = {};
        for (const e of log) count[e.command] = (count[e.command] ?? 0) + 1;
        h.say(`engine calls: ${label}`, { ...count, slowestMs: Math.max(0, ...log.map((e) => e.ms)), failures: log.filter((e) => e.error).map((e) => `${e.command}: ${e.error} <= ${String(e.sql).slice(0, 140)}`).slice(0, 6) });
        return log;
    };
    /** Clicks the first visible control in the Studio whose text or label matches. */
    h.click = (pattern, wait = 1500) =>
        h.frame(`(async () => {
            const re = new RegExp(${JSON.stringify(pattern)}, 'i');
            const el = [...document.querySelectorAll('button,[role="button"],[role="menuitem"],[role="option"],[role="tab"],a,label,td')]
                .filter(e => e.offsetParent !== null)
                .find(e => re.test(e.innerText.trim()) || re.test(e.getAttribute('aria-label') || ''));
            if (!el) return 'not found: ' + ${JSON.stringify(pattern)};
            for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) el.dispatchEvent(new (type.startsWith('pointer') ? PointerEvent : MouseEvent)(type, { bubbles: true }));
            el.click();
            await new Promise(r => setTimeout(r, ${wait}));
            return 'clicked: ' + (el.innerText.trim() || el.getAttribute('aria-label')).slice(0, 60);
        })()`);
    h.text = (view, length = 900) => h.frame(`(document.querySelector('[data-studio-view="${view}"]') ?? document.body).innerText.replace(/\\s+/g, ' ').slice(0, ${length})`);
    h.module = async (view, wait = 2000) => {
        await h.eval(`(async () => { const m = await import('/application/studio/studioViews.ts'); m.openStudioModule('${view}'); })()`);
        await sleep(wait);
    };
    h.errors = () => h.say('page errors', [...new Set(h.log)].filter((l) => !/Couldn't find callback|language server|Failed to load resource|extension host/.test(l)).slice(0, 8));
    return h;
}

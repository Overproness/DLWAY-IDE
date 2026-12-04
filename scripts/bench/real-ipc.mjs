// (docs/native-port/11 section 2; needs a test instance, scripts/real/README.md) Which transport does Tauri IPC use in the window, and how fast is a raw write and read there?
import { start } from '../real/lib.mjs';
const h = await start();
h.say('probe', await h.eval(`(async () => {
    performance.setResourceTimingBufferSize(5000);
    performance.clearResourceTimings();
    const { invoke } = window.__dlwayTauri;
    const target = await invoke('engine_register', { name: 'ipc-probe.bin' });
    const chunk = new Uint8Array(8 * 1024 * 1024);
    const session = await invoke('fsx_write_open', { path: target, keepExisting: false });
    let at = performance.now();
    for (let i = 0; i < 4; i++) await invoke('fsx_write', chunk, { headers: { 'x-session': String(session), 'x-position': String(i * chunk.length) } });
    const write = Math.round(performance.now() - at);
    await invoke('fsx_write_close', { session });
    at = performance.now();
    const back = await invoke('fsx_read', { path: target, offset: 0 });
    const read = Math.round(performance.now() - at);
    await invoke('engine_drop', { name: 'ipc-probe.bin' });
    const names = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => n.includes('ipc'));
    return { write32MB: write, read32MB: read, reply: Object.prototype.toString.call(back), viaCustomProtocol: names.length, sample: names[0] ?? null, origin: location.origin };
})()`));
h.say('console', [...new Set(h.log)].filter((l) => /ipc|postMessage|custom protocol|Content Security/i.test(l)).slice(0, 3));
h.close();

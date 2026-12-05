// Performance budgets (docs/mvs/40-quality-and-release.md §5, Q-4) on a test instance started by this script:
// cold start to an interactive window, the first Studio module (Data Hub), memory with it open, and a 1M-row CSV
// import into the Data Hub. Windows; run from the repository root:
//
//   node scripts/bench/startup.mjs <path to dlway.exe> <empty DLWAY_HOME folder> [csv to import]
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attach, sleep } from '../real/cdp.mjs';

const [exe, home, csv] = process.argv.slice(2);
if (!exe || !home) {
    console.error('usage: node scripts/bench/startup.mjs <dlway.exe> <DLWAY_HOME> [csv]');
    process.exit(2);
}
const port = Number(process.env.DLWAY_CDP_PORT || 9333);
const t0 = Date.now();
spawn(exe, [], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, DLWAY_TEST_INSTANCE: '1', DLWAY_HOME: home, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --remote-allow-origins=*` },
}).unref();

let h = null;
while (!h && Date.now() - t0 < 120000) {
    try {
        h = await attach({ port });
    } catch {
        await sleep(100);
    }
}
if (!h) throw new Error('The window did not open.');
const until = async (stage, expression, limit = 120000) => {
    console.error(`waiting: ${stage}`);
    const at = Date.now();
    let last;
    while (Date.now() - at < limit) {
        last = await h.eval(expression).catch((e) => String(e));
        if (last === true) return Date.now();
        await sleep(50);
    }
    throw new Error(`timed out waiting for ${stage} (last answer: ${String(last).slice(0, 200)})`);
};
const interactive = await until('the window', `!!document.querySelector('#activity-bar')`);
const results = { coldStartToInteractiveMs: interactive - t0 };

const opened = Date.now();
await h.eval(`window.executeCommand('dlway.open.data')`);
const frameReady = await until('the Data Hub', `(() => { const f = document.querySelector('iframe[title="DLWAY Studio"]'); return !!f?.contentDocument?.querySelector('[data-studio-view="data"] input[type="file"]'); })()`);
results.firstStudioModuleMs = frameReady - opened;
await sleep(5000);
const memory = () => {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', `$root = Get-Process | Where-Object { $_.Path -eq '${exe.replace(/'/g, "''")}' } | Select-Object -First 1; $ids = @($root.Id) + @(Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $root.Id } | ForEach-Object { $_.ProcessId }); $more = Get-CimInstance Win32_Process | Where-Object { $ids -contains $_.ParentProcessId } | ForEach-Object { $_.ProcessId }; $all = ($ids + $more) | Select-Object -Unique; (Get-Process -Id $all -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum`]).toString().trim();
    return Math.round(Number(out) / 1048576);
};
results.memoryWithDataHubMB = memory();

if (csv) {
    // The Studio's datasets live in the WebView's storage, which outlasts DLWAY_HOME: a name of its own per run, so an
    // earlier run's row is not taken for this one.
    const name = `bench-${Date.now()}.csv`;
    const copy = join(tmpdir(), name);
    copyFileSync(csv, copy);
    const started = Date.now();
    // The frame's own entry point, so this also works against a packaged build.
    await h.eval(`document.querySelector('iframe[title="DLWAY Studio"]').contentWindow.__dlwayStudio.importFiles([${JSON.stringify(copy)}])`);
    // Ready when the dataset's row in the list says so (name, type, size, …, status).
    await until('the import', `(() => { const t = document.querySelector('iframe[title="DLWAY Studio"]').contentWindow.document.body.innerText; const i = t.indexOf(${JSON.stringify(name)}); return i >= 0 && /^[\\s\\S]{0,160}?\\bready\\b/.test(t.slice(i)); })()`, 300000);
    results.importCsvMs = Date.now() - started;
    results.memoryAfterImportMB = memory();
    rmSync(copy, { force: true });
}
console.log(JSON.stringify(results, null, 1));
h.close();
// Closed again, so the next run starts cold too.
execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-Process | Where-Object { $_.Path -eq '${exe.replace(/'/g, "''")}' } | Stop-Process -Force`]);

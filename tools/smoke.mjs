#!/usr/bin/env node
// Browser smoke test of the PRODUCTION build: the "test deployment" step for each
// refactor phase (docs/REFACTOR_PLAN.md, section 8).
//
//   npm run smoke                 build, serve dist/, drive it, compare with the baseline
//   npm run smoke -- --no-build   reuse the current dist/
//   npm run smoke -- --update     rewrite tests/smoke-baseline.json from this run
//   npm run smoke -- --headed     watch it happen
//   npm run smoke -- --live       real network: also runs the sync actions (TBA schedule,
//                                 OPR, matches; Statbotics) and checks each stored data.
//                                 Live data changes, so no baseline comparison: it fails
//                                 only on exceptions or a sync that stored nothing. Uses
//                                 the .env keys baked into the local build. Output goes to
//                                 tools/.smoke-live/.
//
// What it does: serves dist/ with `vite preview`, opens it in Edge (or Chrome) via
// playwright-core, loads the 2026necmp1 archive through the event selector, then
// clicks every main view, tab and sub-tab, opens a team, a match and a match prep
// card, and records what the browser reports.
//
// Requests leaving localhost are blocked, so the run never depends on TBA, Statbotics
// or the relay being up. The app logs some errors when offline -- that is expected, so
// the test compares against a BASELINE recorded from known-good code and fails only on
// errors that are new. Uncaught exceptions (`pageerror`) are always reported.
//
// It also fingerprints the page's visible text after every step, so a refactor that
// silently changes a number fails too. To make that repeatable, Math.random is seeded
// (the watch list is a Monte Carlo simulation) and the page runs on a fake clock that
// the test advances by fixed amounts: timers and Chart.js animations still complete,
// but the time the page sees is identical on every run. (A FROZEN clock would leave
// every chart on its first animation frame.)
// Screenshots and page text go to tools/.smoke/ (git-ignored).

/* global document */ // used only inside page.evaluate() callbacks, which run in the browser

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BASELINE = `${ROOT}tests/smoke-baseline.json`;
const SHOTS = `${ROOT}tools/.smoke${process.argv.includes("--live") ? "-live" : ""}`;
const PORT = 4317;
const URL_BASE = `http://localhost:${PORT}/ScoutingApp/`;
const EVENT = '2026necmp1';

const args = new Set(process.argv.slice(2));
const LIVE = args.has('--live');
const VITE = `${ROOT}node_modules/vite/bin/vite.js`;   // run directly: no shell needed

// --live only: real sync actions, each followed by a check that it stored something.
const liveSync = (name, call, check) => ({
    name: `live: ${name}`, settle: 1500,
    run: `async () => {
        await ${call};
        const ok = await (${check})();
        if (!ok) throw new Error('${name} stored nothing');
    }`,
});
const LIVE_STEPS = [
    liveSync('sync schedule (TBA)', 'window.syncSchedule()',
        `async () => (await window.db.matches.where('eventKey').equals('${EVENT}').count()) > 0`),
    liveSync('sync OPR (TBA)', 'window.syncTBAOPR()',
        `async () => (await window.db.tbaTeams.where('eventKey').equals('${EVENT}').toArray()).some(t => Number.isFinite(t.opr))`),
    liveSync('sync match breakdowns (TBA)', 'window.syncTBAMatches()',
        `async () => (await window.db.matches.where('eventKey').equals('${EVENT}').toArray()).some(m => m.redBreakdown)`),
    liveSync('sync Statbotics', 'window.syncStatboticsLive()',
        `async () => (await window.db.teams.where('eventKey').equals('${EVENT}').toArray()).some(t => t.epa)`),
];

// ── the walk ─────────────────────────────────────────────────────────────────
// Each step clicks the first element whose onclick contains `click`, or the first
// element matching the CSS selector `css`, or runs `run` (a function evaluated in the
// page). Steps are named so errors can be attributed.
const tab = (fn, arg) => ({ name: `${fn}(${arg})`, click: `${fn}('${arg}'` });
const css = (name, selector, settle) => ({ name, css: selector, settle });
const STEPS = [
    { name: 'boot', run: null },
    { name: `select event ${EVENT}`, run: `async () => { await window.selectPresetEvent('${EVENT}'); }`, settle: 4000 },
    ...(LIVE ? LIVE_STEPS : []),
    tab('switchView', 'homeView'),
    ...['overview', 'live', 'stream', 'setup'].map(t => tab('switchHomeTab', t)),
    tab('switchView', 'scheduleView'),
    ...['matches', 'watchlist'].map(t => tab('switchScheduleTab', t)),
    { name: 'compute watch list', click: 'renderWatchList(', settle: 5000 },
    tab('switchScheduleTab', 'bracket'),
    tab('setBracketMode', 'list'), tab('setBracketMode', 'bracket'),
    tab('switchView', 'dataView'),
    ...['statbotics', 'tba', 'scouting', 'algorithms'].map(t => tab('switchDataTab', t)),
    tab('switchDataTab', 'routes'),
    ...['positioning', 'defense', 'driving'].map(s => css(`route metrics: ${s}`, `[data-sub="${s}"]`, 1500)),
    tab('switchDataTab', 'tba'), ...['teams', 'matches'].map(t => tab('switchTBATab', t)),
    tab('switchDataTab', 'scouting'), ...['teams', 'curation', 'notes'].map(t => tab('switchScoutingSubTab', t)),
    { name: 'enable local EPA', click: 'toggleLocalEpa(', settle: 3000 },
    tab('switchView', 'toolsView'),
    ...['picklist', 'draft', 'alliances', 'field', 'tracks', 'dev'].map(t => tab('switchToolsTab', t)),
    { name: 'run backtest (dev tab)', click: 'runBacktest(', settle: 3000 },
    {
        name: 'team detail (first team at the event)',
        run: `async () => {
            const teams = await window.db.teams.where('eventKey').equals('${EVENT}').toArray();
            const t = teams.map(x => x.teamNumber).sort((a, b) => a - b)[0];
            if (!t) throw new Error('no teams loaded');
            await window.viewTeamDetail(t);
        }`,
    },
    ...['overview', 'matches', 'routes', 'data'].map(t => tab('switchDetailTab', t)),
    ...['epa', 'scouting', 'pit'].map(t => tab('switchDetailDataSubTab', t)),
    {
        name: 'match detail + match prep (first played qual)',
        run: `async () => {
            const ms = await window.db.matches.where('eventKey').equals('${EVENT}').toArray();
            const m = ms.filter(x => (x.redScore ?? -1) >= 0).sort((a, b) => a.matchNumber - b.matchNumber)[0];
            if (!m) throw new Error('no played matches loaded');
            await window.viewMatchDetail(m.key);
            window.closeMatchDetail();
            await window.viewMatchPrep(m.key);
            window.closePrepView();
        }`,
    },
    // Route screens, each opened on qm1's published track and closed again.
    ...[
        ['route inspector', `window.openRouteInspector(doc, '${EVENT}_qm1', {})`, 'window.closeRouteInspector()'],
        ['full-screen routes', 'window.openRoutesFull(doc, {})', 'window.closeRoutesFull()'],
        ['watch routes with video', 'window.openRouteWatch(doc, { t: 30 })', 'window.closeRouteWatch()'],
    ].flatMap(([label, open, close]) => [
        { name: `${label} (qm1)`, settle: 2000, run: `async () => {
            const doc = await window.loadMatchTracks('${EVENT}_qm1');
            if (!doc) throw new Error('no track for qm1');
            ${open};
        }` },
        { name: `close ${label}`, run: `async () => { ${close}; }` },
    ]),
    // Robot-log routes (rtrack.logtracks): qm17 is a video route whose 1768 is the robot's
    // own log; qm59 is a log-only file (no video, one robot).
    ...['qm17', 'qm59'].flatMap(m => [
        { name: `match detail with robot-log route (${m})`, settle: 2000, run: `async () => {
            await window.viewMatchDetail('${EVENT}_${m}');
        }` },
        // A step of its own: routes render after the modal settles, and the page clock
        // is paused (a setTimeout inside a step never fires).
        { name: `scroll to routes (${m})`, run: `async () => {
            document.getElementById('matchTracksSection')?.scrollIntoView();
        }` },
        { name: `close match detail (${m})`, run: 'async () => { window.closeMatchDetail(); }' },
    ]),
    ...[
        ['route inspector', `window.openRouteInspector(doc, '${EVENT}_qm59', {})`, 'window.closeRouteInspector()'],
        ['full-screen routes', 'window.openRoutesFull(doc, {})', 'window.closeRoutesFull()'],
    ].flatMap(([label, open, close]) => [
        { name: `${label} (qm59, robot log only)`, settle: 2000, run: `async () => {
            const doc = await window.loadMatchTracks('${EVENT}_qm59');
            if (!doc) throw new Error('no track for qm59');
            ${open};
        }` },
        { name: `close ${label} (qm59)`, run: `async () => { ${close}; }` },
    ]),
    tab('switchView', 'homeView'),
];

// ── helpers ──────────────────────────────────────────────────────────────────
function normalise(text) {
    return String(text)
        .replace(/https?:\/\/[^\s'")]+/g, '<url>')
        .replace(/\b\d+(\.\d+)?\b/g, '<n>')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 300);
}

// Let real I/O (IndexedDB, fetches) finish, then advance the page's fake clock so its
// timers and animations run -- by the same amount every time.
let page;
async function settle(realMs) {
    await page.waitForTimeout(realMs);
    if (!LIVE) await page.clock.runFor(3000);   // live runs use the real clock
    await page.waitForTimeout(150);   // paint
}

async function waitForServer(url, ms = 20000) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        try { if ((await fetch(url)).ok) return; } catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 250));
    }
    throw new Error(`server did not come up at ${url}`);
}

async function launch() {
    const headless = !args.has('--headed');
    for (const channel of ['msedge', 'chrome', undefined]) {
        try { return await chromium.launch({ channel, headless }); } catch { /* try next */ }
    }
    throw new Error('No Chromium-based browser found (tried Edge, Chrome, Playwright chromium).');
}

// ── run ──────────────────────────────────────────────────────────────────────
if (!args.has('--no-build')) {
    const b = spawnSync(process.execPath, [VITE, 'build'], { cwd: ROOT, stdio: 'inherit' });
    if (b.status !== 0) process.exit(b.status ?? 1);
}
mkdirSync(SHOTS, { recursive: true });

const server = spawn(process.execPath, [VITE, 'preview', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: 'ignore' });
const observed = [];     // { step, kind, text }
const texts = {};        // "NN step name" -> fingerprint of the visible page text
let exitCode = 0;
let browser;

try {
    await waitForServer(URL_BASE);
    browser = await launch();
    // Live runs block the service worker: requests it makes are invisible to page.on('response').
    const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, ...(LIVE ? { serviceWorkers: 'block' } : {}) });
    page = await context.newPage();

    let current = 'boot';
    page.on('pageerror', e => observed.push({ step: current, kind: 'pageerror', text: normalise(e.message) }));
    page.on('console', m => {
        // Live runs also say which frame logged it (embedded players log their own errors).
        if (m.type() === 'error') observed.push({ step: current, kind: 'console', text: normalise(m.text())
            + (LIVE && m.location()?.url ? ` [at ${m.location().url}]` : '') });
    });
    page.on('dialog', d => d.dismiss().catch(() => {}));
    // Live runs: name the URL of every failed response (console errors don't).
    if (LIVE) page.on('response', r => {
        if (r.status() >= 400) observed.push({ step: current, kind: 'http', text: `${r.status()} ${r.url()}` });
    });
    // Deterministic runs: seeded Math.random (mulberry32) and a fake clock (see header).
    await context.addInitScript(() => {
        let a = 0x1768;
        Math.random = () => {
            a |= 0; a = (a + 0x6D2B79F5) | 0;
            let t = Math.imul(a ^ (a >>> 15), 1 | a);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    });
    if (!LIVE) {
        // (Live runs keep the real clock: request timeouts need real timers.)
        await page.clock.install({ time: new Date('2026-12-05T12:00:00') });
        // install() alone keeps ticking with real time; pause so time moves ONLY via settle().
        await page.clock.pauseAt(new Date('2026-12-05T12:00:01'));
        await context.route('**/*', route => {
            const u = new URL(route.request().url());
            return u.hostname === 'localhost' || u.hostname === '127.0.0.1' ? route.continue() : route.abort();
        });
    }

    await page.goto(URL_BASE, { waitUntil: 'load' });
    await settle(1500);

    for (const step of STEPS) {
        current = step.name;
        if (step.css) {
            const found = await page.evaluate(sel => {
                const el = document.querySelector(sel);
                if (!el) return false;
                el.click();
                return true;
            }, step.css);
            if (!found) observed.push({ step: current, kind: 'smoke', text: `no element matching ${step.css}` });
        } else if (step.click) {
            const found = await page.evaluate(sel => {
                const el = [...document.querySelectorAll('[onclick]')].find(e => e.getAttribute('onclick').includes(sel));
                if (!el) return false;
                el.click();
                return true;
            }, step.click);
            if (!found) observed.push({ step: current, kind: 'smoke', text: `no element with onclick containing ${step.click}` });
        } else if (step.run) {
            try {
                await page.evaluate(`(${step.run})()`);
            } catch (e) {
                observed.push({ step: current, kind: 'pageerror', text: normalise(e.message) });
            }
        }
        await settle(step.settle ?? 600);
        const file = `${SHOTS}/${String(STEPS.indexOf(step)).padStart(2, '0')}-${step.name.replace(/[^\w]+/g, '_').slice(0, 50)}.png`;
        await page.screenshot({ path: file }).catch(() => {});
        const text = await page.evaluate(() => document.body.innerText).catch(() => '');
        // Charts draw on <canvas>, which innerText can't see: fingerprint their pixels too.
        const pixels = await page.evaluate(() => [...document.querySelectorAll('canvas')]
            .filter(c => c.offsetParent && c.width && c.height)
            .map(c => `${c.id || '?'}:${c.toDataURL()}`)).catch(() => []);
        writeFileSync(file.slice(0, -4) + '.txt', text);
        const key = `${String(STEPS.indexOf(step)).padStart(2, '0')} ${step.name}`;
        texts[key] = createHash('sha1').update(text).digest('hex').slice(0, 12)
            + (pixels.length ? ` +${pixels.length} canvas ${createHash('sha1').update(pixels.join('|')).digest('hex').slice(0, 12)}` : '');
    }
} catch (e) {
    console.error(`smoke: harness failure: ${e.message}`);
    exitCode = 2;
} finally {
    await browser?.close().catch(() => {});
    server.kill();
}

// ── compare ──────────────────────────────────────────────────────────────────
const sig = o => `${o.step} | ${o.kind} | ${o.text}`;
const now = [...new Set(observed.map(sig))].sort();

if (exitCode === 0 && LIVE) {
    const fatal = observed.filter(o => o.kind === 'pageerror' || o.kind === 'smoke');
    const consoleErrors = [...new Set(observed.filter(o => o.kind === 'console' || o.kind === 'http').map(sig))];
    console.log(`smoke --live: ${STEPS.length} steps, ${fatal.length} failures, ${consoleErrors.length} distinct console errors`);
    for (const s of consoleErrors) console.log(`  console: ${s}`);
    for (const o of fatal) console.log(`  FAIL: ${sig(o)}`);
    if (fatal.length) exitCode = 1;
    else console.log('smoke --live: OK (every sync stored data; no exceptions). Output in tools/.smoke-live/');
} else if (exitCode === 0) {
    if (args.has('--update') || !existsSync(BASELINE)) {
        writeFileSync(BASELINE, JSON.stringify({ event: EVENT, recordedAt: new Date().toISOString(), errors: now, texts }, null, 2) + '\n');
        console.log(`smoke: baseline written (${now.length} known messages) -> tests/smoke-baseline.json`);
    } else {
        const baseline = JSON.parse(readFileSync(BASELINE, 'utf8'));
        const base = new Set(baseline.errors);
        const added = now.filter(s => !base.has(s));
        const gone = [...base].filter(s => !now.includes(s));
        console.log(`smoke: ${STEPS.length} steps, ${now.length} messages, ${added.length} new, ${gone.length} no longer seen`);
        for (const s of gone) console.log(`  gone: ${s}`);
        for (const s of added) console.log(`  NEW:  ${s}`);
        const changed = Object.keys(baseline.texts ?? {}).filter(k => baseline.texts[k] !== texts[k]);
        for (const k of changed) console.log(`  CHANGED page text or chart pixels after step ${k}: ${baseline.texts[k]} -> ${texts[k]}`);
        if (added.length || changed.length) exitCode = 1;
        else console.log('smoke: OK (no new errors; page text identical at every step). Screenshots in tools/.smoke/');
    }
}
process.exit(exitCode);

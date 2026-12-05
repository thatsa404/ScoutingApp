// rtrack-relay client (Cloudflare Worker): relay URL, the published tracks index (with
// offline fallback), control token, home-machine agents, control posts and job posts.
// sendAgentCommand stays in main.js: it re-renders the tracks tab (phase 4).
// Follow-up: postJob writes status HTML into a caller-supplied element; return a result instead.

import { galleryEsc } from '../core/format.js';

export const RELAY_KEY = 'rtrackRelay';

// The BAKED URL WINS (repository secret RELAY_URL_RTRACK, set at build time), and the
// URL field is only shown on a build without one -- nobody should have to know or type
// it. A value a device saved earlier is used only then, so a stale entry from before the
// secret existed cannot shadow it. Same precedence in public/rtrack/*.html, which get
// the value through the generated rtrack/relay.js since they are not bundled.
export const RELAY_BAKED = (import.meta.env.VITE_RTRACK_RELAY || '').trim();

export function relayUrl() {
    return (RELAY_BAKED || localStorage.getItem(RELAY_KEY) || '').trim().replace(/\/+$/, '');
}

// The index is one small GET, but loadMatchTracks runs once per match and the team
// Routes tab loads a whole event at a time -- 25 matches would be 25 identical
// requests. Memoised for a few seconds, which is long enough to cover one render and
// short enough that a freshly published match shows up on the next interaction.
export let _relayIdx = null, _relayIdxAt = 0;

export const OFFLINE_RELAY_IDX = 'rtrackRelayIdxCache';

export const OFFLINE_MANIFEST = 'rtrackManifestCache';

export const RELAY_IDX_TTL_MS = 8000;

export async function relayTracksIndex() {
    const url = relayUrl();
    if (!url) return new Map();
    if (_relayIdx && Date.now() - _relayIdxAt < RELAY_IDX_TTL_MS) return _relayIdx;
    const items = await _relayIndex(url);
    let m = new Map();
    for (const it of items || []) {
        if (it.kind === 'tracks' && it.id) m.set(it.id, it.at || 0);
    }
    // OFFLINE: the last list that loaded, so relay-only routes saved in Dexie can still be
    // found by the Routes tab. Their stored _relayAt matches it, so they serve from cache.
    if (items) { try { localStorage.setItem(OFFLINE_RELAY_IDX, JSON.stringify([...m])); } catch {} }
    else { try { m = new Map(JSON.parse(localStorage.getItem(OFFLINE_RELAY_IDX) || '[]')); } catch {} }
    // A failed fetch caches an EMPTY map for the TTL rather than retrying per match.
    // Falling back to git on a flaky relay is correct; hammering it is not.
    _relayIdx = m; _relayIdxAt = Date.now();
    return m;
}

export async function _relayIndex(url) {
    if (!url) return null;
    try {
        const r = await fetch(`${url.replace(/\/+$/, '')}/index`, { cache: 'no-store' });
        if (!r.ok) return null;
        const d = await r.json();
        return Array.isArray(d.items) ? d.items : null;
    } catch { return null; }
}

//
// The home machine sits behind residential NAT and the lead scout is on venue wifi, so
// neither can reach the other; both can reach the Worker. rtrack.agent polls
// control/<agentId> for DESIRED STATE and reports status/<agentId> back.
//
// A SEPARATE TOKEN FROM THE CURATOR ONE, deliberately. `rtrackToken` is typed into
// curate.html by whoever is labelling boxes and is expected to be widely shared -- it can
// only post answers, so that is fine. Arming starts real work on a machine somebody owns,
// so it gets its own secret that curators never see.
export const CONTROL_TOKEN_KEY = 'rtrackControlToken';

export const AGENT_ID_KEY      = 'rtrackAgentId';

export function controlToken() { return (localStorage.getItem(CONTROL_TOKEN_KEY) || '').trim(); }

// Agents that have ever reported, freshest heartbeat first. Built from the /index entries
// renderTracksTab already fetched, so the common case costs no extra request -- the full
// status document is only pulled when someone arms or disarms.
export function relayAgents(items) {
    const byId = new Map();
    for (const it of items || []) {
        if (it.kind !== 'status' && it.kind !== 'control') continue;
        const e = byId.get(it.id) || { id: it.id, status: null, control: null };
        e[it.kind] = it;
        byId.set(it.id, e);
    }
    return [...byId.values()].sort((a, b) => (b.status?.at || 0) - (a.status?.at || 0));
}

export async function postControl(relay, agentId, body) {
    const r = await fetch(`${relay}/control/${encodeURIComponent(agentId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Rtrack-Token': controlToken() },
        body: JSON.stringify(body),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || `relay returned ${r.status}`);
    return d;
}

// THE RECEIPT, and the reason this is not fire-and-forget. Posting a control document
// proves only that the RELAY has it. The agent echoing the nonce back as
// status.appliedNonce is what proves the home machine does. Without this wait the UI could
// only ever claim to have "sent" something -- which is the exact ambiguity that let two
// dead watchers go unnoticed for hours while curation answers piled up.
//
// The agent reads /control every 30 s, so a receipt can legitimately take ~35 s.
export async function waitForAgentReceipt(relay, agentId, nonce, onTick, timeoutMs = 120000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeoutMs) {
        try {
            const r = await fetch(`${relay}/status/${encodeURIComponent(agentId)}`,
                                  { cache: 'no-store' });
            if (r.ok) {
                const doc = await r.json();
                if (doc.appliedNonce === nonce) return doc;
            }
        } catch { /* a flaky poll is not a failure; the timeout is the failure */ }
        onTick?.(Math.round((Date.now() - t0) / 1000));
        await new Promise(res => setTimeout(res, 3000));
    }
    return null;
}

// getRandomValues, not randomUUID, as the fallback: randomUUID needs a SECURE CONTEXT and
// is undefined over plain http, which is how the app gets opened on the LAN at an event.
// The first arm from a phone produced the nonce "0.6881832734" -- a Math.random() string
// that kept its "0." prefix and so carried ~10 digits where 12 were intended. It worked,
// because a nonce only has to differ from the last one, but it should not depend on luck.
export function newNonce() {
    if (crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const b = new Uint8Array(6);
    crypto.getRandomValues(b);
    return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}

// Requesting WORK is not the same as setting desired state, so it is not a control
// document. "Be watching event X" is idempotent and re-postable; "detect qm26 through
// qm100" must run exactly once, which is why each job is its own document with its own id
// and the agent keeps a local ledger of what it has finished.
export async function postJob(relay, agentId, body, statusEl) {
    const tok = controlToken();
    if (!tok) {
        statusEl.innerHTML = `<span style="color:#f87171;">Enter the control token first.</span>`;
        return false;
    }
    const jobId = newNonce() + newNonce();
    statusEl.textContent = 'Queueing\u2026';
    const payload = JSON.stringify({ schemaVersion: 1, jobId, agentId, requestedBy: 'app',
                                     requestedAt: new Date().toISOString(), ...body });
    // CONFIRMED IN THE INDEX, not just stored. The relay's index is one document that
    // every write rewrites, so a write landing alongside another (heartbeats, route
    // pushes) can drop this job from it -- stored, but invisible to the agent, which
    // finds jobs only through the index (a 2026necmp1_qm40 request was lost exactly so).
    // Re-posting the same job id restores the entry and is otherwise harmless.
    let listed = false;
    try {
        for (let attempt = 0; attempt < 6 && !listed; attempt++) {
            const r = await fetch(`${relay}/job/${jobId}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Rtrack-Token': tok },
                body: payload,
            });
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d.error || `relay returned ${r.status}`);
            await new Promise(res => setTimeout(res, 800 + 700 * attempt));
            const idx = await fetch(`${relay}/index`, { cache: 'no-store' }).then(x => x.json()).catch(() => null);
            listed = !!idx?.items?.some(it => it.kind === 'job' && it.id === jobId);
        }
    } catch (e) {
        statusEl.innerHTML = `<span style="color:#f87171;">${galleryEsc(e.message)}</span>`;
        return false;
    }
    if (!listed) {
        // The relay's storage can take a while to show a write everywhere, so this is
        // "not confirmed", not "failed". Callers keep their inputs so it can be resent.
        statusEl.innerHTML = `<span style="color:#fbbf24;">Sent, but not yet confirmed in the relay's job list. If the home machine has not picked it up within a minute, press the button again -- your selection is kept.</span>`;
        return 'unconfirmed';
    }
    // No receipt wait here, unlike arming. A job can sit behind another one for hours, so
    // "the agent has picked it up" is not a thing to block a button on -- the jobs line in
    // the panel is where progress belongs.
    statusEl.innerHTML = `<span style="color:#22c55e;">Queued. Progress appears in the `
        + `jobs line once the agent picks it up (within ~30s if it is idle).</span>`;
    return true;
}

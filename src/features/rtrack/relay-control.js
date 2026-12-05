// Relay control panel in Tools > Tracks (Relay sub-tab): health of the home-machine
// agents, commands sent to them, job lists, and a live status that refreshes every 20 s.
// Exports _agentStatusDoc (the selected agent's last status), which tracks-tab.js reads.
// Registers window.cancelRelayJob and window.resetCuration.

import { controlToken, newNonce, waitForAgentReceipt, postControl, relayUrl, relayAgents, AGENT_ID_KEY, _relayIndex, CONTROL_TOKEN_KEY, postJob } from '../../api/relay.js';
import { galleryEsc } from '../../core/format.js';
import { renderTracksTab } from './tracks-tab.js';

// rtrack.agent beats every 10 min idle / 2 min running -- slow on purpose, because each
// status post costs two of the relay's 1,000/day KV writes. So "stale" has to be generous
// enough to survive one missed idle beat without crying wolf.
export const AGENT_STALE_MS = 25 * 60 * 1000;

export function agentHealth(agent) {
    const at = agent?.status?.at || 0;
    if (!at) return { dot: '\u25cb', colour: '#64748b', text: 'never reported', stale: true };
    const age = Date.now() - at;
    const ago = age < 90000 ? `${Math.round(age / 1000)}s ago`
              : age < 5400000 ? `${Math.round(age / 60000)} min ago`
              : `${(age / 3600000).toFixed(1)} h ago`;
    return age > AGENT_STALE_MS
        ? { dot: '\u25cf', colour: '#f87171', text: `offline \u00b7 last seen ${ago}`, stale: true }
        : { dot: '\u25cf', colour: '#22c55e', text: `online \u00b7 last seen ${ago}`, stale: false };
}

// Today's stream for the event, from the webcast data the app already syncs.
//
// The home machine could ask TBA itself, but the app's copy is ENRICHED with YouTube
// actualStartTime (see _fetchAndStoreWebcasts) -- and that timestamp is exactly what
// rtrack.replay needs to turn a match time into a stream offset. TBA does not carry it.
// So the better-informed side sends it rather than the other side re-deriving it worse.
export function resolveEventStream(eventKey) {
    let webcasts = [];
    try { webcasts = JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) || '[]'); } catch {}
    const today = new Date().toISOString().slice(0, 10);
    const pick = webcasts.find(w => w.date === today && w.startTimestamp)
              || webcasts.find(w => w.date === today)
              || null;
    if (!pick?.channel) return null;
    return { videoId: pick.channel,
             url: `https://www.youtube.com/watch?v=${pick.channel}`,
             startTimestamp: pick.startTimestamp ?? null,
             date: pick.date ?? null };
}

export async function sendAgentCommand(relay, agentId, desired, extra, statusEl) {
    const tok = controlToken();
    if (!tok) {
        statusEl.innerHTML = `<span style="color:#f87171;">Enter the control token first `
            + `(RTRACK_CONTROL_TOKEN from the relay).</span>`;
        return false;
    }
    const nonce = newNonce();
    statusEl.textContent = 'Posting\u2026';
    try {
        await postControl(relay, agentId, {
            schemaVersion: 1, desired, nonce,
            issuedBy: 'app', issuedAt: new Date().toISOString(), ...extra,
        });
    } catch (e) {
        statusEl.innerHTML = `<span style="color:#f87171;">${galleryEsc(e.message)}</span>`;
        return false;
    }
    statusEl.textContent = 'Waiting for the home machine to confirm\u2026';
    const doc = await waitForAgentReceipt(relay, agentId, nonce, secs => {
        statusEl.textContent = `Waiting for the home machine to confirm\u2026 ${secs}s`;
    });
    if (!doc) {
        statusEl.innerHTML = `<span style="color:#fbbf24;">The relay accepted it, but the `
            + `home machine has not confirmed. It may be offline \u2014 the command stays `
            + `queued and will apply when the agent next polls.</span>`;
        return false;
    }
    if (doc.error) {
        statusEl.innerHTML = `<span style="color:#f87171;">Home machine reported: `
            + `${galleryEsc(doc.error)}</span>`;
    } else {
        statusEl.innerHTML = `<span style="color:#22c55e;">Confirmed \u2014 `
            + `${galleryEsc(doc.state)}${doc.event ? ' ' + galleryEsc(doc.event) : ''}.</span>`;
    }
    renderTracksTab();
    return true;
}

// CANCEL A JOB. The control token can post job documents but cannot delete anything, so
// this re-posts the job with `cancelled: true` and the home machine does the rest with its
// own token (rtrack.agent process_cancellations): it closes the job, deletes it from the
// relay and, for a process job, removes that job's unanswered first-round bundles -- the
// part that matters, since every unanswered bundle on the relay counts against the cap
// for every event. Follow-ups and everything already curated are kept.
window.cancelRelayJob = async (jobId, btn) => {
    const relay = relayUrl(), tok = controlToken();
    if (!relay || !tok) { alert('Enter the control token in the Relay tab first.'); return; }
    if (!confirm('Cancel this job?\n\n'
        + '• It stops, and its unanswered curation bundles are taken off the relay, freeing their slots.\n'
        + '• Curation already done is kept; requesting the same range again resumes where it stopped.')) return;
    const say = (t) => { if (btn) { btn.textContent = t; btn.disabled = true; } };
    say('Cancelling…');
    try {
        const r = await fetch(`${relay}/job/${encodeURIComponent(jobId)}`, { cache: 'no-store' });
        if (r.status === 404) { say('Already gone'); return; }
        if (!r.ok) throw new Error(`relay returned ${r.status}`);
        const doc = await r.json();
        const body = JSON.stringify({ ...doc, cancelled: true, cancelledAt: new Date().toISOString() });
        // Re-posted until the index shows it, for the same reason postJob confirms: a
        // concurrent index write can drop an entry, and the agent only reads the index.
        let listed = false;
        for (let attempt = 0; attempt < 6 && !listed; attempt++) {
            const p = await fetch(`${relay}/job/${encodeURIComponent(jobId)}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json', 'Rtrack-Token': tok }, body });
            if (!p.ok) {
                const d = await p.json().catch(() => ({}));
                throw new Error(d.error || `relay returned ${p.status}`);
            }
            await new Promise(res => setTimeout(res, 800 + 700 * attempt));
            const idx = await fetch(`${relay}/index`, { cache: 'no-store' }).then(x => x.json()).catch(() => null);
            listed = !!idx?.items?.some(it => it.kind === 'job' && it.id === jobId && it.cancelled);
        }
        say(listed ? 'Cancel sent — the home machine finishes it on its next poll' : 'Sent, not yet confirmed');
    } catch (e) {
        if (btn) { btn.textContent = 'Cancel failed: ' + e.message; btn.disabled = false; }
    }
};

// One line per job the agent is running or recently finished. Rendered from the status
// document rather than from the job documents: the relay knows what was ASKED FOR, only
// the agent knows how far it has got.
export function renderJobLines(jobs) {
    const running = jobs?.running || [];
    const recent = jobs?.recent || [];
    if (!running.length && !recent.length) return '';
    const bar = j => {
        const total = Number(j.total) || 0, done = Number(j.done) || 0;
        const pct = total ? Math.round(100 * done / total) : 0;
        return `<span style="display:inline-block;width:70px;height:6px;background:#1e293b;
                 border-radius:3px;overflow:hidden;vertical-align:middle;">
                 <span style="display:block;width:${pct}%;height:100%;background:#2563eb;"></span>
                </span> ${done}/${total || '?'}`;
    };
    // WHICH matches, not just how many. A count cannot answer "what is it working on and
    // what is it waiting for", and the cap makes that the first question: a job can sit
    // apparently idle simply because every bundle slot is occupied by uncurated work.
    const names = (list, limit = 10) => {
        const a = Array.isArray(list) ? list : [];
        if (!a.length) return '';
        const shown = a.slice(0, limit).map(galleryEsc).join(', ');
        return shown + (a.length > limit ? `, +${a.length - limit}` : '');
    };
    const planLines = j => {
        const p = j.plan;
        if (!p) return '';
        const seg = (label, list, colour, title) => {
            const a = Array.isArray(list) ? list : [];
            if (!a.length) return '';
            return `<div style="color:${colour};" title="${title}">
                      ${a.length} ${label}: <span style="color:#94a3b8;">${names(a)}</span></div>`;
        };
        const full = Number(p.outstanding) >= Number(p.cap);
        return `<div style="margin:2px 0 0 14px;display:flex;flex-direction:column;gap:1px;">
            ${seg('awaiting curation', p.awaitingCuration, '#f59e0b',
                  'A bundle is on the relay for these; curate one and its route publishes itself')}
            ${seg('detected, waiting for a slot', p.readyBlocked, full ? '#fbbf24' : '#64748b',
                  'Detected and ready to bundle, held back by the outstanding-bundle cap')}
            ${seg('not detected yet', p.queued, '#64748b', 'Still queued for detection')}
            ${seg('curated', p.curated, '#22c55e', 'Answered; the route has been published')}
            ${seg('failed', p.failed, '#f87171', 'Detection or bundling failed for these')}
            ${seg('set aside after repeated failures', p.setAside, '#f87171',
                  'Skipped until the cause is fixed; each is listed below with the reason')}
            ${(() => {
                // WHY, not just which. A bare "qm39 failed" sent the next question to a log
                // search; the agent now records the stage and the cause for each one.
                const r = p.reasons || {};
                const ks = [...new Set([...(p.failed || []), ...(p.setAside || [])])]
                    .filter(k => r[k]);
                if (!ks.length) return '';
                return ks.slice(0, 8).map(k => `<div style="color:#fca5a5;margin-left:10px;"
                    title="${galleryEsc(r[k])}">\u21b3 ${galleryEsc(k)}: ${galleryEsc(
                        r[k].length > 110 ? r[k].slice(0, 110) + '\u2026' : r[k])}</div>`).join('');
            })()}
            <div style="color:${full ? '#fbbf24' : '#64748b'};">
              ${Number(p.outstanding)}/${Number(p.cap)} bundle slots used relay-wide${
                full ? ' \u2014 nothing new posts until one is curated' : ''}</div>
          </div>`;
    };
    const rows = [
        ...running.map(j => `<div style="color:#93c5fd;">\u25b8 ${galleryEsc(j.type || 'job')}
            ${galleryEsc(j.event || '')} ${bar(j)}
            ${j.note ? `<span style="color:#64748b;">${galleryEsc(j.note)}</span>` : ''}
            <button onclick="cancelRelayJob('${galleryEsc(j.id)}', this)"
                    title="Stop this job and take its unanswered bundles off the relay, freeing their slots. Curation already done is kept."
                    style="margin-left:6px;padding:1px 8px;border-radius:4px;border:1px solid #7f1d1d;
                           background:transparent;color:#fca5a5;cursor:pointer;font-size:0.95em;">Cancel</button></div>
            ${planLines(j)}`),
        ...recent.slice(0, 3).map(j => {
            if (j.state === 'cancelled') {
                return `<div style="color:#475569;">\u2013 ${galleryEsc(j.type || 'job')}
                    ${galleryEsc(j.event || '')} cancelled${j.freed ? `, ${Number(j.freed)} bundle slot${j.freed === 1 ? '' : 's'} freed` : ''}</div>`;
            }
            // Retired without finishing: replaced by a newer identical request, or gone
            // from the relay. Neither is a success or a failure, so neither gets a mark.
            if (j.state === 'superseded' || j.state === 'dropped') {
                return `<div style="color:#475569;">– ${galleryEsc(j.type || 'job')}
                    ${galleryEsc(j.event || '')} ${j.state === 'superseded'
                        ? 'replaced by a newer request' : 'closed, no longer on the relay'}</div>`;
            }
            const bad = j.state === 'failed' || (j.failed || []).length;
            return `<div style="color:${bad ? '#f87171' : '#64748b'};">
                ${bad ? '\u2715' : '\u2713'} ${galleryEsc(j.type || 'job')}
                ${galleryEsc(j.event || '')}
                ${j.state === 'failed' ? galleryEsc(j.error || 'failed')
                  : `${j.done ?? 0}/${j.total ?? 0}`
                    + ((j.failed || []).length ? `, ${j.failed.length} failed` : '')}</div>`;
        }),
    ];
    return `<div style="font-size:0.76em;margin-top:6px;display:flex;flex-direction:column;gap:2px;">
              ${rows.join('')}</div>`;
}

// The detected-match set the agent last reported, as suffixes per event. Cached at module
// scope because the match table and the control panel are rendered by different functions
// from the same /index pass, and the table must not re-fetch the status document per row.
export let _agentDetected = {};

// The event the auto-tracker is actually processing, from the agent's heartbeat. Used to
// scope the gallery queue when nobody has typed an event key -- which is the normal state
// of a phone picked up at an event, and the state in which listing every event the season
// ever produced a bundle for is least useful.
export let _agentEvent = null;

// The whole status document from the last fetch. The /index metadata that drives the
// heartbeat strip carries only a handful of summary fields -- the worker never copies
// `jobs` into it -- so rendering the ledger from index metadata alone rendered nothing.
export let _agentStatusDoc = null;

// A match that has been DETECTED but has no bundle and no routes is invisible otherwise:
// rtrack.pipeline --prep-only writes stage1 tracks and nothing the relay or the published
// manifest knows about, so the Tracks table falls through to "no tracks" -- identical to a
// match nobody has touched. That made a successful Detect request look like a failed one.
// Which event the gallery queue is for. An explicitly typed event key wins, because a
// person who typed one means it; otherwise the event the tracker is processing, because
// that is where the bundles are coming from. Never "all events" -- returning '' filters the
// queue empty, which is the honest answer to "which event is this?" being unanswerable.
export function galleryScopeEvent(eventKey) {
    return (eventKey || _agentEvent || '');
}

export function agentDetectedSet(eventKey) {
    const list = _agentDetected?.[eventKey];
    return new Set(Array.isArray(list) ? list : []);
}

export async function refreshAgentDetected(relay, items) {
    const agents = relayAgents(items);
    const savedId = localStorage.getItem(AGENT_ID_KEY) || '';
    const agent = agents.find(a => a.id === savedId) || agents[0] || null;
    if (!relay || !agent) { _agentDetected = {}; _agentEvent = null; _agentStatusDoc = null; return; }
    // One extra GET per Tracks render, not per row: the index metadata deliberately does
    // not carry the match lists, only the summary fields the heartbeat strip needs.
    try {
        const r = await fetch(`${relay}/status/${encodeURIComponent(agent.id)}`,
                              { cache: 'no-store' });
        const doc = r.ok ? await r.json() : null;
        _agentDetected = doc?.detected || {};
        _agentEvent = doc?.event || null;
        _agentStatusDoc = doc;
    } catch { _agentDetected = {}; _agentEvent = null; _agentStatusDoc = null; }
}

// The parts of the panel that change on their own: health, state line, ledger. Factored
// out so the auto-refresh can repaint them WITHOUT re-rendering the form -- re-rendering
// the whole panel every few seconds would wipe whatever the lead scout is mid-way through
// typing into the event, range or token fields.
export function relayLiveParts(agent, eventKey) {
    const h = agentHealth(agent);
    // LEDGER FROM THE FULL DOCUMENT. agent.status is the /index metadata row, which never
    // carries `jobs`; the full status document does. Without this merge the job lines and
    // per-match breakdown rendered as nothing, whatever the agent was actually doing.
    const full = (_agentStatusDoc && _agentStatusDoc.agentId === agent.id) ? _agentStatusDoc : null;
    const st = { ...(agent.status || {}), jobs: full?.jobs };
    const want = agent.control?.desired;
    // Two different situations used to share one message. If the machine has not yet
    // applied the latest command (its appliedNonce lags the control document), it is not
    // disagreeing -- it has not read it, typically because it is finishing the step it was
    // on. Only once it HAS applied the command is "asked for X, reports Y" a real mismatch.
    const cmdNonce = agent.control?.nonce;
    const pendingCmd = !!cmdNonce && st.appliedNonce !== cmdNonce && !h.stale;
    const drift = !pendingCmd && want === 'running' && st.state !== 'running' && !h.stale;
    const running = st.state === 'running';
    const queue = (st.pendingAnswers != null || st.pendingGallery != null)
        ? `${st.pendingAnswers ?? '?'} answer${st.pendingAnswers === 1 ? '' : 's'}, `
          + `${st.pendingGallery ?? '?'} gallery pending`
        : '';
    const top = `
        <div style="color:#94a3b8;font-size:0.8em;margin-top:6px;display:flex;gap:10px;flex-wrap:wrap;">
          <span>state <strong style="color:${running ? '#22c55e' : '#e2e8f0'};">${galleryEsc(st.state || '?')}</strong></span>
          ${st.event ? `<span>event <strong style="color:#e2e8f0;">${galleryEsc(st.event)}</strong></span>` : ''}
          ${st.watcherAlive != null ? `<span>watcher ${st.watcherAlive ? 'alive' : '<span style="color:#f87171;">not running</span>'}</span>` : ''}
          ${queue ? `<span>${galleryEsc(queue)}</span>` : ''}
        </div>
        ${st.error ? `<div style="color:#f87171;font-size:0.78em;margin-top:5px;">${galleryEsc(st.error)}</div>` : ''}
        ${pendingCmd ? `<div style="color:#93c5fd;font-size:0.78em;margin-top:5px;">
            Your ${galleryEsc(want === 'running' ? 'Start' : 'Stop')} command is waiting for
            the home machine, which picks it up when the step it is on finishes.</div>` : ''}
        ${drift ? `<div style="color:#fbbf24;font-size:0.78em;margin-top:5px;">
            Asked to run ${galleryEsc(agent.control.event || '')} but the machine reports
            ${galleryEsc(st.state || 'idle')}.</div>` : ''}`;
    const bottom = `
        ${(() => {
            const det = (_agentDetected || {})[eventKey];
            if (!eventKey || !Array.isArray(det)) return '';
            return `<div style="color:#64748b;font-size:0.76em;margin-top:5px;">
                      ${det.length} match${det.length === 1 ? '' : 'es'} detected for
                      <strong style="color:#94a3b8;">${galleryEsc(eventKey)}</strong>
                      \u2014 detection writes no bundle and no routes, so these show as
                      <em>detected \u00b7 awaiting bundle</em> below until you request one.
                    </div>`;
        })()}
        ${renderJobLines(st.jobs)}`;
    return { h, st, running, top, bottom };
}

// AUTO-REFRESH of the live parts, while the Tracks tab is actually on screen. Without it
// the panel only changed when the tab was opened or Refresh pressed, so a faster agent
// heartbeat would not have shortened the lag anyone saw.
//
// Two GETs per tick per open viewer (/index and /status). On the paid plan's 10M reads a
// month that is nothing; on the free plan it would still have been fine, since only WRITES
// were ever scarce.
export const RELAY_PANEL_REFRESH_MS = 20000;

export let _relayPanelTimer = null;

export function startRelayPanelRefresh(relay) {
    clearInterval(_relayPanelTimer);
    _relayPanelTimer = null;
    if (!relay) return;
    _relayPanelTimer = setInterval(async () => {
        const tab = document.getElementById('tools-tab-tracks');
        if (document.hidden || !tab || tab.style.display === 'none') return;
        if (!document.getElementById('rcLiveTop')) return;   // panel not rendered yet
        const items = await _relayIndex(relay);
        if (!items) return;                                  // relay unreachable: keep last view
        await refreshAgentDetected(relay, items);
        const agents = relayAgents(items);
        const savedId = localStorage.getItem(AGENT_ID_KEY) || '';
        const agent = agents.find(a => a.id === savedId) || agents[0] || null;
        if (!agent) return;
        const eventKey = (document.getElementById('eventKeyInput')?.value || '').trim().toLowerCase();
        const live = relayLiveParts(agent, eventKey);
        const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
        set('rcLiveTop', live.top);
        set('rcLiveBottom', live.bottom);
        const hEl = document.getElementById('rcHealth');
        if (hEl) { hEl.style.color = live.h.colour; hEl.textContent = `${live.h.dot} ${live.h.text}`; }
        const box = document.getElementById('rcBox');
        if (box) box.style.borderColor = live.h.stale ? '#7f1d1d' : '#334155';
    }, RELAY_PANEL_REFRESH_MS);
}

export function renderRelayControl(hostId, relay, items) {
    const el = document.getElementById(hostId);
    if (!el) return;
    if (!relay) { el.innerHTML = ''; return; }

    const agents = relayAgents(items);
    const savedId = localStorage.getItem(AGENT_ID_KEY) || '';
    const agent = agents.find(a => a.id === savedId) || agents[0] || null;
    const eventKey = (document.getElementById('eventKeyInput')?.value || '').trim().toLowerCase();

    if (!agent) {
        el.innerHTML = `
          <div class="trk-box trk-strong">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <span style="color:#94a3b8;font-size:0.75em;font-weight:700;letter-spacing:0.06em;
                           text-transform:uppercase;">Relay Control</span>
              <span style="color:#64748b;font-size:0.82em;">\u25cb No agent has ever reported.</span>
            </div>
            <div style="color:#64748b;font-size:0.78em;margin-top:6px;">
              Start one on the home machine, once:
              <code style="color:#94a3b8;">uv run python -m rtrack.agent --install-task</code>
            </div>
          </div>`;
        return;
    }

    // DESIRED VS ACTUAL, shown separately on purpose. "You asked for running, the machine
    // says idle" is the single most useful thing this panel can tell a lead scout, and
    // collapsing the two into one badge would hide it. See relayLiveParts.
    const { h, st, running, top: liveTop, bottom: liveBottom } = relayLiveParts(agent, eventKey);
    const stream = eventKey ? resolveEventStream(eventKey) : null;

    el.innerHTML = `
      <div id="rcBox" class="trk-box trk-strong" style="border-color:${h.stale ? '#7f1d1d' : '#334155'};">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="color:#94a3b8;font-size:0.75em;font-weight:700;letter-spacing:0.06em;
                       text-transform:uppercase;">Relay Control</span>
          <span id="rcHealth" style="color:${h.colour};font-size:0.82em;font-weight:600;">${h.dot} ${h.text}</span>
          <span style="color:#64748b;font-size:0.78em;">${galleryEsc(agent.id)}</span>
          ${agents.length > 1 ? `<select id="rcAgent" style="background:#0f172a;color:#e2e8f0;
              border:1px solid #334155;border-radius:5px;padding:3px 6px;font-size:0.78em;">
              ${agents.map(a => `<option value="${galleryEsc(a.id)}"
                 ${a.id === agent.id ? 'selected' : ''}>${galleryEsc(a.id)}</option>`).join('')}
            </select>` : ''}
        </div>

        <div id="rcLiveTop">${liveTop}</div>

        <div id="rcForm" style="margin-top:9px;padding-top:9px;border-top:1px solid #1e293b;
                    display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <input id="rcEvent" value="${galleryEsc(eventKey)}" placeholder="event key"
                 style="width:120px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;
                        border-radius:5px;padding:6px 8px;font-size:0.8em;">
          <input id="rcCalib" value="${galleryEsc(eventKey)}" placeholder="calib from"
                 style="width:120px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;
                        border-radius:5px;padding:6px 8px;font-size:0.8em;">
          <input id="rcStream" value="${galleryEsc(stream?.url || '')}"
                 placeholder="stream URL (none found for today)"
                 style="flex:1;min-width:200px;background:#0f172a;color:#e2e8f0;
                        border:1px solid ${stream ? '#334155' : '#78350f'};
                        border-radius:5px;padding:6px 8px;font-size:0.8em;">
          <input id="rcToken" type="password" value="${galleryEsc(controlToken())}"
                 placeholder="control token"
                 style="width:130px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;
                        border-radius:5px;padding:6px 8px;font-size:0.8em;">
          <button id="rcArm" style="padding:6px 12px;border-radius:5px;border:0;
                  background:#059669;color:#fff;font-weight:600;cursor:pointer;">
            ${running ? 'Re-arm' : 'Start'}</button>
          <button id="rcStop" style="padding:6px 12px;border-radius:5px;border:1px solid #334155;
                  background:transparent;color:#f87171;cursor:pointer;"
                  title="Stops the watcher that publishes curated routes. Jobs keep running -- cancel a job from its line below.">Stop watcher</button>
        </div>
        ${!stream && eventKey ? `<div style="color:#fbbf24;font-size:0.76em;margin-top:5px;">
            No stream found for today in this event's webcast data \u2014 paste one, or sync
            the schedule to refresh it.</div>` : ''}

        <div style="margin-top:9px;padding-top:9px;border-top:1px solid #1e293b;
                    display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          <span style="color:#64748b;font-size:0.76em;font-weight:700;letter-spacing:0.05em;
                       text-transform:uppercase;">Request work</span>
          <input id="rcRange" placeholder="qm29-qm100"
                 style="width:120px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;
                        border-radius:5px;padding:5px 7px;font-size:0.78em;">
          <button id="rcProcess" style="padding:5px 12px;border-radius:5px;border:0;
                  background:#2563eb;color:#fff;cursor:pointer;font-size:0.78em;font-weight:600;">
            Process</button>
          <button id="rcCalibBtn" title="Put this event's camera on the relay to calibrate (a new event) or to review and refine an existing calibration"
                  style="padding:5px 10px;border-radius:5px;border:1px solid #334155;
                  background:transparent;color:#93c5fd;cursor:pointer;font-size:0.78em;">
            Calibrate camera</button>
          <span style="color:#64748b;font-size:0.74em;">detect \u2192 bundle \u2192 route,
            <input id="rcOutstanding" type="number" min="1" max="12" value="4"
                   title="How many uncurated bundles to leave on the relay at once"
                   style="width:44px;background:#0f172a;color:#e2e8f0;border:1px solid #334155;
                          border-radius:4px;padding:2px 4px;font-size:0.95em;"> at a time</span>
        </div>
        <div style="color:#64748b;font-size:0.74em;margin-top:4px;">
          Ask once per range. Each match is detected, then a curation bundle is posted; as
          you curate one the route publishes itself and the next bundle takes its place.
        </div>
        <div id="rcLiveBottom">${liveBottom}</div>
        <div id="rcStatus" style="color:#94a3b8;font-size:0.78em;margin-top:6px;min-height:1em;"></div>
      </div>`;

    const sel = document.getElementById('rcAgent');
    if (sel) sel.onchange = () => {
        localStorage.setItem(AGENT_ID_KEY, sel.value);
        renderTracksTab();
    };

    const statusEl = document.getElementById('rcStatus');
    const rememberToken = () => {
        const v = document.getElementById('rcToken').value.trim();
        if (v) localStorage.setItem(CONTROL_TOKEN_KEY, v);
        else localStorage.removeItem(CONTROL_TOKEN_KEY);
    };

    document.getElementById('rcArm').onclick = async () => {
        rememberToken();
        const ev = document.getElementById('rcEvent').value.trim().toLowerCase();
        if (!ev) { statusEl.innerHTML = `<span style="color:#f87171;">An event key is required.</span>`; return; }
        const urlIn = document.getElementById('rcStream').value.trim();
        const resolved = resolveEventStream(ev);
        // Hand over the app's enriched record when the box still holds the value the app
        // put there; a hand-edited URL loses startTimestamp, which is honest -- the home
        // machine must not be told a timestamp that belongs to a different video.
        const streamDoc = urlIn
            ? (resolved && urlIn === resolved.url ? resolved : { url: urlIn })
            : null;
        await sendAgentCommand(relay, agent.id, 'running', {
            event: ev,
            calibFrom: document.getElementById('rcCalib').value.trim() || ev,
            stream: streamDoc,
        }, statusEl);
    };

    // ONE request per range, not one per stage. The job stays active until every match in
    // the range is curated: it detects, posts a bundle, and as each bundle is answered the
    // watcher publishes that route and the job pushes the next bundle in its place.
    document.getElementById('rcProcess').onclick = async () => {
        rememberToken();
        const ev = document.getElementById('rcEvent').value.trim().toLowerCase();
        const range = document.getElementById('rcRange').value.trim();
        if (!ev || !range) {
            statusEl.innerHTML = `<span style="color:#f87171;">An event key and a match `
                + `range are both required, e.g. qm29-qm100.</span>`;
            return;
        }
        await postJob(relay, agent.id, {
            type: 'process', event: ev, matches: range,
            calibFrom: document.getElementById('rcCalib').value.trim() || ev,
            maxOutstanding: Math.max(1, Math.min(12,
                Number(document.getElementById('rcOutstanding').value) || 4)),
            options: { perMatch: true },
        }, statusEl);
    };

    // The camera is named for the event by convention (calib/<event>.json), so the event
    // field is the camera. The machine picks the footage to take the plate from (and, for
    // a new event with no clip yet, fetches one first). rcCalibBtn, NOT rcCalib: that id
    // is the "calib from" input above, so the handler used to land on the input -- the
    // button did nothing, and clicking into the input posted a calibration request.
    document.getElementById('rcCalibBtn').onclick = async () => {
        rememberToken();
        const cam = document.getElementById('rcEvent').value.trim().toLowerCase();
        if (!cam) { statusEl.innerHTML = `<span style="color:#f87171;">An event key is required.</span>`; return; }
        const ok = await postJob(relay, agent.id, { type: 'calib', camera: cam, event: cam }, statusEl);
        if (ok === true) statusEl.innerHTML = `<span style="color:#22c55e;">Requested. When the machine has
            posted it (usually under a minute; a few more for a new event, whose first clip is
            fetched first), ${galleryEsc(cam)} appears under <b>Cameras</b> below with a
            <b>Calibrate</b> link. Any existing points load with it.</span>`;
    };

    document.getElementById('rcStop').onclick = async () => {
        rememberToken();
        if (!confirm(`Stop the auto-tracker on ${agent.id}?`)) return;
        await sendAgentCommand(relay, agent.id, 'stopped', {}, statusEl);
    };
}

// RESET A MATCH'S CURATION. Asks the home machine to put the match's ORIGINAL bundle back
// on the relay and retire every answer given since (rtrack.agent run_reset). Nothing is
// deleted there -- the corrections are kept under a .reset-<time> name -- and the
// published route stays until the match is curated again.
window.resetCuration = async (matchKey) => {
    const msg = document.getElementById('trkMsg');
    if (!confirm(`Reset curation for ${matchKey}?

`
        + `• The original bundle goes back on the relay, for a fresh pass.
`
        + `• Every answer given since -- the first round and all follow-ups -- is retired. `
        + `The files are kept on the home machine, not deleted.
`
        + `• The published route stays as it is until the match is curated again.`)) return;
    const relay = relayUrl();
    const agents = relayAgents(await _relayIndex(relay) || []);
    if (!agents.length) {
        msg.innerHTML = '<span style="color:#f87171;">No home machine has reported to the relay.</span>'; return;
    }
    if (!controlToken()) {
        msg.innerHTML = '<span style="color:#f87171;">Enter the control token in Relay Control (Relay tab) first.</span>'; return;
    }
    const savedId = localStorage.getItem(AGENT_ID_KEY) || '';
    const agent = agents.find(a => a.id === savedId) || agents[0];
    const ok = await postJob(relay, agent.id, { type: 'reset', event: matchKey.split('_')[0], match: matchKey }, msg);
    if (ok === true) msg.innerHTML = `<span style="color:#22c55e;">Reset requested for ${galleryEsc(matchKey)}. `
        + `Press Refresh in a minute: it should read "bundle waiting · re-curate".</span>`;
};

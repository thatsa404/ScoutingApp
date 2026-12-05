// Nexus live queuing: polls the Nexus relay and API, writes each match's queue status into
// state.nexusMatchCache (read by the schedule), updates the status bar, schedule badges and
// home banner, and runs the queuing-notification timer. Registers window.updateNexusStatusBar
// and window.toggleNexus; initNexusIntegration() is called from src/main.js at boot.

import { isNexusEnabled, getNexusUrl, fetchNexusLiveStatus } from '../../api/nexus.js';
import { db } from '../../core/db.js';
import { check1768QueueNotifications, fireNotif } from '../../core/notify.js';
import { state } from '../../core/state.js';
import { NEXUS_KEY } from '../../core/env.js';
import { updateScheduleCountdowns } from './schedule.js';
import { updateHomeBanner } from '../home/banner.js';

export let _nexusInterval       = null;

export let _nexusDirectInterval = null; // direct API polling — runs independently of relay toggle

export let _queueNotifInterval  = null; // periodic fallback for time-based queueing notifications

export let _nexusLastKey        = sessionStorage.getItem('nexusLastKey') || null; // "label|status" dedup key

export let _nexusStatusBarKey   = null; // db match key currently shown in the status bar

export async function maybeAutoActivateNexus() {
    if (isNexusEnabled()) return;
    const now = Math.floor(Date.now() / 1000);
    const matches = await db.matches.toArray();
    const hasFuture = matches.some(m => (m.predictedTime ?? 0) > now && (m.redScore ?? -1) < 0);
    if (!hasFuture) return;
    localStorage.setItem('nexusEnabled', 'true');
    updateNexusUI();
    startNexusPolling();
}

export function updateNexusUI() {
    const btn   = document.getElementById('nexusToggleBtn');
    const label = document.getElementById('nexusToggleLabel');
    if (!btn) return;
    const enabled = isNexusEnabled();
    const hasUrl  = !!getNexusUrl();
    const keyIn = document.getElementById('nexusEventKeyOverride');
    if (keyIn && !keyIn.value) keyIn.value = localStorage.getItem('nexusEventKeyOverride') || '';
    btn.style.opacity = (enabled && hasUrl) ? '1' : '0.45';
    if (label) label.textContent = (enabled && hasUrl) ? 'Connected' : hasUrl ? 'Off' : 'No URL';
}

export function _nexusStatusBadge(status) {
    if (!status) return '';
    const lc = status.toLowerCase();
    if (lc === 'now queuing') return `<span style="display:inline-block;padding:1px 5px;border-radius:3px;font-size:0.7em;font-weight:700;background:#14532d;color:#86efac;border:1px solid #16a34a;">NOW QUEUING</span>`;
    if (lc === 'on deck')     return `<span style="display:inline-block;padding:1px 5px;border-radius:3px;font-size:0.7em;font-weight:700;background:#431407;color:#fdba74;border:1px solid #c2410c;">ON DECK</span>`;
    if (lc === 'on field')    return `<span style="display:inline-block;padding:1px 5px;border-radius:3px;font-size:0.7em;font-weight:700;background:#164e63;color:#67e8f9;border:1px solid #0891b2;">ON FIELD</span>`;
    return '';
}

// Parse all Nexus event data, update predicted times + match status cache.
export async function applyNexusEventData(data) {
    if (!data?.matches) return;
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) return;

    const updates = [];
    const now = Math.floor(Date.now() / 1000);

    for (const nm of data.matches) {
        const label = (nm.label ?? '').trim();
        let dbKey = null;

        const qualMatch = label.match(/^qualification\s+(\d+)$/i);
        if (qualMatch) {
            dbKey = `${eventKey}_qm${qualMatch[1]}`;
        } else {
            const playoffMatch = label.match(/^playoff\s+(\d+)$/i);
            if (playoffMatch) dbKey = `${eventKey}_sf${playoffMatch[1]}m1`;
        }
        if (!dbKey) continue;

        const status = (nm.status ?? '').trim();
        const isQueuing = label === data.nowQueuing;
        state.nexusMatchCache[dbKey] = { status, isQueuing };

        // Nexus estimated time overrides predictedTime for unplayed matches.
        // Once TBA sets actualTime (post-match), that is treated as truth.
        const estMs = nm.times?.estimatedStartTime;
        if (estMs && estMs > 0) {
            const estSec = Math.floor(estMs / 1000);
            const dbMatch = await db.matches.get(dbKey);
            if (dbMatch && (dbMatch.redScore ?? -1) < 0 && !dbMatch.actualTime) {
                updates.push(db.matches.update(dbKey, { predictedTime: estSec }));
            }
        }
    }

    if (updates.length) await Promise.all(updates);

    updateNexusScheduleStatus();
    updateScheduleCountdowns();
    updateHomeBanner();
    if (document.getElementById('home-tab-live')?.style.display !== 'none') renderLiveEventHome();
    check1768QueueNotifications();
    await _clearScoredNexusStatusBar();
}

// Hide the status bar if the match it's showing has already been scored in TBA.
export async function _clearScoredNexusStatusBar() {
    if (!_nexusStatusBarKey) return;
    const m = await db.matches.get(_nexusStatusBarKey);
    if (m && (m.redScore ?? -1) >= 0) updateNexusStatusBar(null);
}

// Update status badges on unscored cells in the schedule table.
export function updateNexusScheduleStatus() {
    document.querySelectorAll('[data-unscored-key]').forEach(td => {
        const key = td.dataset.unscoredKey;
        const cached = state.nexusMatchCache[key];
        if (!cached?.status) return;
        const badge = _nexusStatusBadge(cached.status);
        if (!badge) return;
        // Replace or update the badge span, preserving the data-unscored-key attribute
        let span = td.querySelector('.nexus-match-badge');
        if (!span) {
            span = document.createElement('span');
            span.className = 'nexus-match-badge';
            span.style.display = 'block';
            td.innerHTML = '';
            td.appendChild(span);
        }
        span.innerHTML = badge;
    });
    document.querySelectorAll('.mobile-match-card[data-match-key]').forEach(card => {
        const cached = state.nexusMatchCache[card.dataset.matchKey];
        if (!cached?.status) return;
        const status = card.querySelector('.mobile-match-bottom .mobile-match-state');
        if (status) status.textContent = cached.status;
    });
}

export function startNexusPolling() {
    if (_nexusInterval) clearInterval(_nexusInterval);
    pollNexus();
    _nexusInterval = setInterval(pollNexus, 20_000);
}

export function stopNexusPolling() {
    if (_nexusInterval) { clearInterval(_nexusInterval); _nexusInterval = null; }
    updateNexusStatusBar(null);
}

// Polls a Cloudflare Worker relay (nexus-relay/worker.js) that receives
// POST webhooks from frc.nexus and stores the latest payload in KV.
export async function pollNexus() {
    // ── Relay worker (1768-focused, notifications only) ────────────────────────
    const url = getNexusUrl();
    if (!url) return;
    const now = Math.floor(Date.now() / 1000);
    const allMatches = await db.matches.toArray();
    const our1768 = allMatches.filter(m => m.red?.includes('1768') || m.blue?.includes('1768'));
    const soonUnplayed = our1768.length === 0 || our1768.some(m =>
        (m.redScore ?? -1) < 0 &&
        (m.predictedTime ?? 0) > now &&
        (m.predictedTime ?? 0) <= now + 3600
    );
    if (!soonUnplayed) return;
    try {
        const resp = await fetch(url, { cache: 'no-store' });
        if (resp.status === 204) return;
        if (!resp.ok) return;
        const data = await resp.json();
        handleNexusPayload(data);
    } catch { /* network error — silently ignore */ }
}

// Direct Nexus API polling — timing & status for all matches, independent of relay toggle.
export async function pollNexusDirect() {
    if (!NEXUS_KEY) return;
    const allMatches = await db.matches.toArray();
    if (!allMatches.some(m => (m.redScore ?? -1) < 0)) return;
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    if (!eventKey) return;
    const data = await fetchNexusLiveStatus(eventKey);
    if (data) await applyNexusEventData(data);
}

export function startNexusDirectPolling() {
    if (!NEXUS_KEY) return;
    if (_nexusDirectInterval) clearInterval(_nexusDirectInterval);
    pollNexusDirect();
    _nexusDirectInterval = setInterval(pollNexusDirect, 20_000);
    // 30s fallback for time-based queueing notifications (covers when neither Nexus
    // nor TBA sync has fired recently — e.g. auto-sync disabled, no NEXUS_KEY)
    if (_queueNotifInterval) clearInterval(_queueNotifInterval);
    _queueNotifInterval = setInterval(check1768QueueNotifications, 30_000);
}

export function handleNexusPayload(data) {
    const match = data?.match;
    if (!match) return;
    const label  = (match.label  ?? '').trim();
    const status = (match.status ?? '').trim();
    if (!label && !status) return;

    // Notify only on status change
    const key = `${label}|${status}`;
    if (key === _nexusLastKey) return;
    _nexusLastKey = key;
    sessionStorage.setItem('nexusLastKey', key);

    // Write relay data into nexusMatchCache so check1768QueueNotifications can read it
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    let dbKey = null;
    if (eventKey) {
        const qualM = label.match(/^qualification\s+(\d+)$/i);
        const playM = label.match(/^playoff\s+(\d+)$/i);
        dbKey = qualM ? `${eventKey}_qm${qualM[1]}`
              : playM ? `${eventKey}_sf${playM[1]}m1`
              : null;
        if (dbKey) state.nexusMatchCache[dbKey] = { ...(state.nexusMatchCache[dbKey] || {}), status };
    }

    updateNexusStatusBar({ label, status }, dbKey);

    check1768QueueNotifications();

    const lc = status.toLowerCase();
    if (lc.includes('result') || lc.includes('posted')) {
        fireNotif(`📡 Results — ${label}`, status, `nexus-${key}`);
    }
}

window.updateNexusStatusBar = function updateNexusStatusBar(data, matchKey) {
    const bar = document.getElementById('nexus-status-bar');
    if (!bar) return;
    if (!data) { bar.style.display = 'none'; _nexusStatusBarKey = null; return; }

    const { label, status } = data;
    const lc = status.toLowerCase();
    let bg = '#1a2332', border = '#334155', textColor = '#94a3b8';
    if (lc === 'on deck')                              { bg = '#431407'; border = '#c2410c'; textColor = '#fdba74'; }
    else if (lc === 'on field')                        { bg = '#14532d'; border = '#16a34a'; textColor = '#86efac'; }
    else if (lc.includes('result') || lc.includes('posted')) { bg = '#1e1b4b'; border = '#4f46e5'; textColor = '#a5b4fc'; }

    bar.style.cssText = `display:flex; background:${bg}; border-color:${border};`;
    const dotEl   = bar.querySelector('.nexus-dot');
    const labelEl = bar.querySelector('.nexus-label');
    if (dotEl)   dotEl.style.background = textColor;
    if (labelEl) { labelEl.style.color = textColor; labelEl.textContent = `${label} · ${status}`; }
    const dismissEl = bar.querySelector('.nexus-dismiss');
    if (dismissEl) dismissEl.style.color = textColor;

    _nexusStatusBarKey = matchKey || null;

    // Auto-clear after results are posted — no need to persist a terminal status
    if (lc.includes('result') || lc.includes('posted')) {
        setTimeout(() => updateNexusStatusBar(null), 20_000);
    }
}

window.toggleNexus = function () {
    if (!isNexusEnabled() && !getNexusUrl()) { alert('This build has no Nexus relay configured.'); return; }
    const nowEnabled = !isNexusEnabled();
    localStorage.setItem('nexusEnabled', String(nowEnabled));
    updateNexusUI();
    if (nowEnabled) startNexusPolling(); else stopNexusPolling();
};

export function initNexusIntegration() {
    updateNexusUI();
    if (isNexusEnabled() && getNexusUrl()) startNexusPolling();
    startNexusDirectPolling();
    // Always start the queueing-notification fallback timer, even without NEXUS_KEY
    if (!NEXUS_KEY) {
        if (_queueNotifInterval) clearInterval(_queueNotifInterval);
        _queueNotifInterval = setInterval(check1768QueueNotifications, 30_000);
    }
}

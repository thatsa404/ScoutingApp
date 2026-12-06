// Home: the next-own-match countdown banner and the Live event tab (match cards for the
// event in progress). Writes state._bannerMatchTime (also cleared by event/clear.js).
// Registers window.openNextOwnMatchPrep and window.renderLiveEventHome.

import { state } from '../../core/state.js';
import { db } from '../../core/db.js';
import { OWN_TEAM, mobileTeamChip } from '../../ui/team-chips.js';
import { escapeMobileText } from '../../core/format.js';
import { switchView } from '../shell.js';
import { viewMatchPrep } from '../schedule/match-prep.js';

let _bannerMatchNum  = null;

let _bannerAlliance  = null; // 'red' | 'blue'

export function updateBannerTick() {
    const textEl = document.getElementById('match-countdown-text');
    const banner = document.getElementById('match-countdown-banner');
    if (!textEl || !state._bannerMatchTime) return;

    const now = Math.floor(Date.now() / 1000);
    const remaining = state._bannerMatchTime - now;

    if (remaining < 0) {
        // Predicted time passed — clear and advance to the next future match
        state._bannerMatchTime = null;
        updateHomeBanner();
        return;
    }

    let countdown;
    if (remaining >= 3600) {
        const h = Math.floor(remaining / 3600);
        const m = Math.floor((remaining % 3600) / 60);
        countdown = `${h}h ${m}m`;
    } else {
        const m = Math.floor(remaining / 60);
        const s = String(remaining % 60).padStart(2, '0');
        countdown = m > 0 ? `${m}m ${s}s` : `${s}s`;
    }

    textEl.textContent = `QM ${_bannerMatchNum}  ·  ${countdown}`;
    banner.style.display = 'flex';
}

export async function updateHomeBanner() {
    const banner = document.getElementById('match-countdown-banner');
    const allianceEl = document.getElementById('match-countdown-alliance');
    if (!banner) return;

    const now = Math.floor(Date.now() / 1000);
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const matches = (await db.matches.orderBy('matchNumber').toArray())
        .filter(m => !eventKey || m.eventKey === eventKey);
    const active = matches.find(m =>
        (m.redScore ?? -1) < 0 && (m.red?.includes(OWN_TEAM) || m.blue?.includes(OWN_TEAM)) &&
        ['on field', 'on deck', 'now queuing'].includes(String(state.nexusMatchCache[m.key]?.status || '').toLowerCase())
    );
    const next = matches.find(m =>
        m.redScore <= -1 &&
        m.predictedTime &&
        m.predictedTime > now &&
        (m.red?.includes('1768') || m.blue?.includes('1768'))
    );

    const selected = active || next;
    if (!selected) {
        banner.style.display = 'none';
        state._bannerMatchTime = null;
        return;
    }

    _bannerMatchNum  = selected.matchNumber;
    state._bannerMatchTime = active ? null : selected.predictedTime;
    _bannerAlliance  = selected.red?.includes(OWN_TEAM) ? 'red' : 'blue';

    if (allianceEl) {
        allianceEl.textContent = _bannerAlliance === 'red' ? 'Red' : 'Blue';
        allianceEl.style.color      = _bannerAlliance === 'red' ? '#fca5a5' : '#93c5fd';
        allianceEl.style.background = _bannerAlliance === 'red' ? '#7f1d1d55' : '#1e3a5f55';
    }

    if (active) {
        document.getElementById('match-countdown-text').textContent = `QM ${_bannerMatchNum} · ${state.nexusMatchCache[selected.key]?.status}`;
        banner.style.display = 'flex';
    } else {
        updateBannerTick();
    }
}

window.openNextOwnMatchPrep = async function () {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const now = Math.floor(Date.now() / 1000);
    const matches = (await db.matches.orderBy('matchNumber').toArray())
        .filter(m => (!eventKey || m.eventKey === eventKey) && (m.red?.includes(OWN_TEAM) || m.blue?.includes(OWN_TEAM)))
        .sort((a, b) => a.matchNumber - b.matchNumber);
    const active = matches.find(m => (m.redScore ?? -1) < 0 && ['on field', 'on deck', 'now queuing'].includes(String(state.nexusMatchCache[m.key]?.status || '').toLowerCase()));
    const next = active || matches.find(m => (m.redScore ?? -1) < 0 && m.predictedTime && m.predictedTime > now)
        || matches.find(m => (m.redScore ?? -1) < 0);
    if (next) await viewMatchPrep(next.key);
    else switchView('scheduleView');
};

export function mobileAllianceMarkup(teams, alliance) {
    const label = alliance === 'red' ? 'RED' : 'BLUE';
    const color = alliance === 'red' ? '#fca5a5' : '#93c5fd';
    return `<div class="mobile-alliance-row"><span class="mobile-alliance-label" style="color:${color};">${label}</span>
        <div class="mobile-team-chips">${(teams || []).map(team => mobileTeamChip(team, alliance)).join('')}</div></div>`;
}

export function mobileLiveMatchCard(match, label, highlightOwn = false) {
    if (!match) return '';
    const key = encodeURIComponent(String(match.key));
    const hasScore = Number(match.redScore) >= 0 && Number(match.blueScore) >= 0;
    const status = state.nexusMatchCache[match.key]?.status || 'Upcoming';
    const summary = hasScore
        ? `<span class="mobile-match-score">${Number(match.redScore)} – ${Number(match.blueScore)}</span>`
        : `<span class="mobile-match-state">${escapeMobileText(status)}</span>`;
    return `<section class="live-match-card">
        <div class="mobile-match-topline" style="padding:0 0 8px;background:transparent;">
            <div><div class="live-event-eyebrow">${escapeMobileText(label)}</div><h3>QM ${Number(match.matchNumber)}</h3></div>
            ${match.predictedTime && !hasScore ? `<span class="mobile-match-time" data-predicted-time="${Number(match.predictedTime)}"></span>` : summary}
        </div>
        ${mobileAllianceMarkup(match.red, 'red')}
        ${mobileAllianceMarkup(match.blue, 'blue')}
        <div class="mobile-match-bottom">
            ${hasScore ? summary : `<span class="mobile-match-state">${highlightOwn ? 'Next match for 1768' : escapeMobileText(status)}</span>`}
            <button onclick="viewMatchPrep(decodeURIComponent('${key}'))">Match prep</button>
        </div>
    </section>`;
}

export async function renderLiveEventHome() {
    const content = document.getElementById('liveEventContent');
    if (!content) return;
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase() || '';
    const title = document.getElementById('liveEventTitle');
    const freshness = document.getElementById('liveScheduleFreshness');
    if (title) title.textContent = eventKey ? eventKey.toUpperCase() : 'No event selected';
    const eventSync = eventKey ? (localStorage.getItem(`lastSync_schedule_${eventKey}`) || localStorage.getItem(`lastSync_tbaMatches_${eventKey}`)) : null;
    if (freshness) freshness.textContent = eventSync ? `Schedule synced ${eventSync}` : 'Schedule sync time unavailable';

    if (!eventKey) {
        content.innerHTML = `<div class="live-empty-state">Select an event to see its schedule, the next 1768 match, and team details.</div>`;
        return;
    }

    const matches = (await db.matches.where('eventKey').equals(eventKey).toArray())
        .filter(match => !match.compLevel || match.compLevel === 'qm')
        .sort((a, b) => a.matchNumber - b.matchNumber);
    const now = Math.floor(Date.now() / 1000);
    const unplayed = match => Number(match.redScore ?? -1) < 0 || Number(match.blueScore ?? -1) < 0;
    const onField = matches.find(match =>
        unplayed(match) && String(state.nexusMatchCache[match.key]?.status || '').toLowerCase() === 'on field'
    );
    const ownMatches = matches.filter(match =>
        (match.red || []).map(String).includes(OWN_TEAM) || (match.blue || []).map(String).includes(OWN_TEAM)
    );
    const ownUnplayed = ownMatches.filter(unplayed);
    const nextOwn = ownUnplayed.find(match => Number(match.predictedTime) > now) || ownUnplayed[0] || null;
    const latestOwnResult = [...ownMatches].reverse().find(match => !unplayed(match)) || null;
    const totalPlayed = matches.filter(match => !unplayed(match)).length;

    if (!matches.length) {
        content.innerHTML = `<div class="live-empty-state">No matches are cached for ${escapeMobileText(eventKey)} yet. Open Event Setup and sync the schedule.</div>`;
        return;
    }

    const currentBlock = onField && onField.key !== nextOwn?.key
        ? mobileLiveMatchCard(onField, 'On field now') : '';
    const nextBlock = nextOwn
        ? mobileLiveMatchCard(nextOwn, 'Next for 1768', true)
        : `<div class="live-empty-state">1768 has no unplayed qualification matches in the cached schedule.</div>`;
    const latestBlock = latestOwnResult
        ? `<div class="live-latest-result"><strong>Latest 1768 result:</strong> QM ${Number(latestOwnResult.matchNumber)} · ${Number(latestOwnResult.redScore)}–${Number(latestOwnResult.blueScore)}
            <button class="secondary-action" style="margin-left:8px;min-height:38px;" onclick="viewMatchDetail('${encodeURIComponent(String(latestOwnResult.key))}')">Details</button></div>`
        : '';
    content.innerHTML = `${currentBlock}${nextBlock}<div class="live-latest-result">${totalPlayed} of ${matches.length} qualification matches have results.</div>${latestBlock}`;
}
window.renderLiveEventHome = renderLiveEventHome;

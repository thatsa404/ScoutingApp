// Schedule screen: the match table and mobile match cards (Nexus status badges, countdowns
// to upcoming matches), the focused-team filter and sub-tab switching, plus the Home Stream
// tab (renderStreamsTab). Reads state.nexusMatchCache. Registers window.displaySchedule,
// window.toggleScheduleFilter and window.switchScheduleTab, and owns the
// window.scheduleFilterActive flag.

import { escapeMobileText } from '../../core/format.js';
import { state } from '../../core/state.js';
import { mobileTeamChip } from '../../ui/team-chips.js';
import { db } from '../../core/db.js';
import { _nexusStatusBadge } from './nexus-live.js';
import { updateHomeBanner, renderLiveEventHome } from '../home/banner.js';
import { showWatchListStale } from '../watchlist/panel.js';
import { viewMatchDetail } from './match-detail.js';
import { renderBracketTab } from './bracket.js';

export function renderMobileScheduleCards(matches) {
    const host = document.getElementById('mobileScheduleCards');
    if (!host) return;
    if (!matches.length) {
        const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
        host.innerHTML = `<div class="mobile-empty-state"><strong>No schedule cached${eventKey ? ` for ${escapeMobileText(eventKey)}` : ''}.</strong>
            <div>Sync the event schedule to see matches and open team details.</div>
            <button onclick="syncSchedule()">Sync schedule</button></div>`;
        return;
    }

    const now = Math.floor(Date.now() / 1000);
    host.innerHTML = matches.map(match => {
        const key = encodeURIComponent(String(match.key));
        const teams = [...(match.red || []), ...(match.blue || [])].map(String);
        const played = Number(match.redScore) >= 0 && Number(match.blueScore) >= 0;
        const status = played
            ? 'Final'
            : (state.nexusMatchCache[match.key]?.status || (match.predictedTime && match.predictedTime < now ? 'Awaiting result' : 'Upcoming'));
        const time = !played && match.predictedTime
            ? `<span class="mobile-match-time" data-predicted-time="${Number(match.predictedTime)}"></span>`
            : `<span class="mobile-match-state">${escapeMobileText(status)}</span>`;
        const result = played
            ? `<span class="mobile-match-score">${Number(match.redScore)} – ${Number(match.blueScore)}</span>`
            : `<span class="mobile-match-state">${escapeMobileText(status)}</span>`;
        return `<article class="mobile-match-card${window.currentFocusedTeam && teams.includes(String(window.currentFocusedTeam)) ? ' is-focused' : ''}"
                    data-match-key="${escapeMobileText(String(match.key))}" data-teams="${teams.map(escapeMobileText).join(',')}">
            <div class="mobile-match-topline">
                <button class="mobile-match-open" onclick="viewMatchPrep(decodeURIComponent('${key}'))">QM ${Number(match.matchNumber)} · Match prep</button>
                ${time}
            </div>
            <div class="mobile-alliance-row">
                <span class="mobile-alliance-label" style="color:#fca5a5;">RED</span>
                <div class="mobile-team-chips">${(match.red || []).map(team => mobileTeamChip(team, 'red')).join('')}</div>
            </div>
            <div class="mobile-alliance-row">
                <span class="mobile-alliance-label" style="color:#93c5fd;">BLUE</span>
                <div class="mobile-team-chips">${(match.blue || []).map(team => mobileTeamChip(team, 'blue')).join('')}</div>
            </div>
            <div class="mobile-match-bottom">
                ${result}
                ${played ? `<button class="secondary-action" onclick="viewMatchDetail(decodeURIComponent('${key}'))">Score & video</button>` : `<button class="secondary-action" onclick="viewMatchPrep(decodeURIComponent('${key}'))">Prep</button>`}
            </div>
        </article>`;
    }).join('');
}

export async function displaySchedule() {
    const body = document.getElementById('scheduleBody');
    if (!body) return;

    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const matches = (await db.matches.orderBy('matchNumber').toArray())
        .filter(m => (!eventKey || m.eventKey === eventKey) && (!m.compLevel || m.compLevel === 'qm'));
    const isMobile = document.body.classList.contains('mobile-ui');
    const thead = document.querySelector('#scheduleTable thead');

    // Rebuild thead to match layout
    if (isMobile) {
        thead.innerHTML = `<tr>
            <th style="text-align:center;">Match</th>
            <th>1</th><th>2</th><th>3</th>
            <th style="text-align:center;min-width:3.2rem;">Score</th>
        </tr>`;
    } else {
        thead.innerHTML = `
            <tr>
                <th rowspan="2">Match</th>
                <th colspan="3" class="red-header">Red Alliance</th>
                <th colspan="3" class="blue-header">Blue Alliance</th>
                <th rowspan="2">Result</th>
            </tr>
            <tr>
                <th class="red-header">1</th><th class="red-header">2</th><th class="red-header">3</th>
                <th class="blue-header">1</th><th class="blue-header">2</th><th class="blue-header">3</th>
            </tr>`;
    }

    if (matches.length === 0) {
        body.innerHTML = `<tr><td colspan="${isMobile ? 5 : 8}" style="text-align:center; padding:20px;">No matches cached. Sync the schedule from Event Setup.</td></tr>`;
        renderMobileScheduleCards([]);
        return;
    }

    body.innerHTML = '';

    const teamCell = (team, cls) =>
        `<td class="${cls}" data-team="${team}" onclick="highlightTeam('${team}')" style="cursor:pointer;"><strong>${team}</strong></td>`;

    const nowTs = Math.floor(Date.now() / 1000);

    matches.forEach(m => {
        const redWon  = m.redScore > -1 && m.redScore > m.blueScore;
        const blueWon = m.redScore > -1 && m.blueScore > m.redScore;
        const hasVideo = m.videos && m.videos.length > 0;
        const matchPassed = m.redScore <= -1 && m.predictedTime && m.predictedTime < nowTs;
        const videoIcon = hasVideo
            ? `<svg style="width:12px;height:12px;vertical-align:middle;margin-left:4px;color:#f59e0b;flex-shrink:0;" viewBox="0 0 20 20" fill="currentColor"><circle cx="10" cy="10" r="10"/><polygon points="8,6 15,10 8,14" fill="#080d16"/></svg>`
            : '';

        if (isMobile) {
            const redRow  = document.createElement('tr');
            const blueRow = document.createElement('tr');
            redRow.dataset.matchStart = 'true';
            redRow.dataset.teams = [...m.red, ...m.blue].join(',');

            const redCells  = m.red.map(t  => teamCell(t,  'red-cell')).join('');
            const blueCells = m.blue.map(t => teamCell(t, 'blue-cell')).join('');

            const scoreCell = m.redScore > -1
                ? `<td rowspan="2" onclick="viewMatchDetail('${m.key}')"
                       style="cursor:pointer;border-left:2px solid #334155;vertical-align:middle;text-align:center;white-space:nowrap;padding:4px 8px;min-width:2.8rem;">
                       <div style="color:${redWon  ? '#4ade80' : '#94a3b8'};font-weight:${redWon  ? '800' : 'normal'};white-space:nowrap;">${m.redScore}</div>
                       <div style="color:#334155;font-size:0.65em;line-height:1.4;white-space:nowrap;">${hasVideo ? videoIcon : '—'}</div>
                       <div style="color:${blueWon ? '#4ade80' : '#94a3b8'};font-weight:${blueWon ? '800' : 'normal'};white-space:nowrap;">${m.blueScore}</div>
                   </td>`
                : matchPassed
                    ? `<td rowspan="2" onclick="viewMatchDetail('${m.key}')"
                           style="cursor:pointer;border-left:2px solid #334155;vertical-align:middle;text-align:center;white-space:nowrap;min-width:2.8rem;">⏩</td>`
                    : (() => {
                        const nb = _nexusStatusBadge(state.nexusMatchCache[m.key]?.status);
                        const inner = nb ? `<span class="nexus-match-badge" style="display:block;">${nb}</span>` : '—';
                        return `<td rowspan="2" data-unscored-key="${m.key}" data-unscored-time="${m.predictedTime}" style="color:#64748b;font-style:italic;border-left:2px solid #334155;vertical-align:middle;text-align:center;white-space:nowrap;min-width:2.8rem;">${inner}</td>`;
                    })();

            const mobileCountdown = m.redScore <= -1 && m.predictedTime
                ? `<div data-predicted-time="${m.predictedTime}" data-match-key="${m.key}" style="font-size:0.65em;color:#64748b;margin-top:2px;"></div>`
                : '';
            redRow.innerHTML = `
                <td class="match-number" rowspan="2" onclick="viewMatchPrep('${m.key}')"
                    style="cursor:pointer;text-decoration:underline;color:#3b82f6;vertical-align:middle;text-align:center;white-space:nowrap;padding:4px 6px;">
                    QM ${m.matchNumber}${mobileCountdown}
                </td>
                ${redCells}${scoreCell}`;
            blueRow.innerHTML = blueCells;

            body.appendChild(redRow);
            body.appendChild(blueRow);
        } else {
            const row = document.createElement('tr');
            row.dataset.matchStart = 'true';
            row.dataset.teams = [...m.red, ...m.blue].join(',');
            const redCells  = m.red.map(t  => teamCell(t,  'red-cell')).join('');
            const blueCells = m.blue.map(t => teamCell(t, 'blue-cell')).join('');
            const resultCell = m.redScore > -1
                ? `<td onclick="viewMatchDetail('${m.key}')" style="cursor:pointer;border-left:2px solid #334155;white-space:nowrap;">
                       <span style="color:${redWon  ? '#4ade80' : '#94a3b8'};font-weight:${redWon  ? 'bold' : 'normal'}">${m.redScore}</span>
                       <span style="color:#475569;"> – </span>
                       <span style="color:${blueWon ? '#4ade80' : '#94a3b8'};font-weight:${blueWon ? 'bold' : 'normal'}">${m.blueScore}</span>
                       ${videoIcon}
                   </td>`
                : matchPassed
                    ? `<td onclick="viewMatchDetail('${m.key}')" style="cursor:pointer;border-left:2px solid #334155;text-align:center;color:#64748b;">⏩</td>`
                    : (() => {
                        const nb = _nexusStatusBadge(state.nexusMatchCache[m.key]?.status);
                        const inner = nb ? `<span class="nexus-match-badge" style="display:block;">${nb}</span>` : 'Upcoming';
                        return `<td data-unscored-key="${m.key}" data-unscored-time="${m.predictedTime}" style="color:#64748b;font-style:italic;border-left:2px solid #334155;">${inner}</td>`;
                    })();
            const desktopCountdown = m.redScore <= -1 && m.predictedTime
                ? `<div data-predicted-time="${m.predictedTime}" data-match-key="${m.key}" style="font-size:0.65em;color:#64748b;margin-top:2px;"></div>`
                : '';
            row.innerHTML = `
                <td class="match-number" onclick="viewMatchPrep('${m.key}')"
                    style="cursor:pointer;text-decoration:underline;color:#3b82f6;">QM ${m.matchNumber}${desktopCountdown}</td>
                ${redCells}${blueCells}${resultCell}`;
            body.appendChild(row);
        }
    });
    renderMobileScheduleCards(matches);
    applyScheduleFilter();
    clearInterval(_scheduleCountdownInterval);
    updateScheduleCountdowns();
    _scheduleCountdownInterval = setInterval(updateScheduleCountdowns, 1_000);
    updateHomeBanner();
    if (document.getElementById('home-tab-live')?.style.display !== 'none') renderLiveEventHome();
}
window.displaySchedule = displaySchedule;

let _scheduleCountdownInterval = null;

export function updateScheduleCountdowns() {
    const now = Math.floor(Date.now() / 1000);
    document.querySelectorAll('[data-predicted-time]').forEach(el => {
        const predicted = parseInt(el.dataset.predictedTime, 10);
        const remaining = predicted - now;
        if (remaining < 0) {
            el.textContent = '';
        } else if (remaining >= 3600) {
            const t = new Date(predicted * 1000);
            el.textContent = '~' + t.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        } else if (remaining >= 300) {
            el.textContent = `${Math.floor(remaining / 60)}m`;
        } else {
            const m = Math.floor(remaining / 60);
            const s = String(remaining % 60).padStart(2, '0');
            el.textContent = m > 0 ? `${m}m ${s}s` : `${s}s`;
        }
    });
    // Flip "Upcoming / —" cells to ⏩ once their predicted time passes
    document.querySelectorAll('[data-unscored-key]').forEach(td => {
        const t = parseInt(td.dataset.unscoredTime, 10);
        if (t && t < now) {
            const key = td.dataset.unscoredKey;
            td.removeAttribute('data-unscored-key');
            td.removeAttribute('data-unscored-time');
            td.style.cssText += ';cursor:pointer;text-align:center;color:#64748b;font-style:normal;';
            td.textContent = '⏩';
            td.onclick = () => viewMatchDetail(key);
        }
    });
}

window.scheduleFilterActive = false;

export function applyScheduleFilter() {
    const active = window.scheduleFilterActive && window.currentFocusedTeam;
    const team = window.currentFocusedTeam;
    const isMobile = document.body.classList.contains('mobile-ui');

    // Remove any existing gap rows before re-evaluating
    document.querySelectorAll('#scheduleBody tr.schedule-gap').forEach(r => r.remove());

    document.querySelectorAll('#scheduleBody tr[data-teams]').forEach(row => {
        const teams = (row.dataset.teams || '').split(',');
        const show = !active || teams.includes(team);
        row.style.display = show ? '' : 'none';
        if (isMobile) {
            const next = row.nextElementSibling;
            if (next && !next.dataset.teams) next.style.display = show ? '' : 'none';
        }
    });

    document.querySelectorAll('.mobile-match-card[data-teams]').forEach(card => {
        const teams = (card.dataset.teams || '').split(',');
        card.style.display = !active || teams.includes(team) ? '' : 'none';
    });

    if (!active) return;

    // Insert gap indicator rows between visible match groups
    const allMainRows = [...document.querySelectorAll('#scheduleBody tr[data-teams]')];
    const visibleRows = allMainRows.filter(r => r.style.display !== 'none');
    const cols = isMobile ? 5 : 8;

    visibleRows.forEach((row, i) => {
        if (i === 0) return;
        const prevVisible = visibleRows[i - 1];

        // Walk from after the previous visible match to count hidden matches in between
        // On mobile each visible match has a trailing blue row, so skip it first
        let cursor = isMobile
            ? prevVisible.nextElementSibling?.nextElementSibling
            : prevVisible.nextElementSibling;

        let hiddenCount = 0;
        while (cursor && cursor !== row) {
            if (cursor.dataset.teams) hiddenCount++;
            cursor = cursor.nextElementSibling;
        }

        if (hiddenCount > 0) {
            const gapRow = document.createElement('tr');
            gapRow.className = 'schedule-gap';
            gapRow.innerHTML = `<td colspan="${cols}">· · · ${hiddenCount} match${hiddenCount !== 1 ? 'es' : ''} not shown · · ·</td>`;
            row.parentNode.insertBefore(gapRow, row);
        }
    });
}

window.toggleScheduleFilter = function () {
    window.scheduleFilterActive = !window.scheduleFilterActive;
    document.getElementById('scheduleFilterBtn')?.classList.toggle('active', window.scheduleFilterActive);
    applyScheduleFilter();
};

window.switchScheduleTab = function (tab) {
    ['matches', 'watchlist', 'bracket'].forEach(t => {
        document.getElementById(`schedule-sub-${t}`).style.display = t === tab ? '' : 'none';
    });
    document.querySelectorAll('#scheduleTabs .detail-tab-btn').forEach((btn, i) => {
        btn.classList.toggle('active', ['matches', 'watchlist', 'bracket'][i] === tab);
    });
    if (tab === 'watchlist' && state.watchListDirty) showWatchListStale();
    if (tab === 'bracket')  renderBracketTab();
};

export function renderStreamsTab() {
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const container = document.getElementById('home-tab-stream');
    if (!container) return;

    let webcasts = [];
    try { webcasts = JSON.parse(localStorage.getItem(`webcasts_${eventKey}`) || '[]'); } catch {}

    if (!eventKey || webcasts.length === 0) {
        container.innerHTML = `<p style="color:#64748b;font-style:italic;text-align:center;margin-top:32px;">No streams found. Sync Schedule to check for webcasts.</p>`;
        return;
    }

    container.innerHTML = webcasts.map((w, i) => {
        const thumbId = `stream-thumb-${i}`;
        const dateLabel = w.date ? `<div style="color:#94a3b8;font-size:0.8em;margin-bottom:6px;">${w.date}</div>` : '';
        return `<div style="margin-bottom:24px;">
            ${dateLabel}
            <div id="${thumbId}" onclick="loadYTEmbed('${w.channel}','${thumbId}')"
                style="position:relative;cursor:pointer;border-radius:8px;overflow:hidden;background:#000;max-width:640px;">
                <img src="https://img.youtube.com/vi/${w.channel}/hqdefault.jpg"
                    style="width:100%;display:block;opacity:0.85;"
                    onerror="this.style.display='none'" loading="lazy">
                <div style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;">
                    <div style="width:64px;height:44px;background:rgba(255,0,0,0.85);border-radius:10px;display:flex;align-items:center;justify-content:center;">
                        <div style="border-style:solid;border-width:10px 0 10px 20px;border-color:transparent transparent transparent #fff;margin-left:4px;"></div>
                    </div>
                </div>
            </div>
        </div>`;
    }).join('');
}

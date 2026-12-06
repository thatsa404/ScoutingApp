// Schedule > Bracket sub-tab: the playoff bracket (visual or list mode) built from TBA
// matches and marked up with Nexus queuing status when available. Registers
// window.renderBracketTab, window.setBracketMode and window.saveNexusEventKeyOverride.

import { getNexusEventKey, fetchNexusLiveStatus } from '../../api/nexus.js';
import { db } from '../../core/db.js';
import { NEXUS_KEY } from '../../core/env.js';

window.saveNexusEventKeyOverride = function () {
    const val = document.getElementById('nexusEventKeyOverride')?.value.trim().toLowerCase() || '';
    if (val) localStorage.setItem('nexusEventKeyOverride', val);
    else localStorage.removeItem('nexusEventKeyOverride');
};

let _bracketMode = localStorage.getItem('bracketMode') || 'bracket';

window.setBracketMode = function (mode) {
    _bracketMode = mode;
    localStorage.setItem('bracketMode', mode);
    document.getElementById('bracketViewBtn')?.classList.toggle('active', mode === 'bracket');
    document.getElementById('bracketListBtn')?.classList.toggle('active', mode === 'list');
    window.renderBracketTab();
};

export async function renderBracketTab() {
    const container = document.getElementById('bracket-content');
    if (!container) return;

    // Sync override input state
    const savedOverride = localStorage.getItem('nexusEventKeyOverride') || '';
    const overrideInput = document.getElementById('nexusEventKeyOverride');
    if (overrideInput && !overrideInput.value && savedOverride) overrideInput.value = savedOverride;

    // Sync mode buttons
    document.getElementById('bracketViewBtn')?.classList.toggle('active', _bracketMode === 'bracket');
    document.getElementById('bracketListBtn')?.classList.toggle('active', _bracketMode === 'list');

    const tbaKey   = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const nexusKey = getNexusEventKey();

    if (!tbaKey) {
        container.innerHTML = `<p style="color:#64748b;font-style:italic;text-align:center;margin-top:32px;">No event selected.</p>`;
        return;
    }

    container.innerHTML = `<p style="color:#64748b;text-align:center;margin-top:32px;">Loading…</p>`;

    const tbaMatches = await db.matches.toArray();

    // Convert a TBA match key to bracket match number (1-15).
    // 2023+ double-elim: sf{N}m1 → N (set_number = bracket match), f1m1 → 14, f1m2 → 15
    // Also supports p{N} canonical format used by some TBA responses.
    function _tbaKeyToBracketNum(key) {
        const suffix = key?.replace(`${tbaKey}_`, '');
        if (!suffix) return null;
        if (suffix.startsWith('p')) { const n = parseInt(suffix.slice(1)); return isNaN(n) ? null : n; }
        const sf = suffix.match(/^sf(\d+)m\d+$/);
        if (sf) return parseInt(sf[1]);
        const f = suffix.match(/^f\d+m(\d+)$/);
        if (f) return 13 + parseInt(f[1]);
        return null;
    }

    // Build TBA score lookup: bracket match number → match record
    const tbaScoreMap = {};
    for (const m of tbaMatches) {
        const n = _tbaKeyToBracketNum(m.key);
        if (n != null) tbaScoreMap[n] = m;
    }

    // Try Nexus
    let nexusData = null;
    if (NEXUS_KEY) nexusData = await fetchNexusLiveStatus(nexusKey);

    // Build unified match list from Nexus (with TBA score enrichment) or pure TBA
    let matchEntries = []; // { n, label, redTeams, blueTeams, status, redScore, blueScore, isQueuing, isDone }
    let nowQueuing = null;
    let dataSource = 'tba';

    if (nexusData) {
        dataSource = 'nexus';
        nowQueuing = nexusData.nowQueuing || null;
        const nexusPlayoff = (nexusData.matches || []).filter(m => /^playoff\s*\d+/i.test(m.label || ''));
        for (const m of nexusPlayoff) {
            const n = parseInt((m.label || '').match(/\d+/)?.[0] || '0');
            const tba = tbaScoreMap[n] ?? null;
            // Use TBA compLevel when available (reliable for non-standard brackets);
            // fall back to n >= 14 only when TBA hasn't synced this match yet.
            const isFinals = tba ? tba.compLevel === 'f' : n >= 14;
            matchEntries.push({
                n, label: m.label,
                redTeams:  m.redTeams  || [],
                blueTeams: m.blueTeams || [],
                status: m.status || '',
                redScore:  tba?.redScore  ?? null,
                blueScore: tba?.blueScore ?? null,
                isQueuing: m.label === nowQueuing,
                isDone: /complet|result/i.test(m.status || ''),
                isFinals,
            });
        }
    }

    // Fall through to TBA-only if Nexus failed or returned no playoff matches
    if (!matchEntries.length) {
        dataSource = 'tba';
        const sfM = tbaMatches.filter(m => m.compLevel === 'sf' && (m.setNumber ?? 0) > 0);
        const fM  = tbaMatches.filter(m => m.compLevel === 'f');
        // Finals are numbered after the last bracket match, not hardcoded at 13+
        const maxSfN = sfM.length ? Math.max(...sfM.map(m => m.setNumber)) : 13;
        for (const m of [...sfM, ...fM]) {
            const n = m.compLevel === 'f'
                ? maxSfN + (m.matchNumber ?? 1)
                : (m.setNumber ?? _tbaKeyToBracketNum(m.key));
            if (n == null) continue;
            matchEntries.push({
                n, label: `Playoff ${n}`,
                redTeams:  (m.red  || []).map(t => String(t).replace(/^frc/i,'')),
                blueTeams: (m.blue || []).map(t => String(t).replace(/^frc/i,'')),
                status: (m.redScore ?? -1) >= 0 ? 'Completed' : '',
                redScore:  m.redScore  ?? null,
                blueScore: m.blueScore ?? null,
                isQueuing: false,
                isDone: (m.redScore ?? -1) >= 0,
                isFinals: m.compLevel === 'f',
            });
        }
    }

    if (!matchEntries.length) {
        const nexusMsg = !NEXUS_KEY
            ? `No Nexus API key — configure <code>VITE_NEXUS_KEY</code>.`
            : nexusData
                ? `No playoff matches from Nexus yet.`
                : `Nexus unreachable (check key / network).`;
        container.innerHTML = `
            <div style="text-align:center;margin-top:32px;color:#64748b;">
                <p>${nexusMsg}</p>
                <p style="font-size:0.85em;margin-top:6px;">No TBA playoff matches synced either. Sync TBA Matches once playoffs begin.</p>
            </div>`;
        return;
    }

    matchEntries.sort((a, b) => a.n - b.n);
    const matchMap = Object.fromEntries(matchEntries.map(e => [e.n, e]));

    // Standard double-elim: 13 bracket + up to 3 finals = max 16 total.
    // F3 only exists after F1+F2 are both played (split), so if 16 are listed, at least 15 must be played.
    // Anything beyond that is a non-standard bracket.
    const playedCount = matchEntries.filter(e => e.isDone).length;
    const isNonStandard = matchEntries.length > 16 || (matchEntries.length === 16 && playedCount < 15);
    const bracketViewBtn = document.getElementById('bracketViewBtn');
    const bracketListBtn = document.getElementById('bracketListBtn');
    if (bracketViewBtn) bracketViewBtn.style.display = isNonStandard ? 'none' : '';
    if (bracketListBtn) bracketListBtn.style.display = isNonStandard ? 'none' : '';

    const nexusKeyNote = dataSource === 'nexus' && nexusKey !== tbaKey ? ` · Nexus key: ${nexusKey}` : '';

    const effectiveMode = isNonStandard ? 'list' : _bracketMode;

    if (nowQueuing) {
        container.innerHTML = `<div style="background:#14532d;border:1px solid #16a34a;border-radius:6px;padding:7px 12px;margin-bottom:12px;color:#86efac;font-size:0.88em;">Now queuing: <strong>${nowQueuing}</strong></div>`;
    } else {
        container.innerHTML = '';
    }

    if (effectiveMode === 'list') {
        _renderBracketList(container, matchEntries, nowQueuing, nexusKeyNote, dataSource, isNonStandard);
    } else {
        _renderBracketVisual(container, matchMap, nowQueuing, nexusKeyNote, dataSource);
    }
}
window.renderBracketTab = renderBracketTab;

export function _renderBracketList(container, entries, nowQueuing, nexusKeyNote, dataSource, isNonStandard) {
    const ROUND_LABEL = {
        1:'Upper R1', 2:'Upper R1', 3:'Upper R1', 4:'Upper R1',
        5:'Lower R2', 6:'Lower R2', 7:'Upper R2', 8:'Upper R2',
        9:'Lower R3', 10:'Lower R3', 11:'Upper Final', 12:'Lower R4',
        13:'Lower Final',
    };

    const isMobile = document.body.classList.contains('mobile-ui');

    const maxNonFinalsN = entries.filter(e => !e.isFinals).reduce((acc, e) => Math.max(acc, e.n), 0);
    const matchLabel = e => e.isFinals ? `F${e.n - maxNonFinalsN}` : `M${e.n}`;

    const maxTeams = Math.max(3, ...entries.flatMap(e => [(e.redTeams||[]).length, (e.blueTeams||[]).length]));

    const teamCell = (team, cls, shrink) => {
        const t = String(team).replace(/^frc/i, '');
        const sz = shrink ? 'font-size:0.8em;padding:2px 3px;' : '';
        return `<td class="${cls}" onclick="highlightTeam('${t}')" style="cursor:pointer;${sz}"><strong>${t}</strong></td>`;
    };

    const allianceCells = (teams, cls, shrink) => {
        const cells = teams.map(t => teamCell(t, cls, shrink));
        for (let i = teams.length; i < maxTeams; i++) cells.push(`<td class="${cls}"></td>`);
        return cells.join('');
    };

    const nonStandardNote = isNonStandard
        ? `<div style="background:#1e1b4b;border:1px solid #4338ca;border-radius:5px;padding:7px 11px;margin-bottom:10px;font-size:0.82em;color:#a5b4fc;">Non-standard bracket — visual view unavailable.</div>`
        : '';

    let html = `${nonStandardNote}<div style="font-size:0.78em;color:#475569;margin-bottom:10px;">Source: ${dataSource === 'nexus' ? 'Nexus' : 'TBA'}${nexusKeyNote}</div>`;

    const colSpan = isMobile ? maxTeams + 2 : maxTeams * 2 + 2;
    const numCols = Array.from({length: maxTeams}, (_, i) => i + 1);
    if (isMobile) {
        html += `<table style="width:100%;border-collapse:collapse;">
            <thead><tr>
                <th style="text-align:center;">Match</th>
                ${numCols.map(i => `<th>${i}</th>`).join('')}
                <th style="text-align:center;min-width:3.2rem;">Score</th>
            </tr></thead><tbody>`;
    } else {
        html += `<table style="width:100%;border-collapse:collapse;">
            <thead>
            <tr>
                <th rowspan="2">Match</th>
                <th colspan="${maxTeams}" class="red-header">Red Alliance</th>
                <th colspan="${maxTeams}" class="blue-header">Blue Alliance</th>
                <th rowspan="2">Result</th>
            </tr><tr>
                ${numCols.map(i => `<th class="red-header">${i}</th>`).join('')}
                ${numCols.map(i => `<th class="blue-header">${i}</th>`).join('')}
            </tr>
            </thead><tbody>`;
    }

    let lastRound = null;
    for (const e of entries) {
        const rLabel = isNonStandard ? null
            : (e.isFinals || e.n > 13) ? 'Finals'
            : (ROUND_LABEL[e.n] || `Playoff ${e.n}`);
        if (rLabel !== null && rLabel !== lastRound) {
            html += `<tr><td colspan="${colSpan}" style="font-size:0.72em;font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:#475569;padding:10px 4px 4px;border-bottom:1px solid #1e293b;">${rLabel}</td></tr>`;
            lastRound = rLabel;
        }

        const lbl = matchLabel(e);
        const { redTeams, blueTeams, redScore, blueScore, isQueuing, isDone } = e;
        const red  = redTeams  || [];
        const blue = blueTeams || [];
        const redWon  = redScore != null && blueScore != null && redScore  > blueScore;
        const blueWon = redScore != null && blueScore != null && blueScore > redScore;
        const scored  = redScore != null && redScore >= 0;
        const shrink  = Math.max(red.length, blue.length) > 3;

        const queuingBadge = isQueuing
            ? `<span style="background:#14532d;color:#86efac;border-radius:3px;padding:1px 4px;font-size:0.65em;font-weight:700;margin-left:4px;">▶</span>`
            : '';

        const redCells  = allianceCells(red,  'red-cell',  shrink);
        const blueCells = allianceCells(blue, 'blue-cell', shrink);

        if (isMobile) {
            const scoreCell = scored
                ? `<td rowspan="2" style="border-left:2px solid #334155;vertical-align:middle;text-align:center;white-space:nowrap;padding:4px 8px;">
                       <div style="color:${redWon?'#4ade80':'#94a3b8'};font-weight:${redWon?'800':'normal'}">${redScore}</div>
                       <div style="color:#334155;font-size:0.65em;">·</div>
                       <div style="color:${blueWon?'#4ade80':'#94a3b8'};font-weight:${blueWon?'800':'normal'}">${blueScore}</div>
                   </td>`
                : `<td rowspan="2" style="color:#64748b;font-style:italic;border-left:2px solid #334155;vertical-align:middle;text-align:center;">—</td>`;
            html += `<tr>
                <td class="match-number" rowspan="2" style="color:#3b82f6;font-weight:700;vertical-align:middle;text-align:center;white-space:nowrap;padding:4px 6px;">${lbl}${queuingBadge}</td>
                ${redCells}${scoreCell}
            </tr><tr>${blueCells}</tr>`;
        } else {
            const resultCell = scored
                ? `<td style="border-left:2px solid #334155;white-space:nowrap;">
                       <span style="color:${redWon?'#4ade80':'#94a3b8'};font-weight:${redWon?'bold':'normal'}">${redScore}</span>
                       <span style="color:#475569;"> – </span>
                       <span style="color:${blueWon?'#4ade80':'#94a3b8'};font-weight:${blueWon?'bold':'normal'}">${blueScore}</span>
                   </td>`
                : `<td style="color:#64748b;font-style:italic;border-left:2px solid #334155;">Upcoming</td>`;
            html += `<tr>
                <td class="match-number" style="color:#3b82f6;font-weight:700;white-space:nowrap;">${lbl}${queuingBadge}</td>
                ${redCells}${blueCells}${resultCell}
            </tr>`;
        }
    }

    html += `</tbody></table>`;
    container.insertAdjacentHTML('beforeend', html);
}

export function _renderBracketVisual(container, matchMap, nowQueuing, nexusKeyNote, dataSource) {
    // 6 columns: R1, R2, R3, R4, R5, Finals
    const COL_HEADERS = ['Round 1', 'Round 2', 'Round 3', 'Round 4', 'Round 5', 'Finals'];
    // Each column lists match numbers in top-to-bottom display order
    // Upper bracket on top, lower bracket below, with spacing
    const COLS = [
        [1, 2, null, 3, 4],                    // R1: M1,M2 | gap | M3,M4
        [7, 5, null, null, 8, 6],              // R2: M7(upper),M5(lower) | gap | M8(upper),M6(lower)
        [11, null, 9, 10],                      // R3: M11(upper final) | gap | M9,M10(lower)
        [null, 12],                             // R4: gap(upper) | M12(lower R4)
        [null, null, 13],                       // R5: M13
        [null, 14, 15],                         // Finals
    ];

    let html = `<div style="font-size:0.78em;color:#475569;margin-bottom:10px;">Source: ${dataSource === 'nexus' ? 'Nexus' : 'TBA'}${nexusKeyNote}</div><div class="bracket-view">`;

    for (let ci = 0; ci < COLS.length; ci++) {
        const col = COLS[ci];
        html += `<div class="bracket-col">
            <div class="bracket-col-header">${COL_HEADERS[ci]}</div>`;

        for (const mn of col) {
            if (mn === null) {
                html += `<div class="bracket-slot spacer"></div>`;
            } else {
                const e = matchMap[mn] ?? null;
                html += `<div class="bracket-slot">${_bracketCard(e, nowQueuing, 'visual', `Playoff ${mn}`)}</div>`;
            }
        }
        html += `</div>`;

        // Connector column between rounds (not after last)
        if (ci < COLS.length - 1) {
            html += `<div style="display:flex;flex-direction:column;width:16px;flex:0 0 16px;padding-top:38px;">`;
            // Draw bracket arms aligned with the pairs that feed into the next column
            // Upper bracket arms
            if (ci === 0) {
                // M1+M2 feed M7, M3+M4 feed M8
                html += `<div style="flex:2;border-right:1px solid #334155;border-bottom:1px solid #334155;"></div>
                          <div style="flex:2;border-right:1px solid #334155;border-top:1px solid #334155;"></div>
                          <div style="flex:1;"></div>
                          <div style="flex:2;border-right:1px solid #334155;border-bottom:1px solid #334155;"></div>
                          <div style="flex:2;border-right:1px solid #334155;border-top:1px solid #334155;"></div>`;
            } else {
                html += `<div style="flex:1;"></div>`;
            }
            html += `</div>`;
        }
    }

    html += `</div>`;
    container.insertAdjacentHTML('beforeend', html);
}

export function _bracketCard(e, nowQueuing, mode, fallbackLabel) {
    if (!e) {
        // Placeholder for unplayed/unknown match
        const lbl = fallbackLabel || 'TBD';
        return mode === 'visual'
            ? `<div class="bracket-card"><div class="bracket-card-label">${lbl}</div>
               <div class="bracket-alliance red bracket-tbd">Red TBD</div>
               <div class="bracket-alliance blue bracket-tbd">Blue TBD</div></div>`
            : '';
    }
    const { label, redTeams, blueTeams, redScore, blueScore, isQueuing, isDone, status } = e;
    const redWon  = redScore  != null && blueScore != null && redScore  > blueScore;
    const blueWon = redScore  != null && blueScore != null && blueScore > redScore;

    const teamList = (teams) => teams.length
        ? teams.map(t => `<span onclick="highlightTeam('${t}')" style="cursor:pointer;text-decoration:underline dotted;">${t}</span>`).join(' ')
        : '<span class="bracket-tbd">TBD</span>';

    const scoreEl = (score) => score != null ? `<span class="bracket-score">${score}</span>` : '';
    const redClass  = `bracket-alliance red${redWon?' winner':isDone?' loser':''}`;
    const blueClass = `bracket-alliance blue${blueWon?' winner':isDone?' loser':''}`;

    if (mode === 'visual') {
        const cardClass = `bracket-card${isQueuing?' queuing':isDone?' done':''}`;
        return `<div class="${cardClass}">
            <div class="bracket-card-label">${label}${isQueuing ? ' <span style="color:#86efac;font-size:0.85em;">▶</span>' : ''}</div>
            <div class="${redClass}">${teamList(redTeams)}${scoreEl(redScore)}</div>
            <div class="${blueClass}">${teamList(blueTeams)}${scoreEl(blueScore)}</div>
        </div>`;
    }
    // list mode card
    const badge = isQueuing
        ? `<span style="background:#14532d;color:#86efac;border-radius:3px;padding:1px 5px;font-size:0.7em;font-weight:700;margin-left:6px;">QUEUING</span>`
        : isDone ? `<span style="background:#1e1b4b;color:#a5b4fc;border-radius:3px;padding:1px 5px;font-size:0.7em;margin-left:6px;">Done</span>`
        : status ? `<span style="background:#1e293b;color:#94a3b8;border-radius:3px;padding:1px 5px;font-size:0.7em;margin-left:6px;">${status}</span>` : '';
    return `<div style="background:#0f172a;border:1px solid ${isQueuing?'#16a34a':'#1e293b'};border-radius:5px;padding:9px 11px;margin-bottom:7px;max-width:320px;">
        <div style="font-size:0.78em;font-weight:700;color:#64748b;margin-bottom:5px;">${label}${badge}</div>
        <div class="${redClass}" style="margin-bottom:3px;">${teamList(redTeams)}${scoreEl(redScore)}</div>
        <div class="${blueClass}">${teamList(blueTeams)}${scoreEl(blueScore)}</div>
    </div>`;
}

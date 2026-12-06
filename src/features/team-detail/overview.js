// Team detail Overview tab: the EPA / OPR / scouting stat table with tier badges, the team's
// notes, and its robot photo (from TBA media, cached offline as base64).
// Registers no window handlers.

import { db } from '../../core/db.js';
import { epaRankTier, tierBadge } from '../../ui/team-chips.js';
import { renderNoteSection } from '../scouting/notes.js';
import { getTeamIgnoredKeys } from '../../analytics/ignored.js';
import { computeLocalOPR } from '../../analytics/opr.js';
import { processScoutingData } from '../../../games/registry.js';
import { getScoutingColumnOverrides } from '../../api/sheets.js';
import { deduplicateTeamRows, refilteredFusedStats } from '../scouting/fusion.js';
import { fetchTBA } from '../../api/tba.js';
import { isLocalEpaEnabled, teamHasSbEventData, localEpaBadge } from '../event/local-epa.js';
import { openLightbox } from '../schedule/match-detail.js';

export const PHOTO_STYLE = 'width:220px; min-width:220px; height:auto; max-height:320px; object-fit:contain; border-radius:8px; border:1px solid #334155; background:#0f172a; display:block;';

export async function renderOverview(team, tbaTeam) {
    const el = document.getElementById('overviewContent');
    if (!el) return;

    const fmt = (v, d = 1) => (v != null && v !== '—') ? parseFloat(v).toFixed(d) : '—';
    const analysis = team.analysis || {};
    const ceilStr = fmt(analysis.ceiling);
    const lb = analysis.lowerBound, ub = analysis.upperBound;
    const ciStr = (lb != null && lb !== '—' && ub != null && ub !== '—') ? `${lb} – ${ub}` : null;

    // Compute effective OPR (mirrors displayTBATeams logic)
    let effOPRVal = tbaTeam?.opr ?? null;
    let oprSuffix = '';
    // Load all data needed for tier ranking, OPR recomputation, and scouting ignore filtering
    const [allTeamsForOvTier, allTBAForOvTier, allMatches] = await Promise.all([
        db.teams.toArray(), db.tbaTeams.toArray(), db.matches.toArray(),
    ]);
    const tbaOvMap = Object.fromEntries(allTBAForOvTier.map(t => [t.teamNumber, t]));

    if (tbaTeam) {
        const globalIgnored = new Set(allMatches.filter(m => m.globallyIgnored).map(m => m.key));
        const indivKeys = getTeamIgnoredKeys(tbaTeam);
        if (indivKeys.some(k => !globalIgnored.has(k)) && tbaTeam.adjustedOPR != null) {
            effOPRVal = tbaTeam.adjustedOPR;
            oprSuffix = ' <span style="color:#fbbf24;font-size:0.65em;font-weight:600;">ADJ</span>';
        } else if (globalIgnored.size > 0) {
            const teamNums = allTBAForOvTier.map(t => t.teamNumber);
            const activePlayed = allMatches.filter(m =>
                (m.redScore ?? -1) >= 0 && (m.blueScore ?? -1) >= 0 && !globalIgnored.has(m.key)
            );
            const recomputed = computeLocalOPR(activePlayed, teamNums);
            if (recomputed) {
                const idx = teamNums.indexOf(parseInt(team.teamNumber));
                if (idx >= 0) effOPRVal = recomputed[idx];
                oprSuffix = ' <span style="color:#f97316;font-size:0.65em;font-weight:600;">ADJ</span>';
            }
        }
    }
    const ceilOf = t => t.analysis?.ceiling != null ? parseFloat(t.analysis.ceiling) : (t.currentEPA || 0);
    const tierOverall    = epaRankTier(allTeamsForOvTier, ceilOf(team), ceilOf);
    const tierAuto       = epaRankTier(allTeamsForOvTier, team.autoEPA    || 0, t => t.autoEPA    || 0);
    const tierTeleop     = epaRankTier(allTeamsForOvTier, team.teleopEPA  || 0, t => t.teleopEPA  || 0);
    const tierEndgame    = epaRankTier(allTeamsForOvTier, team.endgameEPA || 0, t => t.endgameEPA || 0);
    const tierOPR        = effOPRVal != null
        ? epaRankTier(allTBAForOvTier, effOPRVal, t => tbaOvMap[t.teamNumber]?.opr ?? 0)
        : null;
    const tierAutoOPR    = tbaTeam?.autoOPR    != null ? epaRankTier(allTBAForOvTier, tbaTeam.autoOPR,    t => tbaOvMap[t.teamNumber]?.autoOPR    ?? 0) : null;
    const tierTeleopOPR  = tbaTeam?.teleopOPR  != null ? epaRankTier(allTBAForOvTier, tbaTeam.teleopOPR,  t => tbaOvMap[t.teamNumber]?.teleopOPR  ?? 0) : null;
    const tierEndgameOPR = tbaTeam?.endgameOPR != null ? epaRankTier(allTBAForOvTier, tbaTeam.endgameOPR, t => tbaOvMap[t.teamNumber]?.endgameOPR ?? 0) : null;

    // Scouting EPA breakdown for this team and all scouted teams (for tier ranking)
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase();
    const tn = String(team.teamNumber);
    let scoutBreakdown = null;
    let allScoutBreakdowns = [];
    let scoutIsFused = false;
    let scoutIsAdj  = false;
    if (eventKey) {
        const rawStr = localStorage.getItem(`scoutingData_${eventKey}`);
        if (rawStr) {
            const fusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${eventKey}`)); } catch { return null; } })();
            const processed = processScoutingData(eventKey, JSON.parse(rawStr), getScoutingColumnOverrides(eventKey));
            if (processed?.config?.computeEPABreakdown) {
                const { config, byTeam } = processed;
                for (const [teamNum, rawRows] of Object.entries(byTeam)) {
                    const tbaEntry = tbaOvMap[parseInt(teamNum)];
                    const scoutIgnoreKeys = tbaEntry?.scoutingIgnoreActive ? getTeamIgnoredKeys(tbaEntry) : [];
                    let { rows: deduped } = deduplicateTeamRows(rawRows);
                    let ignoredMatchNums = new Set();
                    if (scoutIgnoreKeys.length > 0) {
                        ignoredMatchNums = new Set(allMatches.filter(m => scoutIgnoreKeys.includes(m.key)).map(m => m.matchNumber));
                        deduped = deduped.filter(r => !ignoredMatchNums.has(r.matchNumber));
                    }
                    const rawStats = config.aggregateTeam(deduped);
                    const fusedResult = fusedCache?.teams?.[teamNum];
                    const effectiveFused = (fusedResult?.available && ignoredMatchNums.size > 0)
                        ? refilteredFusedStats(fusedResult, ignoredMatchNums) : fusedResult;
                    const fused = !!(effectiveFused?.available && config.computeFusedEPABreakdown);
                    const bd = fused ? config.computeFusedEPABreakdown(effectiveFused.stats) : config.computeEPABreakdown(rawStats);
                    allScoutBreakdowns.push({ ...bd });
                    if (teamNum === tn) { scoutBreakdown = bd; scoutIsFused = fused; scoutIsAdj = ignoredMatchNums.size > 0; }
                }
            }
        }
    }
    const tierScoutAuto    = scoutBreakdown ? epaRankTier(allScoutBreakdowns, scoutBreakdown.auto    ?? 0, b => b.auto    ?? 0) : null;
    const tierScoutTeleop  = scoutBreakdown ? epaRankTier(allScoutBreakdowns, scoutBreakdown.teleop  ?? 0, b => b.teleop  ?? 0) : null;
    const tierScoutEndgame = scoutBreakdown ? epaRankTier(allScoutBreakdowns, scoutBreakdown.endgame ?? 0, b => b.endgame ?? 0) : null;
    const tierScoutTotal   = scoutBreakdown ? epaRankTier(allScoutBreakdowns, scoutBreakdown.total   ?? 0, b => b.total   ?? 0) : null;

    const photoId = `ov-photo-${team.teamNumber}`;
    const photoHtml = team.photoUrl
        ? `<img id="${photoId}" src="${team.photoUrl}" alt="Team ${team.teamNumber}"
               style="${PHOTO_STYLE} cursor:zoom-in; flex-shrink:0;"
               onclick="openLightbox('${team.photoUrl}')"
               onerror="this.style.display='none'">`
        : `<div id="${photoId}" style="width:220px; min-width:220px; height:220px; border-radius:8px; border:1px solid #334155; background:#1e293b; display:flex; align-items:center; justify-content:center; color:#334155; font-size:2.5em; font-weight:800; flex-shrink:0;">${team.teamNumber}</div>`;

    const sectionLabel = text =>
        `<div style="color:#64748b; font-size:0.72em; font-weight:600; text-transform:uppercase; letter-spacing:0.05em; margin:20px 0 8px;">${text}</div>`;

    const placeholder = text =>
        `<div style="background:#1e293b; padding:20px; border-radius:8px; border:1px dashed #334155;">
            <p style="color:#475569; font-style:italic; margin:0; font-size:0.9em;">${text}</p>
        </div>`;

    const hasCompOPR = !!tbaTeam && tbaTeam.autoOPR != null;

    // Table cell helpers
    // estCol: true for the Statbotics/local-EPA column — adds Est badge when local mode is on
    const cell = (val, tier, estCol = false) => {
        if (val == null) return `<td style="text-align:right;padding:8px 12px;border-bottom:1px solid #1e293b;color:#475569;font-size:0.9em;">—</td>`;
        return `<td style="text-align:right;padding:8px 12px;border-bottom:1px solid #1e293b;white-space:nowrap;">
            <span style="font-weight:700;color:#f1f5f9;margin-right:4px;">${fmt(val)}</span>${tier ? tierBadge(tier) : ''}${estCol ? localEpaBadge(team) : ''}
        </td>`;
    };
    const rowLabel = text =>
        `<td style="padding:8px 12px;border-bottom:1px solid #1e293b;color:#94a3b8;font-size:0.8em;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;white-space:nowrap;">${text}</td>`;

    const scoutHeader = `<img src="sheets.png" class="source-logo" style="height:11px;margin:0 3px 0 0;vertical-align:middle;opacity:0.7;">Scouting${scoutIsFused ? ' <span style="color:#34d399;font-size:0.85em;vertical-align:middle;">●</span>' : ''}${scoutIsAdj ? ' <span style="color:#fbbf24;font-size:0.75em;font-weight:700;">ADJ</span>' : ''}`;

    el.innerHTML = `
        <div style="display:flex; gap:24px; align-items:flex-start; flex-wrap:wrap; margin-bottom:24px;">
            ${photoHtml}
            <div style="flex:1; min-width:180px;">
                <div style="font-size:1.8em; font-weight:800; color:#f8fafc; line-height:1.15;">${team.teamName || `Team ${team.teamNumber}`}</div>
                <div style="color:#64748b; font-size:1.05em; margin-top:4px;">Team #${team.teamNumber}</div>
                <div style="display:flex; gap:16px; margin-top:14px; flex-wrap:wrap;">
                    <a href="https://www.thebluealliance.com/team/${team.teamNumber}/${team.eventKey?.slice(0,4) || ''}" target="_blank"
                        style="color:#3b82f6; text-decoration:none; font-size:0.9em; display:inline-flex; align-items:center; gap:4px;"><img src="tba.png" class="source-logo" style="margin:0;">View on TBA ↗</a>
                    <a href="https://www.statbotics.io/team/${team.teamNumber}/${team.eventKey?.slice(0,4) || ''}" target="_blank"
                        style="color:#3b82f6; text-decoration:none; font-size:0.9em; display:inline-flex; align-items:center; gap:4px;"><img src="statbotics.ico" class="source-logo" style="margin:0;">View on Statbotics ↗</a>
                </div>
            </div>
        </div>

        ${sectionLabel('Performance')}
        <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;font-size:0.9em;border-radius:8px;overflow:hidden;border:1px solid #334155;min-width:340px;">
            <thead>
                <tr style="background:#1e293b;border-bottom:2px solid #334155;">
                    <th style="text-align:left;padding:10px 12px;color:#64748b;font-weight:600;font-size:0.75em;text-transform:uppercase;letter-spacing:0.05em;"></th>
                    <th style="text-align:right;padding:10px 12px;color:#64748b;font-weight:600;font-size:0.75em;text-transform:uppercase;letter-spacing:0.05em;">
                        <img src="statbotics.ico" class="source-logo" style="height:11px;margin:0 3px 0 0;vertical-align:middle;opacity:0.7;">${isLocalEpaEnabled() && !teamHasSbEventData(team) ? 'Local Est' : 'Statbotics'}
                    </th>
                    <th style="text-align:right;padding:10px 12px;color:#64748b;font-weight:600;font-size:0.75em;text-transform:uppercase;letter-spacing:0.05em;">
                        <img src="tba.png" class="source-logo" style="height:11px;margin:0 3px 0 0;vertical-align:middle;opacity:0.7;">TBA OPR
                    </th>
                    <th style="text-align:right;padding:10px 12px;color:#64748b;font-weight:600;font-size:0.75em;text-transform:uppercase;letter-spacing:0.05em;">${scoutHeader}</th>
                </tr>
            </thead>
            <tbody>
                <tr>
                    ${rowLabel('Auto')}
                    ${cell(team.autoEPA,                              tierAuto,       true)}
                    ${cell(hasCompOPR ? tbaTeam.autoOPR    : null,   tierAutoOPR)}
                    ${cell(scoutBreakdown?.auto,                      tierScoutAuto)}
                </tr>
                <tr>
                    ${rowLabel('Teleop')}
                    ${cell(team.teleopEPA,                            tierTeleop,     true)}
                    ${cell(hasCompOPR ? tbaTeam.teleopOPR  : null,   tierTeleopOPR)}
                    ${cell(scoutBreakdown?.teleop,                    tierScoutTeleop)}
                </tr>
                <tr>
                    ${rowLabel('Endgame')}
                    ${cell(team.endgameEPA,                           tierEndgame,    true)}
                    ${cell(hasCompOPR ? tbaTeam.endgameOPR : null,   tierEndgameOPR)}
                    ${cell(scoutBreakdown?.endgame,                   tierScoutEndgame)}
                </tr>
                <tr>
                    ${rowLabel('Total')}
                    <td style="text-align:right;padding:8px 12px;border-bottom:1px solid #1e293b;white-space:nowrap;">
                        ${ceilStr !== '—'
                            ? `<span style="font-weight:700;color:#4ade80;margin-right:4px;">${ceilStr}</span>${tierBadge(tierOverall)}`
                            : `<span style="font-weight:700;color:#f1f5f9;margin-right:4px;">${fmt(team.currentEPA)}</span>${tierBadge(tierOverall)}`}
                        ${localEpaBadge(team)}
                    </td>
                    <td style="text-align:right;padding:8px 12px;border-bottom:1px solid #1e293b;white-space:nowrap;">
                        ${effOPRVal != null
                            ? `<span style="font-weight:700;color:#f1f5f9;margin-right:4px;">${fmt(effOPRVal)}</span>${tierOPR ? tierBadge(tierOPR) : ''}${oprSuffix}`
                            : `<span style="color:#475569;font-size:0.9em;">—</span>`}
                    </td>
                    ${cell(scoutBreakdown?.total,                     tierScoutTotal)}
                </tr>
            </tbody>
        </table>
        </div>

        ${sectionLabel('Notes')}
        <div id="overview-notes-section"></div>
    `;

    renderNoteSection(team.teamNumber);
    if (!team.photoUrl) fetchAndCacheTeamPhoto(team.teamNumber, photoId, team.eventKey?.slice(0, 4));
}

export async function fetchAndCacheTeamPhoto(teamNumber, photoElId, year) {
    try {
        const media = await fetchTBA(`/team/frc${teamNumber}/media/${year}`);
        if (!media || !media.length) return;
        const candidates = media.filter(m => m.direct_url);
        if (!candidates.length) return;
        const pick = candidates.find(m => m.preferred) || candidates[0];
        const url = pick.direct_url;

        // Download and convert to base64 so the photo is available offline
        let dataUrl = url;
        try {
            const resp = await fetch(url);
            const blob = await resp.blob();
            dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
        } catch (_) { /* keep external URL as fallback if download fails */ }

        const el = document.getElementById(photoElId);
        if (el) {
            const img = document.createElement('img');
            img.id = photoElId;
            img.src = dataUrl;
            img.alt = `Team ${teamNumber}`;
            img.style.cssText = PHOTO_STYLE + ' cursor:zoom-in; flex-shrink:0;';
            img.onclick = () => openLightbox(dataUrl);
            img.onerror = () => img.style.display = 'none';
            el.replaceWith(img);
        }
        await db.teams.update(parseInt(teamNumber), { photoUrl: dataUrl });
    } catch (_) { }
}

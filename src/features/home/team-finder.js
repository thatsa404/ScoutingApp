// Team finder screen (#teamFinderView): searches the event's teams by number or name and
// opens a team's detail view, or a quick-view card when there is no Statbotics data for it.
// Registers window.openTeamFinder, renderTeamFinder, openMobileTeamProfile and
// closeMobileTeamQuickView.

import { db } from '../../core/db.js';
import { escapeMobileText } from '../../core/format.js';
import { OWN_TEAM } from '../../ui/team-chips.js';
import { viewTeamDetail } from '../team-detail/index.js';
import { switchView } from '../shell.js';

window.openTeamFinder = function () {
    switchView('teamFinderView');
};

export async function renderTeamFinder(query = '') {
    const host = document.getElementById('teamFinderResults');
    if (!host) return;
    const eventKey = document.getElementById('eventKeyInput')?.value.trim().toLowerCase() || '';
    const needle = String(query).trim().toLowerCase();
    const [eventTeams, tbaTeams, matches] = await Promise.all([
        eventKey ? db.teams.where('eventKey').equals(eventKey).toArray() : db.teams.toArray(),
        eventKey ? db.tbaTeams.where('eventKey').equals(eventKey).toArray() : db.tbaTeams.toArray(),
        eventKey ? db.matches.where('eventKey').equals(eventKey).toArray() : db.matches.toArray(),
    ]);
    const teamMap = new Map(eventTeams.map(team => [String(team.teamNumber), { ...team }]));
    const tbaMap = new Map(tbaTeams.map(team => [String(team.teamNumber), team]));
    for (const match of matches) {
        for (const number of [...(match.red || []), ...(match.blue || [])].map(String)) {
            if (!teamMap.has(number)) teamMap.set(number, { teamNumber: Number(number), eventKey });
        }
    }
    const rows = [...teamMap.values()].map(team => {
        const number = String(team.teamNumber);
        const tba = tbaMap.get(number);
        const name = team.teamName || tba?.teamName || '';
        const appearances = matches.reduce((count, match) => count + ((match.red || []).map(String).includes(number) || (match.blue || []).map(String).includes(number) ? 1 : 0), 0);
        return { number, name, epa: team.currentEPA, opr: tba?.opr, appearances };
    }).filter(team => !needle || team.number.includes(needle) || team.name.toLowerCase().includes(needle))
      .sort((a, b) => Number(b.appearances > 0) - Number(a.appearances > 0) || Number(b.epa ?? b.opr ?? -1) - Number(a.epa ?? a.opr ?? -1) || Number(a.number) - Number(b.number))
      .slice(0, 50);

    if (!rows.length) {
        host.innerHTML = needle
            ? `<div class="mobile-empty-state">No teams match “${escapeMobileText(query)}”. Try the team number.</div>`
            : `<div class="mobile-empty-state">No event teams are available yet. Sync the schedule or team data first.</div>`;
        return;
    }
    host.innerHTML = rows.map(team => {
        const metric = team.epa != null ? `EPA ${Number(team.epa).toFixed(1)}` : team.opr != null ? `OPR ${Number(team.opr).toFixed(1)}` : `${team.appearances} matches`;
        return `<button class="team-finder-row" onclick="openMobileTeamProfile('${encodeURIComponent(team.number)}')">
            <span class="team-finder-number">${escapeMobileText(team.number)}${team.number === OWN_TEAM ? ' ★' : ''}</span>
            <span class="team-finder-name">${escapeMobileText(team.name || 'Team profile')}</span>
            <span class="team-finder-metric">${escapeMobileText(metric)}</span>
        </button>`;
    }).join('');
}
window.renderTeamFinder = renderTeamFinder;

export async function openMobileTeamProfile(encodedTeamNumber) {
    const teamNumber = decodeURIComponent(String(encodedTeamNumber));
    const team = await db.teams.get(parseInt(teamNumber, 10));
    if (team) {
        await viewTeamDetail(parseInt(teamNumber, 10), 'overview');
        return;
    }
    const [tba, matches] = await Promise.all([
        db.tbaTeams.get(parseInt(teamNumber, 10)),
        (document.getElementById('eventKeyInput')?.value.trim().toLowerCase()
            ? db.matches.where('eventKey').equals(document.getElementById('eventKeyInput').value.trim().toLowerCase()).toArray()
            : db.matches.toArray()),
    ]);
    const relevant = matches.filter(match => [...(match.red || []), ...(match.blue || [])].map(String).includes(teamNumber))
        .sort((a, b) => b.matchNumber - a.matchNumber).slice(0, 5);
    const host = document.getElementById('mobileTeamQuickContent');
    const overlay = document.getElementById('mobileTeamQuickView');
    if (!host || !overlay) return;
    const stats = [
        ['Event OPR', tba?.opr], ['Auto', tba?.autoOPR], ['Teleop', tba?.teleopOPR], ['Endgame', tba?.endgameOPR],
    ].filter(([, value]) => value != null).map(([label, value]) => `<div class="mobile-quick-stat"><span>${label}</span><strong>${Number(value).toFixed(1)}</strong></div>`).join('');
    const history = relevant.map(match => {
        const alliance = (match.red || []).map(String).includes(teamNumber) ? 'Red' : 'Blue';
        const score = Number(match.redScore) >= 0 && Number(match.blueScore) >= 0 ? `${Number(match.redScore)}–${Number(match.blueScore)}` : 'Not played';
        return `<button class="mobile-quick-match" onclick="closeMobileTeamQuickView();viewMatchPrep('${encodeURIComponent(String(match.key))}')">QM ${Number(match.matchNumber)} · ${alliance} · ${score}</button>`;
    }).join('');
    host.innerHTML = `<h2 id="mobileTeamQuickTitle">Team ${escapeMobileText(teamNumber)}</h2>
        <p style="color:#94a3b8;margin:4px 0 14px;">${escapeMobileText(tba?.teamName || 'No synced team profile yet')}</p>
        ${stats ? `<div class="mobile-quick-stats">${stats}</div>` : '<p style="color:#94a3b8;">No performance data is cached for this team yet.</p>'}
        <h3 style="margin:18px 0 8px;">Recent matches</h3>${history || '<p style="color:#94a3b8;">No matches for this team are cached.</p>'}
        <a href="https://www.thebluealliance.com/team/${encodeURIComponent(teamNumber)}" target="_blank" rel="noopener" style="display:inline-flex;margin-top:14px;color:#93c5fd;">Team details on TBA ↗</a>`;
    overlay.style.display = 'flex';
}
window.openMobileTeamProfile = openMobileTeamProfile;

window.closeMobileTeamQuickView = function () {
    const overlay = document.getElementById('mobileTeamQuickView');
    if (overlay) overlay.style.display = 'none';
};

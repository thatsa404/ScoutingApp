// Team detail overlay (#teamDetailView): opens it for a team (header, quip, stat cards) and
// switches its tabs (Overview/Matches/Data/Routes) and Data sub-tabs (EPA/Scouting/Pit).
// Writes state.activeTeamNumber, activeTeamData, activeTBAData, lastDetailTab and
// lastDetailDataSubTab, which the tab renderers and nav read. Registers window.viewTeamDetail,
// switchDetailTab, switchDetailDataSubTab.

import { state } from '../../core/state.js';
import { db } from '../../core/db.js';
import { pushNavState, setTeamNav } from '../../core/nav.js';
import { getTeamQuip, logFractionToTier } from '../../../teamQuips.js';
import { getQuipUserSeed } from '../../core/ui-prefs.js';
import { getGameConfig } from '../../../games/registry.js';
import { destroyChart } from '../../core/charts.js';
import { renderOverview } from './overview.js';
import { renderWLMatchesTab } from './matches.js';
import { renderTeamRoutesTab } from './routes.js';
import { renderChart } from './epa.js';
import { renderTBADetail } from './tba.js';
import { renderScoutingTab } from './scouting.js';
import { renderPitTab } from './pit.js';
import { isLocalEpaEnabled, teamHasSbEventData } from '../event/local-epa.js';
import { switchView } from '../shell.js';
import { openMobileTeamProfile } from '../home/team-finder.js';

export async function viewTeamDetail(teamNumber, tab = 'overview') {
    state.activeTeamNumber = teamNumber;
    const team = await db.teams.get(teamNumber);
    if (!team) {
        await openMobileTeamProfile(encodeURIComponent(String(teamNumber)));
        return;
    }

    const view = document.getElementById('teamDetailView');
    const label = document.getElementById('detailTeamLabel');
    const stats = document.getElementById('detailStats');

    if (!view || !label || !stats) {
        console.error("Missing Detail View elements in HTML.");
        return;
    }

    label.innerText = `Team ${teamNumber}: ${team.teamName || ''}`;

    // Quip: log-scale EPA fraction determines tier + unique within-tier rank
    {
        const quipContainer = document.getElementById('detailTeamQuip');
        const quipTextEl = document.getElementById('detailTeamQuipText');
        const quipsEnabled = localStorage.getItem('quipsEnabled') === 'true';
        if (quipContainer) quipContainer.style.display = quipsEnabled ? '' : 'none';
        if (quipTextEl && quipsEnabled) {
            const allTeams = await db.teams.where('eventKey').equals(team.eventKey).toArray();
            let quipTier = 'B';
            let rankInTier = null;
            if (allTeams.length > 0) {
                // Fused EPA: prefer scouting-fused, fall back to Statbotics currentEPA
                const fusedCache = (() => { try { return JSON.parse(localStorage.getItem(`scoutingFusedStats_${team.eventKey}`)); } catch { return null; } })();
                const gameConfig = getGameConfig(team.eventKey);
                const getEPA = t => {
                    const fr = fusedCache?.teams?.[String(t.teamNumber)];
                    if (fr?.available && gameConfig?.computeFusedEPABreakdown) {
                        return gameConfig.computeFusedEPABreakdown(fr.stats).total;
                    }
                    return t.currentEPA ?? 0;
                };

                const epas = allTeams.map(getEPA);
                const logMin = Math.log(Math.max(Math.min(...epas), 0.1));
                const logMax = Math.log(Math.max(Math.max(...epas), 0.1));
                const getLogFraction = t => logMax > logMin
                    ? Math.max(0, Math.min(1, (Math.log(Math.max(getEPA(t), 0.1)) - logMin) / (logMax - logMin)))
                    : 0.5;

                quipTier = logFractionToTier(getLogFraction(team));

                // Rank within tier by log-fraction descending → unique quip slot per team
                const tierPeers = allTeams
                    .filter(t => logFractionToTier(getLogFraction(t)) === quipTier)
                    .sort((a, b) => getLogFraction(b) - getLogFraction(a));
                rankInTier = Math.max(tierPeers.findIndex(t => t.teamNumber === Number(teamNumber)), 0);
            }
            const randomMode = localStorage.getItem('quipRandomMode') === 'true';
            quipTextEl.textContent = Number(teamNumber) === 1768
                ? 'Mechanis Lupus.'
                : getTeamQuip(Number(teamNumber), quipTier, randomMode, rankInTier, getQuipUserSeed());
            if (quipContainer) {
                quipContainer.dataset.tier = quipTier;
                quipContainer.dataset.team = teamNumber;
            }
        }
    }

    // --- FIX: The Safe Check ---
    // If analysis is null, provide default "blank" values
    const analysis = team.analysis || { ceiling: "—", lowerBound: "—", upperBound: "—" };

    stats.innerHTML = `
        <div style="background:#333; padding:15px; border-radius:8px;" id="detailEpaCard">
            <label style="color:#888; font-size:0.8em;">${isLocalEpaEnabled() && !teamHasSbEventData(team) ? 'LOCAL EPA' : 'CURRENT EPA'}</label>
            <div style="font-size:1.5em; font-weight:bold;">${team.currentEPA ? team.currentEPA.toFixed(1) : '0'}</div>
        </div>
        <div style="background:#333; padding:15px; border-radius:8px;">
            <label style="color:#888; font-size:0.8em;">PROJECTED CEILING</label>
            <div style="font-size:1.5em; font-weight:bold; color:#4ade80;">${analysis.ceiling}</div>
        </div>
        <div style="background:#333; padding:15px; border-radius:8px;">
            <label style="color:#888; font-size:0.8em;">90% CONFIDENCE</label>
            <div>${analysis.lowerBound} - ${analysis.upperBound}</div>
        </div>
    `;

    state.activeTeamData = team;
    state.activeTBAData = await db.tbaTeams.get(teamNumber) || await db.tbaTeams.get(parseInt(teamNumber));
    const profileAliases = { 'epa-opr': 'epa', scouting: 'scouting', 'pit-data': 'pit' };
    if (profileAliases[tab]) {
        state.lastDetailDataSubTab = profileAliases[tab];
        tab = 'data';
    } else if (!['overview', 'matches', 'data', 'routes'].includes(tab)) {
        tab = 'overview';
    }
    switchDetailTab(tab);

    switchView('teamDetailView');
    pushNavState('teamDetail');
    fitDetailLabel();
    setTeamNav(team).catch(() => {});
}
window.viewTeamDetail = viewTeamDetail;

export function fitDetailLabel() {
    const el = document.getElementById('detailTeamLabel');
    if (!el) return;
    el.style.fontSize = '';
    const cs = getComputedStyle(el);
    const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3;
    const maxH = lineH * 2 + 4; // 2 lines + small rounding buffer
    let size = parseFloat(cs.fontSize);
    const minSize = 13;
    while (el.scrollHeight > maxH && size > minSize) {
        size -= 1;
        el.style.fontSize = size + 'px';
    }
}

window.switchDetailTab = async function (tab) {
    // Destroy charts when navigating away from Matches tab
    if (state.lastDetailTab === 'matches' && tab !== 'matches') {
        destroyChart('rpTimeline');
        destroyChart('teamMatches');
        state.wlMatchesRenderedFor = null;
    }
    state.lastDetailTab = tab;
    const tabs = ['overview', 'matches', 'data', 'routes'];
    tabs.forEach(t => {
        const el = document.getElementById(`tab-${t}`);
        if (el) el.style.display = t === tab ? 'block' : 'none';
    });
    document.querySelectorAll('#teamDetailTabs .detail-tab-btn').forEach((btn, i) => {
        btn.classList.toggle('active', tabs[i] === tab);
    });
    if (tab === 'overview' && state.activeTeamData) {
        await renderOverview(state.activeTeamData, state.activeTBAData);
    }
    if (tab === 'matches' && state.activeTeamData) {
        await renderWLMatchesTab(state.activeTeamData.teamNumber);
    }
    if (tab === 'data' && state.activeTeamData) {
        await switchDetailDataSubTab(state.lastDetailDataSubTab);
    }
    if (tab === 'routes' && state.activeTeamData) {
        // Lazily, on open only: a canvas cannot size itself while its pane is
        // display:none -- the same reason performanceChart is deferred.
        await renderTeamRoutesTab(state.activeTeamData.teamNumber);
    }
};

window.switchDetailDataSubTab = async function (tab) {
    state.lastDetailDataSubTab = tab;
    const panes = { epa: 'tab-epa-opr', scouting: 'tab-scouting', pit: 'tab-pit-data' };
    Object.entries(panes).forEach(([k, id]) => {
        document.getElementById(id).style.display = k === tab ? '' : 'none';
    });
    document.querySelectorAll('#dataSubTabs .detail-tab-btn').forEach((btn, i) => {
        btn.classList.toggle('active', ['epa', 'scouting', 'pit'][i] === tab);
    });
    if (tab === 'epa' && state.activeTeamData) {
        renderChart(state.activeTeamData);
        await renderTBADetail(state.activeTeamData.teamNumber, state.activeTBAData);
    } else if (tab === 'scouting' && state.activeTeamData) {
        await renderScoutingTab(state.activeTeamData.teamNumber);
    } else if (tab === 'pit' && state.activeTeamData) {
        renderPitTab(state.activeTeamData.teamNumber);
    }
};

// Entry point. Imports every module (several only for their side effects: they
// register the window.* handlers that index.html's onclick attributes call), then runs
// startup in a fixed order. All app code lives in src/: core/ (db, env, state, charts,
// nav), api/ (TBA, Statbotics, Sheets, Nexus, relay), analytics/ (pure calculations),
// features/ (screens). Season-specific logic lives in ../games/. See CLAUDE.md.
//
// Import order is load order. Keep it unless you have checked what each module does
// at load (tests/module-graph.test.js guards that handler modules are loaded at all).

import 'dexie';
import 'chart.js/auto';
import './core/charts.js';
import '../games/registry.js';
import '../teamQuips.js';
import './core/db.js';
import './core/archive-compat.js';
import './core/env.js';
import './core/format.js';
import { state } from './core/state.js';
import { initNavigation } from './core/nav.js';
import { initNotifications } from './core/notify.js';
import { initConfigPanel, initUIMode, initColorMode, positionMobileSubTabs } from './core/ui-prefs.js';
import { initTeamChips } from './ui/team-chips.js';
import './analytics/ceiling.js';
import './analytics/opr.js';
import './analytics/match-influence.js';
import './analytics/ignored.js';
import './analytics/watchlist.js';
import './analytics/calibration.js';
import './analytics/tracks/geometry.js';
import './analytics/tracks/auto-routines.js';
import './analytics/tracks/zones.js';
import './analytics/tracks/defense.js';
import './analytics/tracks/driving.js';
import './analytics/tracks/inspect.js';
import './analytics/local-epa.js';
import './api/tba.js';
import './api/statbotics.js';
import './api/sheets.js';
import './api/nexus.js';
import './api/relay.js';
import './features/rtrack/gallery-review.js';
import './features/rtrack/relay-control.js';
import { initTracksTab } from './features/rtrack/tracks-tab.js';
import './features/rtrack/watch.js';
import './features/rtrack/tracks-data.js';
import './features/rtrack/route-metrics.js';
import './features/rtrack/field-render.js';
import { initOfflineRoutes, syncRoutesForOffline } from './features/rtrack/offline-routes.js';
import './features/rtrack/inspector.js';   // registers its window.* handlers
import './features/rtrack/fullscreen.js';   // registers its window.* handlers
import './features/scouting/notes.js';
import './features/scouting/fusion.js';
import { checkAdjustmentsFromURL } from './features/scouting/adjustments.js';
import { updateOBEStatus, checkEventArchive } from './features/scouting/archive.js';
import './features/scouting/curation.js';
import { renderScoutingSection } from './features/scouting/data-tab.js';
import './features/scouting/sync.js';   // registers its window.* handlers
import './features/team-detail/epa.js';
import './features/team-detail/matches.js';
import './features/team-detail/overview.js';
import './features/team-detail/pit.js';
import './features/team-detail/routes.js';
import './features/team-detail/scouting.js';
import './features/team-detail/tba.js';
import './features/team-detail/index.js';   // registers its window.* handlers
import { initNexusIntegration } from './features/schedule/nexus-live.js';
import './features/schedule/bracket.js';   // registers its window.* handlers
import './features/schedule/video.js';
import './features/schedule/match-detail.js';
import './features/schedule/match-prep.js';   // registers its window.* handlers
import './features/schedule/schedule.js';
import { updateBannerTick, updateHomeBanner } from './features/home/banner.js';
import './features/home/team-finder.js';   // registers its window.* handlers
import { renderAtAGlance } from './features/home/dashboard.js';
import { updateAppEventKey, showEventSelector } from './features/event/selector.js';
import './features/event/sync.js';
import { updateLocalEpaUI } from './features/event/local-epa.js';
import './features/event/clear.js';
import { initFieldDrawing } from './features/tools/field-drawing.js';
import './features/tools/dev.js';
import './features/tools/tools-tab.js';
import './features/picks/picklist.js';
import './features/picks/draft.js';
import './features/watchlist/backtest.js';   // registers its window.* handlers
import './features/watchlist/panel.js';
import './features/shell.js';   // registers its window.* handlers

// Startup, in the order main.js has always run it. Each init*() registers listeners
// that used to be inline here.
initTeamChips();       // team chips: long-press opens the quick profile

displayTeams();        // home dashboard table from whatever is cached

initNavigation();      // back gesture/button closes the topmost overlay

initConfigPanel();     // click outside closes the config panel

initFieldDrawing();    // field drawing canvas follows fullscreen changes

initTracksTab();       // curator tab tells the tracks list to refresh

initOfflineRoutes();   // keep the loaded event's routes cached for offline use

const bootApp = async () => {

    // At the top of bootApp
    const savedKey = localStorage.getItem('lastEventKey');
    if (savedKey) {
        document.getElementById('eventKeyInput').value = savedKey;
        updateAppEventKey(savedKey);
    } else {
        showEventSelector();
    }

    renderScoutingSection();

    // Re-render scouting section and check for public archive whenever the event key changes
    document.getElementById('eventKeyInput')?.addEventListener('input', () => {
        renderScoutingSection();
        const eventKey = document.getElementById('eventKeyInput').value.trim().toLowerCase();
        updateAppEventKey(eventKey || null);
        clearTimeout(state._archiveCheckTimer);
        document.getElementById('archiveHint').innerHTML = '';
        state._archiveCheckTimer = setTimeout(() => checkEventArchive(eventKey), 500);
    });

    // Restore sync timestamps and OBE indicators
    for (const key of ['statboticsLive', 'tbaOPR', 'tbaMatches']) {
        const saved = localStorage.getItem(`lastSync_${key}`);
        const el = document.getElementById(`ts-${key}`);
        if (saved && el) el.textContent = `Last sync: ${saved}`;
    }
    updateOBEStatus(localStorage.getItem('lastEventKey'));

    // 1. Set the initial view (Home)
    initUIMode();
    initColorMode();
    initNotifications();
    initNexusIntegration();
    updateLocalEpaUI();
    setInterval(updateBannerTick, 1000);
    window.switchView('homeView');

    // 2. Load the cached data into the tables immediately
    // This ensures that when you click 'Statbotics' or 'Schedule', 
    // the data is already waiting for you.
    try {
        await displayTeams();        // Loads Statbotics cache
        await displaySchedule();     // Loads TBA Schedule cache
        await updateHomeBanner();
        await displayTBATeams();     // Loads TBA OPR cache
        await renderAtAGlance();     // Loads at-a-glance overview
        console.log("Local cache successfully loaded into UI.");
    } catch (err) {
        console.warn("No cached data found to load yet.");
    }

    await checkAdjustmentsFromURL();
    // After the UI is up, so a slow download never delays the first paint. See
    // syncRoutesForOffline.
    setTimeout(() => { syncRoutesForOffline(); }, 4000);
};

bootApp();

// Automatically set the view to 'homeView' when the script finishes loading.
// A #view/tab deep link overrides that -- the curator's Back button uses #tools/tracks
// to return to the queue it was launched from. This has to happen HERE rather than in
// bootApp, because this handler unconditionally switches to homeView and would
// otherwise undo it.
const DEEP_LINKS = {
    '#tools/tracks': () => { switchView('toolsView'); switchToolsTab('tracks'); },
};
document.addEventListener('DOMContentLoaded', () => {
    const deep = DEEP_LINKS[location.hash];
    if (deep) {
        history.replaceState(null, '', location.pathname + location.search);
        deep();
        return;
    }
    const homeBtn = document.querySelector('.nav-btn'); // Grabs the first button (Home)
    switchView('homeView', homeBtn);
});

// Initialize the view once the script is ready
const homeBtn = document.querySelector('.nav-btn');
window.switchView('homeView', homeBtn);

document.getElementById('eventKeyInput').value = localStorage.getItem('lastEventKey') || '';
checkEventArchive(document.getElementById('eventKeyInput').value.trim().toLowerCase());

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => { });
}

window.addEventListener('resize', positionMobileSubTabs);
window.addEventListener('orientationchange', () => setTimeout(positionMobileSubTabs, 100));

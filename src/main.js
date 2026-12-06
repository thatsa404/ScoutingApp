// Entry point. Imports what startup calls, then runs startup in a fixed order. Every
// other module is loaded because something imports it; tests/module-graph.test.js fails
// if a module that registers window.* handlers (index.html's onclick targets) isn't.
// All app code lives in src/: core/ (db, env, state, charts, nav), api/ (TBA, Statbotics,
// Sheets, Nexus, relay), analytics/ (pure calculations), features/ (screens). Season-specific logic lives in ../games/. See CLAUDE.md.
//
// Module load order doesn't matter: at load, modules only declare things, register
// window.* handlers and read localStorage / env. Keep it that way -- real startup work
// goes in an init*() called below, where its order is explicit.

import { state } from './core/state.js';
import { initNavigation } from './core/nav.js';
import { initNotifications } from './core/notify.js';
import { initConfigPanel, initUIMode, initColorMode, positionMobileSubTabs } from './core/ui-prefs.js';
import { initTeamChips } from './ui/team-chips.js';
import { initTracksTab } from './features/rtrack/tracks-tab.js';
import { initOfflineRoutes, syncRoutesForOffline } from './features/rtrack/offline-routes.js';
import { checkAdjustmentsFromURL } from './features/scouting/adjustments.js';
import { updateOBEStatus, checkEventArchive } from './features/scouting/archive.js';
import { renderScoutingSection } from './features/scouting/data-tab.js';
import './features/scouting/sync.js';   // nothing else imports it: registers the scouting sync handlers
import { initNexusIntegration } from './features/schedule/nexus-live.js';
import { displaySchedule } from './features/schedule/schedule.js';
import { updateBannerTick, updateHomeBanner } from './features/home/banner.js';
import { renderAtAGlance, displayTBATeams, displayTeams } from './features/home/dashboard.js';
import { updateAppEventKey, showEventSelector } from './features/event/selector.js';
import { updateLocalEpaUI } from './features/event/local-epa.js';
import { initFieldDrawing } from './features/tools/field-drawing.js';
import { switchToolsTab } from './features/tools/tools-tab.js';
import { switchView } from './features/shell.js';   // registers its window.* handlers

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
    switchView('homeView');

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
switchView('homeView', homeBtn);

document.getElementById('eventKeyInput').value = localStorage.getItem('lastEventKey') || '';
checkEventArchive(document.getElementById('eventKeyInput').value.trim().toLowerCase());

if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(import.meta.env.BASE_URL + 'sw.js').catch(() => { });
}

window.addEventListener('resize', positionMobileSubTabs);
window.addEventListener('orientationchange', () => setTimeout(positionMobileSubTabs, 100));

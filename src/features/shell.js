// App shell: top-level view switching (window.switchView), the UI layout mode
// (window.setUIMode: desktop / mobile / split) and window.toggleQuipsEnabled. Owns
// window.currentView and window.previousView, which core/nav.js reads.

import { renderDevTab } from './tools/dev.js';
import { currentToolsTab } from './tools/tools-tab.js';
import { renderPickList } from './picks/picklist.js';
import { renderDraft } from './picks/draft.js';
import { positionMobileTabBars } from '../core/ui-prefs.js';
import { pushCurrentRightPanel, popRightPanel, updateDetailBackButton } from '../core/nav.js';
import { renderTeamFinder } from './home/team-finder.js';
import { displaySchedule } from './schedule/schedule.js';

window.currentView = 'scheduleView';

window.previousView = 'scheduleView';

window.setUIMode = function (mode, persist = true) {
    if (persist) {
        localStorage.setItem('uiMode', mode);
        localStorage.setItem('uiModeManual', 'true');
    }
    document.body.classList.toggle('mobile-ui', mode === 'mobile');
    document.body.classList.toggle('split-ui', mode === 'split');
    document.getElementById('desktopModeBtn')?.classList.toggle('active', mode === 'desktop');
    document.getElementById('mobileModeBtn')?.classList.toggle('active', mode === 'mobile');
    document.getElementById('splitModeBtn')?.classList.toggle('active', mode === 'split');
    displaySchedule();
};

window.toggleQuipsEnabled = function () {
    const nowEnabled = !(localStorage.getItem('quipsEnabled') === 'true');
    localStorage.setItem('quipsEnabled', String(nowEnabled));
    const el = document.getElementById('detailTeamQuip');
    if (el) el.style.display = nowEnabled ? '' : 'none';
    renderDevTab();
};

export function switchView(viewId, btn) {
    // In split mode, showing the team detail uses pushCurrentRightPanel to save
    // whatever is open (including matchPrepView) — handle it first, before the
    // prep-close block below would interfere.
    if (document.body.classList.contains('split-ui') && viewId === 'teamDetailView') {
        // already open: this is a step to another team, not a second panel to stack
        if (document.getElementById('teamDetailView').style.display !== 'flex') pushCurrentRightPanel();
        window.previousView = window.currentView;
        document.getElementById('teamDetailView').style.display = 'flex';
        updateDetailBackButton();
        return;
    }

    // In split mode, close the prep panel when navigating to a main left-panel view.
    if (document.body.classList.contains('split-ui')) {
        const prep = document.getElementById('matchPrepView');
        if (prep && prep.style.display === 'block') {
            prep.style.display = 'none';
            if (!popRightPanel()) {
                document.getElementById('splitRightPanel').style.display = 'flex';
            }
        }
    }

    // 1. Hide the current view
    const current = document.getElementById(window.currentView);
    if (current) current.style.display = 'none';

    // 2. Store the current view as 'previous' before we swap
    if (window.currentView !== viewId) {
        window.previousView = window.currentView;
    }

    // 3. Show the new view
    const next = document.getElementById(viewId);
    if (next) {
        next.style.display = viewId === 'teamDetailView' ? 'flex' : 'block';
        window.currentView = viewId;
    }

    // 4. Sync all nav items (top-nav and mobile bottom nav) by data-view attribute
    const MAIN_VIEWS = new Set(['homeView', 'scheduleView', 'teamFinderView', 'dataView', 'toolsView']);
    if (MAIN_VIEWS.has(viewId)) {
        document.querySelectorAll('[data-view]').forEach(b => {
            b.classList.toggle('active', b.dataset.view === viewId);
        });
    }

    // 5. Lazy-render tools tab when first opened
    if (viewId === 'toolsView' && currentToolsTab === 'picklist') renderPickList();
    if (viewId === 'toolsView' && currentToolsTab === 'draft') renderDraft();
    if (viewId === 'teamFinderView') renderTeamFinder(document.getElementById('teamFinderSearch')?.value || '');

    // 6. Update the Back button label on the Team Detail page
    updateDetailBackButton();

    // 7. Re-anchor tab bars flush against nav in mobile layout
    positionMobileTabBars();
}
window.switchView = switchView;

// Tools screen tab switcher (Field/Pick List/Draft/Alliances/Tracks/Dev): shows the chosen
// pane and renders it. currentToolsTab is read by shell.js. Registers window.switchToolsTab.

import { navLayerClosed } from '../../core/nav.js';
import { initFieldTab } from './field-drawing.js';
import { renderTracksTab } from '../rtrack/tracks-tab.js';
import { renderDevTab } from './dev.js';
import { renderPickList } from '../picks/picklist.js';
import { renderDraft, renderAlliancesTab } from '../picks/draft.js';

export let currentToolsTab = 'picklist';

export function switchToolsTab(tab) {
    currentToolsTab = tab;
    if (tab !== 'tracks') navLayerClosed('galleryReview');
    // Order must match the buttons in #toolsTabs — the .active toggle below is by index.
    const allTabs = ['field', 'picklist', 'draft', 'alliances', 'tracks', 'dev'];
    allTabs.forEach(t => {
        document.getElementById(`tools-tab-${t}`).style.display = t === tab ? 'block' : 'none';
    });
    document.querySelectorAll('#toolsTabs .detail-tab-btn').forEach((btn, i) => {
        btn.classList.toggle('active', allTabs[i] === tab);
    });
    if (tab === 'picklist') renderPickList();
    if (tab === 'draft') renderDraft();
    if (tab === 'field') initFieldTab();
    if (tab === 'alliances') renderAlliancesTab();
    if (tab === 'tracks') renderTracksTab();
    if (tab === 'dev') renderDevTab();
}
window.switchToolsTab = switchToolsTab;

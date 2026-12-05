// Browser notifications for our own team's matches (queueing etc.), and the bell
// button's state. Window handlers: toggleNotifications, currentFocusedTeam.

import { db } from './db.js';
import { state } from './state.js';

export const _firedNotifIds = new Set(); // prevents re-firing within a session

export function fireNotif(title, body, tag, vibrate = false) {
    if (localStorage.getItem('notifEnabled') !== 'true') return;
    if (Notification.permission === 'granted') {
        new Notification(title, { body, tag, icon: '/favicon.ico' });
    }
    if (document.visibilityState !== 'visible') {
        document.title = `🔔 ${title}`;
    }
    if (vibrate && navigator.vibrate) {
        navigator.vibrate([300, 150, 300, 150, 300]);
    }
}

export function updateNotifBtn() {
    const btn   = document.getElementById('notifBtn');
    const label = document.getElementById('notifBtnLabel');
    if (!btn) return;
    const enabled = localStorage.getItem('notifEnabled') === 'true';
    const blocked = Notification.permission === 'denied';
    btn.style.opacity = enabled ? '1' : '0.35';
    btn.title = blocked
        ? 'Notifications blocked — allow in browser settings'
        : enabled ? 'Notifications on (click to disable)' : 'Notifications off (click to enable)';
    if (label) label.textContent = blocked ? 'Blocked' : enabled ? 'On' : 'Off';
}

export function initNotifications() {
    updateNotifBtn();
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') document.title = '1768 Scouting';
    });
}

window.toggleNotifications = async function () {
    if (!('Notification' in window)) { alert('Your browser does not support notifications.'); return; }
    const enabled = localStorage.getItem('notifEnabled') === 'true';
    if (!enabled) {
        if (Notification.permission === 'denied') {
            alert('Notifications are blocked. Allow them in your browser settings, then try again.');
            return;
        }
        if (Notification.permission !== 'granted') {
            const perm = await Notification.requestPermission();
            if (perm !== 'granted') return;
        }
        localStorage.setItem('notifEnabled', 'true');
    } else {
        localStorage.setItem('notifEnabled', 'false');
    }
    updateNotifBtn();
};

window.currentFocusedTeam = null;

// Checks whether team 1768 should receive a queueing-stage notification for their
// next match, using (in priority order): Nexus status cache, match-completion position,
// or a 25-minute time-based fallback.
export async function check1768QueueNotifications() {
    if (localStorage.getItem('notifEnabled') !== 'true') return;

    const allMatches = await db.matches.orderBy('matchNumber').toArray();
    const qualMatches = allMatches.filter(m => !m.compLevel || m.compLevel === 'qm');

    const next = qualMatches.find(m =>
        (m.red?.includes('1768') || m.blue?.includes('1768')) &&
        (m.redScore ?? -1) < 0
    );
    if (!next) return;

    const matchKey    = next.key;
    const matchNum    = next.matchNumber;
    const allianceStr = next.red?.includes('1768') ? 'Red alliance' : 'Blue alliance';
    const matchIdx    = qualMatches.findIndex(m => m.key === matchKey);

    const idQueued  = `1768-queued-${matchKey}`;
    const idOnDeck  = `1768-ondeck-${matchKey}`;
    const idOnField = `1768-onfield-${matchKey}`;

    // Determine the highest status level we should be at right now.
    // Priority: Nexus cache → match completions → time fallback
    let level = null;

    const nexusStatus = (state.nexusMatchCache[matchKey]?.status ?? '').toLowerCase();
    if (nexusStatus === 'on field' || nexusStatus === 'now on field') {
        level = 'onfield';
    } else if (nexusStatus === 'on deck') {
        level = 'ondeck';
    } else if (nexusStatus === 'now queuing' || nexusStatus === 'queued') {
        level = 'queued';
    } else {
        // Match-completion-based: N-1 done → on field, N-2 done → on deck, N-3 done → queued
        const isDone = m => (m?.redScore ?? -1) >= 0;
        const prev1 = matchIdx > 0 ? qualMatches[matchIdx - 1] : null;
        const prev2 = matchIdx > 1 ? qualMatches[matchIdx - 2] : null;
        const prev3 = matchIdx > 2 ? qualMatches[matchIdx - 3] : null;

        if (isDone(prev1))      level = 'onfield';
        else if (isDone(prev2)) level = 'ondeck';
        else if (isDone(prev3)) level = 'queued';
        else {
            // Time fallback: fire "queued" when ≤25 min to estimated start
            const now = Math.floor(Date.now() / 1000);
            const est = next.predictedTime ?? 0;
            if (est > 0 && (est - now) > 0 && (est - now) <= 25 * 60) level = 'queued';
        }
    }

    if (!level) return;

    // Fire the highest-priority un-fired notification.
    // Higher levels (onfield > ondeck > queued) are independent — each fires once.
    if (level === 'onfield' && !_firedNotifIds.has(idOnField)) {
        _firedNotifIds.add(idOnField);
        fireNotif(`🟢 On Field — QM ${matchNum}`, `1768 (${allianceStr}) — head to the field now!`, idOnField, true);
    }
    if ((level === 'ondeck' || level === 'onfield') && !_firedNotifIds.has(idOnDeck)) {
        _firedNotifIds.add(idOnDeck);
        fireNotif(`🟡 On Deck — QM ${matchNum}`, `1768 (${allianceStr}) — next in queue`, idOnDeck, true);
    }
    if (!_firedNotifIds.has(idQueued)) {
        _firedNotifIds.add(idQueued);
        fireNotif(`🔵 Queued — QM ${matchNum}`, `1768 (${allianceStr}) — head to queuing`, idQueued, true);
    }
}

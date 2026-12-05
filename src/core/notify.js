// Browser notifications for our own team's matches (queueing etc.), and the bell
// button's state. Window handlers: toggleNotifications, currentFocusedTeam.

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

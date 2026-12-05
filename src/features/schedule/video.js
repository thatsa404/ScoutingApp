// YouTube helpers for match and stream video: the playback-speed bar (rate kept in
// localStorage), click-to-load embeds and the IFrame API loader (loadYTApi). Registers
// window.setYTPlaybackRate, window.applyYTPlaybackRate, window.loadYTEmbed and
// window.loadYTEmbedAtTime.

export function getYTPlaybackRate() {
    return parseFloat(localStorage.getItem('ytPlaybackRate') || '1');
}

export function ytSpeedBar() {
    const cur = getYTPlaybackRate();
    const btns = [0.5, 0.75, 1, 1.25, 1.5, 2].map(r => {
        const active = r === cur;
        return `<button class="yt-speed-btn" data-rate="${r}" onclick="setYTPlaybackRate(${r})"
            style="padding:2px 8px;font-size:0.72em;border-radius:4px;cursor:pointer;
            border:1px solid ${active ? '#60a5fa' : '#334155'};
            background:${active ? 'rgba(96,165,250,0.12)' : 'transparent'};
            color:${active ? '#60a5fa' : '#64748b'};">${r}×</button>`;
    }).join('');
    return `<div style="display:flex;align-items:center;gap:5px;margin-bottom:8px;">
        <span style="color:#475569;font-size:0.72em;font-weight:600;margin-right:2px;">SPEED</span>${btns}
    </div>`;
}

window.setYTPlaybackRate = function(rate) {
    localStorage.setItem('ytPlaybackRate', String(rate));
    document.querySelectorAll('.yt-speed-btn').forEach(btn => {
        const active = parseFloat(btn.dataset.rate) === rate;
        btn.style.borderColor = active ? '#60a5fa' : '#334155';
        btn.style.background  = active ? 'rgba(96,165,250,0.12)' : 'transparent';
        btn.style.color       = active ? '#60a5fa' : '#64748b';
    });
    document.querySelectorAll('iframe[data-yt]').forEach(iframe => {
        try { iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'setPlaybackRate', args: [rate] }), '*'); } catch {}
    });
};

window.applyYTPlaybackRate = function(iframeId) {
    const rate = getYTPlaybackRate();
    if (rate === 1) return;
    const send = () => {
        const iframe = document.getElementById(iframeId);
        if (!iframe) return;
        try { iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'setPlaybackRate', args: [rate] }), '*'); } catch {}
    };
    setTimeout(send, 800);
    setTimeout(send, 2000);
};

window.loadYTEmbed = function (key, thumbId) {
    const container = document.getElementById(thumbId);
    if (!container) return;
    const iframeId = `yt-iframe-${thumbId}`;
    container.outerHTML = `<div style="position:relative; padding-bottom:56.25%; height:0; overflow:hidden; border-radius:8px;">
        <iframe id="${iframeId}" data-yt="1" src="https://www.youtube-nocookie.com/embed/${key}?autoplay=1&enablejsapi=1"
            style="position:absolute; top:0; left:0; width:100%; height:100%; border:0;"
            allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"
            onload="applyYTPlaybackRate('${iframeId}')"></iframe>
    </div>`;
};

window.loadYTEmbedAtTime = function (key, thumbId, startSecs) {
    const container = document.getElementById(thumbId);
    if (!container) return;
    const iframeId = `yt-iframe-${thumbId}`;
    container.outerHTML = `<div style="position:relative; padding-bottom:56.25%; height:0; overflow:hidden; border-radius:8px;">
        <iframe id="${iframeId}" data-yt="1" src="https://www.youtube-nocookie.com/embed/${key}?autoplay=1&enablejsapi=1&start=${Math.floor(startSecs)}"
            style="position:absolute; top:0; left:0; width:100%; height:100%; border:0;"
            allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"
            onload="applyYTPlaybackRate('${iframeId}')"></iframe>
    </div>`;
};

// Returns the webcast record (with startTimestamp) whose date matches the match's play time.
// Uses actualTime when available; falls back to predictedTime if the predicted time has already passed.
export function findStreamForMatch(match, webcasts) {
    const now = Math.floor(Date.now() / 1000);
    const ts = match.actualTime ?? (match.predictedTime < now ? match.predictedTime : null);
    if (!ts || !webcasts.length) return null;
    const matchDate = new Date(ts * 1000).toISOString().slice(0, 10);
    return webcasts.find(w => w.date === matchDate && w.type === 'youtube' && w.startTimestamp) ?? null;
}

export const _YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

export let _ytApi = null;

export function loadYTApi() {
    if (window.YT?.Player) return Promise.resolve(window.YT);
    if (_ytApi) return _ytApi;
    _ytApi = new Promise((res, rej) => {
        const prev = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => { try { prev?.(); } catch {} res(window.YT); };
        const s = document.createElement('script');
        s.src = 'https://www.youtube.com/iframe_api';
        s.onerror = () => { _ytApi = null; rej(new Error('YouTube player unavailable')); };
        document.head.appendChild(s);
    });
    return _ytApi;
}

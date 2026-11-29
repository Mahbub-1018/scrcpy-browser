// app.js — browser UI for scrcpy-browser.
//
// Video: Media Source Extensions (MSE). The bridge sends the fMP4 init
// segment first, then moof+mdat fragments as binary WebSocket messages.
// Text WebSocket messages are JSON status / init notices.
// Input: pointer events on the video are mapped to device coordinates and
// sent as scrcpy touch messages; keyboard keys are mapped to Android
// keycodes; on-screen buttons send the matching control messages.

'use strict';

const video = document.getElementById('screen');
const placeholder = document.getElementById('placeholder');
const statusLine = document.getElementById('statusLine');
const stateEl = document.getElementById('state');
const deviceEl = document.getElementById('device');
const sizeEl = document.getElementById('size');
const framesEl = document.getElementById('frames');
const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');

const KEYCODES = { Backspace: 67, Enter: 66, Tab: 61, Escape: 111, ArrowUp: 19, ArrowDown: 20, ArrowLeft: 21, ArrowRight: 22, ' ': 62, Home: 3 };
const BUTTON_KEYS = { back: 4, home: 3, appSwitch: 187, power: 26, volDown: 25, volUp: 24 };

let ws;
let mediaSource, sourceBuffer;
let screenW = 0, screenH = 0, frames = 0;
let queue = [];
let pointerDown = false;

function setStatus(s) {
    stateEl.textContent = s.state || '—';
    deviceEl.textContent = s.deviceName || s.device || '—';
    sizeEl.textContent = s.width && s.height ? `${s.width}×${s.height}` : '—';
    framesEl.textContent = s.frames ?? frames;
    statusLine.textContent = s.error ? ('Error: ' + s.error)
        : s.state === 'running' ? ('Mirroring ' + (s.deviceName || s.device || ''))
        : s.state === 'starting' ? 'Starting… (allow USB debugging on the phone if asked)'
        : s.state === 'stopped' ? 'Stopped'
        : 'Connecting…';
    startBtn.disabled = s.state === 'running' || s.state === 'starting';
    stopBtn.disabled = !(s.state === 'running' || s.state === 'starting');
    if (s.width && s.height) { screenW = s.width; screenH = s.height; }
    if (s.frames != null) frames = s.frames;
}

function setupMSE(codec) {
    if (mediaSource) { try { mediaSource.endOfStream(); } catch {} }
    mediaSource = new MediaSource();
    video.src = URL.createObjectURL(mediaSource);
    queue = [];
    mediaSource.addEventListener('sourceopen', () => {
        try {
            sourceBuffer = mediaSource.addSourceBuffer(`video/mp4; codecs="${codec}"`);
        } catch (e) {
            statusLine.textContent = 'This browser cannot play the video codec (' + codec + '). Try Chrome or Edge.';
            return;
        }
        sourceBuffer.addEventListener('updateend', pump);
        pump();
    });
}

function pump() {
    if (!sourceBuffer || sourceBuffer.updating) return;
    const chunk = queue.shift();
    if (!chunk) return;
    try { sourceBuffer.appendBuffer(chunk); } catch (e) { /* drop on overflow, keep going */ }
}

function connect() {
    ws = new WebSocket(`ws://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => { statusLine.textContent = 'Connected to bridge'; };
    ws.onclose = () => { statusLine.textContent = 'Bridge connection lost — is scrcpy_browser still running?'; setStatus({ state: 'stopped' }); };
    ws.onerror = () => { statusLine.textContent = 'Could not connect to the bridge on this PC.'; };
    ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
            let msg; try { msg = JSON.parse(ev.data); } catch { return; }
            if (msg.type === 'status') setStatus(msg);
            else if (msg.type === 'init') {
                if (msg.width && msg.height) { screenW = msg.width; screenH = msg.height; sizeEl.textContent = `${msg.width}×${msg.height}`; }
                if (msg.codec && (!mediaSource || mediaSource.readyState === 'closed')) setupMSE(msg.codec);
            }
            return;
        }
        const buf = new Uint8Array(ev.data);
        // Init segment (ftyp) vs fragment (moof): re-init if a new ftyp arrives.
        const isInit = buf.length > 7 && buf[4] === 0x66 && buf[5] === 0x74 && buf[6] === 0x79 && buf[7] === 0x70; // 'ftyp'
        if (isInit) {
            if (!mediaSource || mediaSource.readyState === 'closed') setupMSE('avc1.64001e');
            queue = [buf]; // drop stale fragments on re-init
            pump();
            placeholder.style.display = 'none';
            return;
        }
        if (!sourceBuffer) { queue.push(buf); return; }
        // Keep the buffer short so latency stays low (drop old fragments).
        if (queue.length > 30) queue.splice(0, queue.length - 30);
        queue.push(buf);
        frames += 1; framesEl.textContent = frames;
        pump();
    };
}

function send(obj) { if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); }

function toDeviceCoords(ev) {
    const r = video.getBoundingClientRect();
    const x = Math.max(0, Math.min(screenW, Math.round((ev.clientX - r.left) / r.width * screenW)));
    const y = Math.max(0, Math.min(screenH, Math.round((ev.clientY - r.top) / r.height * screenH)));
    return { x, y };
}

video.addEventListener('pointerdown', (ev) => {
    if (!screenW) return;
    pointerDown = true;
    video.setPointerCapture(ev.pointerId);
    const { x, y } = toDeviceCoords(ev);
    send({ type: 'touch', action: 0, x, y }); // DOWN
    ev.preventDefault();
});
video.addEventListener('pointermove', (ev) => {
    if (!pointerDown || !screenW) return;
    const { x, y } = toDeviceCoords(ev);
    send({ type: 'touch', action: 2, x, y }); // MOVE
});
function pointerUp(ev) {
    if (!pointerDown) return;
    pointerDown = false;
    if (!screenW) return;
    const { x, y } = toDeviceCoords(ev);
    send({ type: 'touch', action: 1, x, y }); // UP
}
video.addEventListener('pointerup', pointerUp);
video.addEventListener('pointercancel', pointerUp);
video.addEventListener('wheel', (ev) => {
    if (!screenW) return;
    const { x, y } = toDeviceCoords(ev);
    send({ type: 'scroll', x, y, hScroll: 0, vScroll: -Math.sign(ev.deltaY) });
    ev.preventDefault();
}, { passive: false });
video.addEventListener('contextmenu', (ev) => ev.preventDefault());

document.addEventListener('keydown', (ev) => {
    if (document.activeElement === document.getElementById('typeText')) return;
    const code = KEYCODES[ev.key];
    if (code != null) { send({ type: 'keyTap', keycode: code }); ev.preventDefault(); }
    else if (ev.key && ev.key.length === 1) send({ type: 'text', text: ev.key });
});

document.querySelectorAll('[data-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
        const k = btn.dataset.key;
        if (k === 'rotate') send({ type: 'rotate' });
        else if (k === 'notifications') send({ type: 'notifications' });
        else if (k === 'power') send({ type: 'keyTap', keycode: 26 });
        else if (BUTTON_KEYS[k] != null) send({ type: 'keyTap', keycode: BUTTON_KEYS[k] });
    });
});
document.getElementById('fullscreenBtn').addEventListener('click', () => {
    const w = document.getElementById('screenWrap');
    if (document.fullscreenElement) document.exitFullscreen();
    else w.requestFullscreen?.();
});
document.getElementById('sendTextBtn').addEventListener('click', () => {
    const input = document.getElementById('typeText');
    if (input.value) { send({ type: 'text', text: input.value }); input.value = ''; }
});
startBtn.addEventListener('click', () => fetch('/api/start', { method: 'POST' }));
stopBtn.addEventListener('click', () => fetch('/api/stop', { method: 'POST' }));

fetch('/api/status').then(r => r.json()).then(setStatus).catch(() => {});
connect();

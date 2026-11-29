// test-server.js — end-to-end test of browser/server.js in --test-feed mode
// (no Android phone needed): starts the bridge, checks /api/status, opens a
// WebSocket, and asserts that an fMP4 init segment and video fragments arrive.
'use strict';
const assert = require('assert');
const { spawn } = require('child_process');
const path = require('path');

const PORT = 18099;
const server = spawn(process.execPath, [
    path.join(__dirname, '..', 'server.js'),
    '--port', String(PORT), '--no-open', '--test-feed', path.join(__dirname, 'test.h264'),
], { cwd: path.join(__dirname, '..') });
let done = false;
function finish(code) {
    if (done) return; done = true;
    server.kill();
    process.exit(code);
}
server.stderr.on('data', (d) => process.stderr.write(d));
const timeout = setTimeout(() => { console.error('TIMEOUT waiting for video'); finish(1); }, 20000);

(async () => {
    // Wait for the HTTP API to report running.
    for (let i = 0; i < 40; i++) {
        try {
            const res = await fetch(`http://127.0.0.1:${PORT}/api/status`);
            const st = await res.json();
            if (st.state === 'running') break;
        } catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 250));
    }
    const st = await (await fetch(`http://127.0.0.1:${PORT}/api/status`)).json();
    assert.strictEqual(st.state, 'running', 'bridge did not reach running state: ' + JSON.stringify(st));
    assert.strictEqual(st.codec, 'h264');

    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    let init = false, frags = 0, sawStatus = false;
    ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
            if (JSON.parse(ev.data).type === 'status') sawStatus = true;
            return;
        }
        ev.data.arrayBuffer().then((ab) => {
            const b = Buffer.from(ab);
            if (b.subarray(4, 8).toString() === 'ftyp') init = true;
            if (b.subarray(4, 8).toString() === 'moof') frags += 1;
        });
    };
    ws.onopen = () => ws.send(JSON.stringify({ type: 'touch', action: 0, x: 10, y: 20 }));
    await new Promise(r => setTimeout(r, 3000));
    assert(init, 'no fMP4 init segment received over WebSocket');
    assert(frags >= 10, 'too few video fragments: ' + frags);
    assert(sawStatus, 'no status message received');
    console.log(`Server test OK: init segment + ${frags} video fragments in 3s, status received`);
    clearTimeout(timeout);
    ws.close();
    finish(0);
})().catch((e) => { console.error(e); clearTimeout(timeout); finish(1); });

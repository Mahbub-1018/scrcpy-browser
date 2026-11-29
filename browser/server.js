// server.js — scrcpy-browser bridge (Node.js, zero npm dependencies).
//
// What it does:
//   1. Talks to the phone over ADB (USB first, Wi-Fi second), exactly like
//      the scrcpy client does: it pushes the official scrcpy-server jar
//      (Genymobile/scrcpy v5.0.1) to /data/local/tmp/scrcpy-server.jar and
//      runs it with `app_process`.
//   2. Opens an `adb reverse` tunnel (fallback: `adb forward`) so the
//      on-device server connects back to this process: video socket first,
//      then the control socket.
//   3. Parses the scrcpy video stream (64-byte device name, 4-byte codec id,
//      then 12-byte frame headers — see upstream app/src/demuxer.c) and
//      repackages the H.264 frames as fragmented MP4 (browser/mp4.js) for
//      playback in the browser via Media Source Extensions.
//   4. Serves the web UI on http://127.0.0.1:<port>/ and relays browser
//      input (touch / mouse / keyboard / buttons) back to the phone as
//      scrcpy control messages (browser/control.js).
//
// Audio is not forwarded in browser mode v1 (the server is started with
// audio=false); the desktop `scrcpy` command is unchanged and still has audio.
//
// Security: the web UI listens on 127.0.0.1 only. Anyone who can open that
// page on this PC can control the phone — do not expose the port publicly.
//
// Usage (see also scrcpy_browser.bat / scrcpy_browser.ps1):
//   node server.js [--port 8080] [--serial <serial>] [--wifi <ip[:5555]>]
//                  [--max-size 1920] [--bit-rate 8000000]
//                  [--adb <path-to-adb>] [--server-jar <path>]
//                  [--test-feed <file.h264>] [--no-open] [--help]

'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { H264Mp4Muxer, splitAnnexB } = require('./mp4');
const ctrl = require('./control');

const VERSION = '5.0.1';
const SERVER_JAR_SHA256 = '764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536';
const SERVER_JAR_URL = `https://github.com/Genymobile/scrcpy/releases/download/v${VERSION}/scrcpy-server-v${VERSION}`;
const DEFAULT_PORT = 8080;
const DEFAULT_TUNNEL_PORT = 27183;

function log(...a) { console.log(`[scrcpy-browser ${new Date().toISOString().slice(11, 19)}]`, ...a); }
function warn(...a) { console.warn('[scrcpy-browser] WARN:', ...a); }

// ---- CLI -----------------------------------------------------------------
function parseArgs(argv) {
    const o = { port: DEFAULT_PORT, maxSize: 1920, bitRate: 8000000, open: true, help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const next = () => argv[++i];
        if (a === '--port') o.port = parseInt(next(), 10);
        else if (a === '--serial') o.serial = next();
        else if (a === '--wifi') o.wifi = next();
        else if (a === '--max-size') o.maxSize = parseInt(next(), 10);
        else if (a === '--bit-rate') o.bitRate = parseInt(next(), 10);
        else if (a === '--adb') o.adb = next();
        else if (a === '--server-jar') o.serverJar = next();
        else if (a === '--test-feed') o.testFeed = next();
        else if (a === '--no-open') o.open = false;
        else if (a === '--help' || a === '-h') o.help = true;
        else { console.error('Unknown argument:', a); o.help = true; }
    }
    return o;
}

// ---- small process helpers ------------------------------------------------
function run(cmd, args, opts = {}) {
    return new Promise((resolve) => {
        execFile(cmd, args, { ...opts, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
            const errText = err && !stdout && !stderr ? String(err.message || err) : String(stderr || '');
            resolve({ code: err ? (err.code ?? 1) : 0, stdout: String(stdout || ''), stderr: errText });
        });
    });
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ---- minimal WebSocket server (RFC 6455, no dependencies) -----------------
class WsServer {
    constructor(httpServer) {
        this.clients = new Set();
        httpServer.on('upgrade', (req, socket, head) => {
            if (req.url !== '/ws') { socket.destroy(); return; }
            const key = (req.headers['sec-websocket-key'] || '').trim();
            if (!key) { socket.destroy(); return; }
            const accept = crypto.createHash('sha1')
                .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
            socket.write(
                'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
                `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
            const client = { socket, buf: Buffer.alloc(0), alive: true };
            this.clients.add(client);
            socket.on('data', (chunk) => this.onData(client, chunk));
            socket.on('close', () => { this.clients.delete(client); this.onClose?.(client); });
            socket.on('error', () => { this.clients.delete(client); });
            this.onOpen?.(client);
        });
    }
    onData(client, chunk) {
        client.buf = Buffer.concat([client.buf, chunk]);
        while (true) {
            if (client.buf.length < 2) return;
            const fin = (client.buf[0] & 0x80) !== 0;
            const op = client.buf[0] & 0x0f;
            const masked = (client.buf[1] & 0x80) !== 0;
            let len = client.buf[1] & 0x7f, off = 2;
            if (len === 126) { if (client.buf.length < 4) return; len = client.buf.readUInt16BE(2); off = 4; }
            else if (len === 127) { if (client.buf.length < 10) return; len = Number(client.buf.readBigUInt64BE(2)); off = 10; }
            const maskLen = masked ? 4 : 0;
            if (client.buf.length < off + maskLen + len) return;
            let payload = client.buf.subarray(off + maskLen, off + maskLen + len);
            if (masked) {
                const mask = client.buf.subarray(off, off + 4);
                const un = Buffer.alloc(payload.length);
                for (let i = 0; i < payload.length; i++) un[i] = payload[i] ^ mask[i % 4];
                payload = un;
            }
            client.buf = client.buf.subarray(off + maskLen + len);
            if (op === 9) { this.sendRaw(client, 0x8a, Buffer.alloc(0)); continue; } // ping -> pong
            if (op === 8) { client.socket.end(); continue; } // close
            if (op === 1 || op === 2) this.onMessage?.(client, op, payload, fin);
        }
    }
    frame(opcode, payload) {
        const len = payload.length;
        let head;
        if (len < 126) { head = Buffer.from([0x80 | opcode, len]); }
        else if (len < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(len, 2); }
        else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(len), 2); }
        return Buffer.concat([head, payload]);
    }
    sendRaw(client, opcode, payload) { try { client.socket.write(this.frame(opcode, payload)); } catch { /* closed */ } }
    sendText(client, text) { this.sendRaw(client, 0x01, Buffer.from(text, 'utf8')); }
    sendBinary(client, buf) { this.sendRaw(client, 0x02, buf); }
    broadcastBinary(buf) { for (const c of this.clients) this.sendBinary(c, buf); }
    broadcastText(text) { for (const c of this.clients) this.sendText(c, text); }
}

// ---- ADB ------------------------------------------------------------------
class Adb {
    constructor(adbPath) { this.adb = adbPath; }
    async cmd(args) { return run(this.adb, args); }
    async devices() {
        const r = await this.cmd(['devices']);
        if (r.code !== 0) throw new Error('adb devices failed: ' + r.stderr.trim());
        return r.stdout.split('\n').slice(1)
            .map(l => l.trim().split(/\s+/)).filter(p => p[1] === 'device').map(p => p[0]);
    }
    async startServer() { await this.cmd(['start-server']); }
    serialArgs(serial) { return serial ? ['-s', serial] : []; }
}

// ---- scrcpy server jar -----------------------------------------------------
async function findOrDownloadServerJar(opts, adbDir) {
    const candidates = [
        opts.serverJar,
        process.env.SCRCPY_SERVER_JAR,
        path.join(process.cwd(), 'scrcpy-server.jar'),
        path.join(__dirname, '..', 'scrcpy-server.jar'),
        path.join(__dirname, '..', 'server', 'scrcpy-server.jar'),
        path.join(adbDir || '', 'scrcpy-server'),
        path.join(process.cwd(), 'scrcpy-server'),
    ].filter(Boolean);
    for (const c of candidates) {
        if (c && fs.existsSync(c) && fs.statSync(c).isFile()) {
            log('Using scrcpy-server jar:', c);
            return c;
        }
    }
    // Download the official server binary and verify its SHA-256.
    const destDir = path.join(__dirname, '..', 'server');
    fs.mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, 'scrcpy-server.jar');
    if (fs.existsSync(dest)) {
        const h = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
        if (h === SERVER_JAR_SHA256) { log('Using cached scrcpy-server jar:', dest); return dest; }
        warn('Cached server jar has a wrong checksum, re-downloading');
    }
    log('Downloading official scrcpy-server v' + VERSION + ' from Genymobile/scrcpy ...');
    await new Promise((resolve, reject) => {
        const https = require('https');
        const file = fs.createWriteStream(dest);
        https.get(SERVER_JAR_URL, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                https.get(res.headers.location, (r2) => { r2.pipe(file); r2.on('end', resolve); r2.on('error', reject); });
                return;
            }
            if (res.statusCode !== 200) return reject(new Error('download failed: HTTP ' + res.statusCode));
            res.pipe(file); res.on('end', resolve); res.on('error', reject);
        }).on('error', reject);
    });
    const hash = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex');
    if (hash !== SERVER_JAR_SHA256) throw new Error(`scrcpy-server checksum mismatch: got ${hash}, expected ${SERVER_JAR_SHA256}. Refusing to use it.`);
    log('Downloaded and verified scrcpy-server jar (SHA-256 OK)');
    return dest;
}

async function findAdb(opts) {
    if (opts.adb && fs.existsSync(opts.adb)) return opts.adb;
    const names = process.platform === 'win32' ? ['adb.exe', 'adb'] : ['adb'];
    const dirs = [process.cwd(), path.join(process.cwd(), 'scrcpy-win64-v' + VERSION),
        path.join(process.cwd(), 'platform-tools'), __dirname];
    for (const dir of dirs) for (const n of names) {
        const p = path.join(dir, n);
        if (fs.existsSync(p)) return p;
    }
    const which = await run(process.platform === 'win32' ? 'where' : 'which', ['adb']);
    if (which.code === 0 && which.stdout.trim()) return which.stdout.trim().split(/\r?\n/)[0];
    return 'adb'; // hope it is on PATH
}

// ---- the bridge -------------------------------------------------------------
class Bridge {
    constructor(opts) {
        this.opts = opts;
        this.status = { state: 'idle', device: null, deviceName: null, width: 0, height: 0, codec: null, frames: 0, startedAt: null };
        this.clients = new Set();
        this.muxer = new H264Mp4Muxer();
        this.videoBuf = Buffer.alloc(0);
        this.videoPhase = 'meta'; // meta -> codec -> header -> packet
        this.pendingHeader = null;
        this.controlSocket = null;
        this.videoSocket = null;
        this.serverProc = null;
        this.tunnel = null; // { mode: 'reverse'|'forward', port, scid }
        this.stopping = false;
    }

    setStatus(patch) {
        Object.assign(this.status, patch);
        this.broadcastStatus();
    }
    broadcastStatus() {
        const msg = JSON.stringify({ type: 'status', ...this.status });
        this.ws?.broadcastText(msg);
    }

    async start() {
        if (this.status.state === 'starting' || this.status.state === 'running') return;
        this.setStatus({ state: 'starting', frames: 0 });
        try {
            if (this.opts.testFeed) { await this.startTestFeed(); return; }
            const adbPath = await findAdb(this.opts);
            this.adb = new Adb(adbPath);
            log('adb:', adbPath);
            const ver = await this.adb.cmd(['version']);
            if (ver.code !== 0) {
                throw new Error('adb was not found on this PC (' + (ver.stderr.trim() || 'adb not on PATH') + '). Run scripts\\fetch-upstream.ps1 first — it downloads the official scrcpy package, which includes adb — or install Android platform-tools and add adb to PATH.');
            }
            await this.adb.startServer();

            let serial = this.opts.serial;
            if (this.opts.wifi) {
                const target = this.opts.wifi.includes(':') ? this.opts.wifi : this.opts.wifi + ':5555';
                log('Connecting over Wi-Fi ADB to', target, '(phone must have TCP/IP ADB enabled, e.g. `adb tcpip 5555` over USB first)');
                const r = await this.adb.cmd(['connect', target]);
                log('adb connect:', r.stdout.trim() || r.stderr.trim());
                serial = target;
            }
            const devices = await this.adb.devices();
            if (devices.length === 0) {
                throw new Error('No Android device found. Connect the phone by USB with USB debugging on, allow the "Allow USB debugging?" prompt, then try again.');
            }
            if (serial && !devices.includes(serial)) {
                throw new Error(`Device ${serial} not found. Connected devices: ${devices.join(', ') || '(none)'}`);
            }
            serial = serial || devices[0];
            this.serial = serial;
            this.setStatus({ device: serial });

            const jar = await findOrDownloadServerJar(this.opts, path.dirname(adbPath));
            const r = await this.adb.cmd([...this.adb.serialArgs(serial), 'push', jar, '/data/local/tmp/scrcpy-server.jar']);
            if (r.code !== 0) throw new Error('Failed to push scrcpy-server to the phone: ' + r.stderr.trim());
            log('Pushed scrcpy-server to the phone');

            await this.openTunnel(serial);
            await this.launchServer(serial);
            this.setStatus({ state: 'running', startedAt: Date.now() });
            log('Mirroring started — open http://127.0.0.1:' + this.opts.port + '/ in your browser');
        } catch (e) {
            this.setStatus({ state: 'error', error: String(e.message || e) });
            log('ERROR:', e.message || e);
            await this.cleanup().catch(() => {});
        }
    }

    async openTunnel(serial) {
        const scid = Math.floor(Math.random() * 0x7fffffff);
        this.tunnel = { scid, mode: 'reverse', port: DEFAULT_TUNNEL_PORT };
        const socketName = `scrcpy_${scid.toString(16).padStart(8, '0')}`;
        this.socketName = socketName;
        // Listen first (the device server connects back to us).
        this.listener = net.createServer();
        await new Promise((resolve, reject) => {
            this.listener.once('error', reject);
            this.listener.listen(DEFAULT_TUNNEL_PORT, '127.0.0.1', resolve);
        });
        const sArgs = this.adb.serialArgs(serial);
        const rev = await this.adb.cmd([...sArgs, 'reverse', `localabstract:${socketName}`, `tcp:${DEFAULT_TUNNEL_PORT}`]);
        if (rev.code === 0) {
            log(`adb reverse: localabstract:${socketName} -> tcp:${DEFAULT_TUNNEL_PORT}`);
            return;
        }
        warn("'adb reverse' failed (" + rev.stderr.trim() + "), falling back to 'adb forward'");
        const fwd = await this.adb.cmd([...sArgs, 'forward', `tcp:${DEFAULT_TUNNEL_PORT}`, `localabstract:${socketName}`]);
        if (fwd.code !== 0) throw new Error('adb reverse and adb forward both failed: ' + fwd.stderr.trim());
        this.tunnel.mode = 'forward';
        log(`adb forward: tcp:${DEFAULT_TUNNEL_PORT} -> localabstract:${socketName}`);
    }

    waitForSocket(timeoutMs = 15000) {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('Timed out waiting for the phone to connect back (server did not start?)')), timeoutMs);
            this.listener.once('connection', (sock) => { clearTimeout(timer); resolve(sock); });
        });
    }

    async launchServer(serial) {
        const scid = this.tunnel.scid;
        const params = [
            `scid=${scid.toString(16).padStart(8, '0')}`,
            'log_level=info',
            'audio=false',
            'video_bit_rate=' + this.opts.bitRate,
            'max_size=' + this.opts.maxSize,
            'control=true',
        ];
        if (this.tunnel.mode === 'forward') params.push('tunnel_forward=true');
        const args = [...this.adb.serialArgs(serial), 'shell',
            'CLASSPATH=/data/local/tmp/scrcpy-server.jar', 'app_process', '/',
            'com.genymobile.scrcpy.Server', VERSION, ...params];
        log('Starting scrcpy-server on the phone (scid=' + scid.toString(16) + ')');
        this.serverProc = spawn(this.adb.adb, args, { stdio: ['ignore', 'pipe', 'pipe'] });
        this.serverProc.stdout.on('data', (d) => { const s = String(d).trim(); if (s) log('[phone]', s); });
        this.serverProc.stderr.on('data', (d) => { const s = String(d).trim(); if (s) log('[phone]', s); });

        // Video socket first, then control socket (upstream server.c order).
        this.videoSocket = await this.waitForSocket();
        this.controlSocket = await this.waitForSocket();
        this.controlSocket.setNoDelay(true);
        log('Phone connected: video + control sockets open');
        if (this.tunnel.mode === 'forward') {
            // In forward mode the server writes one dummy byte on the video
            // socket first (see DesktopConnection.java).
            this.videoPhase = 'dummy';
        }
        this.videoSocket.on('data', (chunk) => this.onVideoData(chunk));
        this.videoSocket.on('close', () => { if (!this.stopping) { log('Video socket closed by phone'); this.setStatus({ state: 'stopped', error: 'Phone disconnected' }); } });
        this.controlSocket.on('data', () => { /* device messages (e.g. clipboard) — ignored in v1 */ });
        this.controlSocket.on('error', () => {});
        this.videoSocket.on('error', () => {});
    }

    onVideoData(chunk) {
        this.videoBuf = Buffer.concat([this.videoBuf, chunk]);
        for (;;) {
            if (this.videoPhase === 'dummy') {
                if (this.videoBuf.length < 1) return;
                this.videoBuf = this.videoBuf.subarray(1);
                this.videoPhase = 'meta';
            }
            if (this.videoPhase === 'meta') {
                if (this.videoBuf.length < 64) return;
                const name = this.videoBuf.subarray(0, 64).toString('utf8').replace(/\0.*$/, '').trim();
                this.videoBuf = this.videoBuf.subarray(64);
                this.setStatus({ deviceName: name || this.serial });
                log('Device:', name || this.serial);
                this.videoPhase = 'codec';
            }
            if (this.videoPhase === 'codec') {
                if (this.videoBuf.length < 4) return;
                const codecId = this.videoBuf.readUInt32BE(0);
                this.videoBuf = this.videoBuf.subarray(4);
                const idStr = Buffer.alloc(4); idStr.writeUInt32BE(codecId, 0);
                const name = idStr.toString('ascii');
                if (name !== 'h264') {
                    this.setStatus({ state: 'error', error: 'Unsupported video codec from phone: ' + name + ' (browser mode needs H.264)' });
                    return;
                }
                this.setStatus({ codec: name });
                log('Video codec: H.264');
                this.videoPhase = 'header';
            }
            if (this.videoPhase === 'header') {
                if (this.videoBuf.length < 12) return;
                const header = this.videoBuf.subarray(0, 12);
                this.videoBuf = this.videoBuf.subarray(12);
                const ptsFlags = header.readBigUInt64BE(0);
                const size = header.readUInt32BE(8);
                if (header[0] & 0x80) {
                    // Session packet: width/height, no payload.
                    const w = header.readUInt32BE(4), h = header.readUInt32BE(8);
                    this.muxer.setSession(w, h);
                    this.setStatus({ width: w, height: h });
                    log(`Video size: ${w}x${h}`);
                    continue;
                }
                this.pendingHeader = { ptsFlags, size, isConfig: (ptsFlags & (1n << 62n)) !== 0n, isKey: (ptsFlags & (1n << 61n)) !== 0n, ptsUs: Number(ptsFlags & ((1n << 61n) - 1n)) };
                this.videoPhase = 'packet';
            }
            if (this.videoPhase === 'packet') {
                if (this.videoBuf.length < this.pendingHeader.size) return;
                const packet = this.videoBuf.subarray(0, this.pendingHeader.size);
                this.videoBuf = this.videoBuf.subarray(this.pendingHeader.size);
                this.onVideoPacket(packet, this.pendingHeader);
                this.pendingHeader = null;
                this.videoPhase = 'header';
            }
        }
    }

    onVideoPacket(packet, hdr) {
        if (hdr.isConfig) {
            if (this.muxer.setConfig(packet) && this.muxer.initSegment) {
                this.ws?.broadcastBinary(this.muxer.initSegment);
                this.broadcastStatus();
            }
            return;
        }
        const frag = this.muxer.pushFrame(packet, hdr.ptsUs, hdr.isKey);
        if (frag) {
            this.status.frames += 1;
            this.ws?.broadcastBinary(frag);
        }
    }

    // ---- test feed (no phone): stream a local .h264 file as fake video ----
    async startTestFeed() {
        const file = this.opts.testFeed;
        if (!fs.existsSync(file)) throw new Error('Test feed file not found: ' + file);
        const annex = fs.readFileSync(file);
        const nals = splitAnnexB(annex);
        const sps = nals.find(n => (n[0] & 0x1f) === 7);
        const pps = nals.find(n => (n[0] & 0x1f) === 8);
        this.muxer.setSession(640, 360);
        if (sps && pps) {
            const cfg = Buffer.concat([Buffer.from([0, 0, 0, 1]), sps, Buffer.from([0, 0, 0, 1]), pps]);
            this.muxer.setConfig(cfg);
        }
        this.setStatus({ state: 'running', device: 'test-feed', deviceName: 'Test feed (no phone)', width: 640, height: 360, codec: 'h264', startedAt: Date.now() });
        log('Test-feed mode: streaming', file, '— no phone needed. Control messages are logged, not sent.');
        // Group into frames like a real encoder would, 30 fps.
        const frames = [];
        let cur = [];
        for (const nal of nals) {
            const t = nal[0] & 0x1f;
            if (t === 9) { if (cur.length) frames.push(cur); cur = []; continue; }
            if ((t === 1 || t === 5) && cur.some(n => (n[0] & 0x1f) === 1 || (n[0] & 0x1f) === 5)) { frames.push(cur); cur = []; }
            cur.push(nal);
        }
        if (cur.length) frames.push(cur);
        let i = 0;
        const tick = () => {
            if (this.stopping || this.status.state !== 'running') return;
            const f = frames[i % frames.length];
            const isKey = f.some(n => (n[0] & 0x1f) === 5);
            const packet = Buffer.concat(f.map(n => Buffer.concat([Buffer.from([0, 0, 0, 1]), n])));
            const frag = this.muxer.pushFrame(packet, Math.round(i * 1000000 / 30), isKey);
            if (frag) { this.status.frames += 1; this.ws?.broadcastBinary(frag); }
            i++;
            setTimeout(tick, 33);
        };
        // Send the init segment to browsers as soon as they connect (see WS handler).
        tick();
    }

    handleControlMessage(client, payload) {
        let msg;
        try { msg = JSON.parse(payload.toString('utf8')); } catch { return; }
        if (this.opts.testFeed) { log('[test-feed] control:', JSON.stringify(msg)); return; }
        if (!this.controlSocket || this.controlSocket.destroyed) return;
        try {
            let buf = null;
            switch (msg.type) {
                case 'touch': {
                    const { action, x, y } = msg;
                    buf = ctrl.encodeTouch(action, ctrl.POINTER_ID_FINGER, x, y, this.status.width, this.status.height, 1.0, 0, action === 0 ? 1 : 0);
                    break;
                }
                case 'key': buf = ctrl.encodeKeycode(msg.action ?? 0, msg.keycode, 0, 0); break;
                case 'keyTap': {
                    this.controlSocket.write(ctrl.encodeKeycode(0, msg.keycode));
                    buf = ctrl.encodeKeycode(1, msg.keycode);
                    break;
                }
                case 'text': buf = ctrl.encodeText(msg.text || ''); break;
                case 'scroll': buf = ctrl.encodeScroll(msg.x, msg.y, this.status.width, this.status.height, msg.hScroll || 0, msg.vScroll || 0); break;
                case 'back': buf = ctrl.encodeBackOrScreenOn(0); break;
                case 'power': buf = ctrl.encodeSetDisplayPower(!!msg.on); break;
                case 'rotate': buf = ctrl.encodeSimple(ctrl.TYPE.ROTATE_DEVICE); break;
                case 'notifications': buf = ctrl.encodeSimple(ctrl.TYPE.EXPAND_NOTIFICATION_PANEL); break;
                case 'home': buf = ctrl.encodeKeycode(0, ctrl.KEYCODE.HOME); this.controlSocket.write(buf); buf = ctrl.encodeKeycode(1, ctrl.KEYCODE.HOME); break;
                default: return;
            }
            if (buf) this.controlSocket.write(buf);
        } catch (e) { warn('control send failed:', e.message); }
    }

    async stop() {
        this.stopping = true;
        await this.cleanup();
        this.stopping = false;
        this.setStatus({ state: 'stopped' });
    }

    async cleanup() {
        try { this.serverProc?.kill(); } catch {}
        try { this.videoSocket?.destroy(); } catch {}
        try { this.controlSocket?.destroy(); } catch {}
        try { this.listener?.close(); } catch {}
        if (this.adb && this.serial && this.tunnel) {
            const args = this.adb.serialArgs(this.serial);
            if (this.tunnel.mode === 'reverse') await this.adb.cmd([...args, 'reverse', '--remove', `localabstract:${this.socketName}`]).catch(() => {});
            else await this.adb.cmd([...args, 'forward', '--remove', `tcp:${this.tunnel.port}`]).catch(() => {});
        }
        const tail = this.muxer.flush();
        if (tail) this.ws?.broadcastBinary(tail);
    }
}

// ---- HTTP + WebSocket --------------------------------------------------------
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
        console.log(`scrcpy-browser — phone screen in a web browser window (scrcpy ${VERSION} + browser mode)

  scrcpy          normal desktop window (unchanged, official scrcpy)
  scrcpy_browser  this tool: phone screen in a web browser window

Usage:
  node browser/server.js [options]
  Options:
    --port <n>        web UI port (default ${DEFAULT_PORT})
    --serial <s>      ADB device serial (default: first USB device)
    --wifi <ip[:5555]> connect over Wi-Fi ADB instead of USB
    --max-size <n>    video max size, default 1920
    --bit-rate <n>    video bit rate, default 8000000
    --adb <path>      path to adb
    --server-jar <p>  path to scrcpy-server jar (else auto-downloaded + SHA-256 checked)
    --test-feed <f>   stream a local .h264 file instead of a phone (no device needed)
    --no-open         do not open the browser automatically
    --help            show this help`);
        process.exit(0);
    }

    const bridge = new Bridge(opts);
    const publicDir = path.join(__dirname, 'public');
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname === '/api/status') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(bridge.status));
            return;
        }
        if (url.pathname === '/api/start' && req.method === 'POST') { bridge.start(); res.writeHead(202); res.end('{}'); return; }
        if (url.pathname === '/api/stop' && req.method === 'POST') { bridge.stop(); res.writeHead(202); res.end('{}'); return; }
        if (url.pathname === '/api/devices') {
            (async () => {
                try {
                    const adbPath = await findAdb(opts);
                    const adb = new Adb(adbPath);
                    await adb.startServer();
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ devices: await adb.devices() }));
                } catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: String(e.message || e) })); }
            })();
            return;
        }
        let file = url.pathname === '/' ? 'index.html' : url.pathname.replace(/^\//, '');
        file = path.normalize(path.join(publicDir, file));
        if (!file.startsWith(publicDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
            res.writeHead(404); res.end('Not found'); return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });

    const ws = new WsServer(server);
    bridge.ws = ws;
    ws.onOpen = (client) => {
        // New browser tab: (re)send the init segment so it can start decoding.
        if (bridge.muxer.initSegment) ws.sendBinary(client, bridge.muxer.initSegment);
        ws.sendText(client, JSON.stringify({ type: 'status', ...bridge.status }));
        ws.sendText(client, JSON.stringify({ type: 'init', codec: bridge.muxer.codecString(), width: bridge.status.width, height: bridge.status.height }));
    };
    ws.onMessage = (client, op, payload) => {
        if (op === 1) bridge.handleControlMessage(client, payload);
    };

    server.listen(opts.port, '127.0.0.1', () => {
        log(`Web UI: http://127.0.0.1:${opts.port}/  (listens on localhost only)`);
        log('Waiting for a browser tab — mirroring starts when you press Start, or automatically if a device is connected.');
        if (opts.open && process.platform) {
            const url = `http://127.0.0.1:${opts.port}/`;
            const opener = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
                : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
            spawn(opener[0], opener[1], { stdio: 'ignore', detached: true }).unref();
        }
    });

    // Auto-start mirroring shortly after launch (device flow), unless the
    // user only wants the page up first. Test-feed starts immediately too.
    setTimeout(() => bridge.start(), 500);

    const shutdown = async () => { log('Shutting down...'); await bridge.stop(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 2000); };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}

if (require.main === module) main().catch((e) => { console.error('Fatal:', e); process.exit(1); });
module.exports = { Bridge, WsServer };

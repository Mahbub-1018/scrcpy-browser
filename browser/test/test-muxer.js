// test-muxer.js — feed a real H.264 stream through H264Mp4Muxer as if it
// came from the scrcpy server, write a fragmented MP4, and verify it with
// ffprobe. Also checks control-message encodings against the sizes in
// upstream app/src/control_msg.c.
//
// Usage:
//   node test/test-muxer.js            (generates its own test stream with ffmpeg)
//   node test/test-muxer.js file.h264  (use an existing Annex B stream)
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const assert = require('assert');
const { H264Mp4Muxer, splitAnnexB } = require('../mp4');
const ctrl = require('../control');

const dir = __dirname;
const h264 = process.argv[2] || path.join(dir, 'test.h264');
const outMp4 = path.join(dir, 'test.mp4');

if (!fs.existsSync(h264)) {
    console.log('Generating test H.264 stream with ffmpeg (640x360, 30fps, 2s)...');
    spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30:duration=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-bf', '0', h264], { stdio: 'inherit' });
}
const annex = fs.readFileSync(h264);
const nals = splitAnnexB(annex);
assert(nals.length > 30, 'expected many NAL units, got ' + nals.length);
console.log(`Annex B stream: ${annex.length} bytes, ${nals.length} NAL units`);

// Group NALs into frames the way a MediaCodec encoder emits them:
// a new frame starts at an AUD (9) or at a slice (1/5) after a config.
const frames = [];
let cur = [];
for (const nal of nals) {
    const type = nal[0] & 0x1f;
    if (type === 9) { if (cur.length) frames.push(cur); cur = []; continue; }
    if ((type === 1 || type === 5) && cur.some(n => (n[0] & 0x1f) === 1 || (n[0] & 0x1f) === 5)) {
        frames.push(cur); cur = [];
    }
    cur.push(nal);
}
if (cur.length) frames.push(cur);
console.log(`Grouped into ${frames.length} frames`);

// Simulate scrcpy packets: first a config packet (SPS+PPS), then frames.
const muxer = new H264Mp4Muxer();
muxer.setSession(640, 360);
const sps = nals.find(n => (n[0] & 0x1f) === 7);
const pps = nals.find(n => (n[0] & 0x1f) === 8);
assert(sps && pps, 'SPS/PPS not found in test stream');
const configPacket = Buffer.concat([
    Buffer.from([0, 0, 0, 1]), sps, Buffer.from([0, 0, 0, 1]), pps,
]);
assert(muxer.setConfig(configPacket), 'init segment not produced');
assert(muxer.initSegment, 'init segment missing');
console.log('Init segment:', muxer.initSegment.length, 'bytes, codec:', muxer.codecString());

const chunks = [muxer.initSegment];
let keyframes = 0;
frames.forEach((frameNals, i) => {
    const isKey = frameNals.some(n => (n[0] & 0x1f) === 5);
    if (isKey) keyframes++;
    const packet = Buffer.concat(frameNals.map(n => Buffer.concat([Buffer.from([0, 0, 0, 1]), n])));
    const ptsUs = Math.round(i * (1000000 / 30));
    const frag = muxer.pushFrame(packet, ptsUs, isKey);
    if (frag) chunks.push(frag);
});
const tail = muxer.flush();
if (tail) chunks.push(tail);
fs.writeFileSync(outMp4, Buffer.concat(chunks));
console.log(`Wrote ${outMp4}: ${chunks.length} fragments, ${keyframes} keyframes`);

// Verify with ffprobe + a full decode (duration in the header is 0 for
// fragmented MP4, so frame count from decoding is the real check).
const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-show_format', '-of', 'json', outMp4], { encoding: 'utf8' }));
const video = probe.streams.find(s => s.codec_type === 'video');
assert(video, 'no video stream in output');
assert.strictEqual(video.codec_name, 'h264', 'codec is ' + video.codec_name);
assert.strictEqual(video.width, 640);
assert.strictEqual(video.height, 360);
const readFrames = parseInt(video.nb_read_frames || '0', 10);
assert(readFrames >= 50, 'decoded too few frames: ' + readFrames);
console.log(`ffprobe OK: ${video.codec_name} ${video.width}x${video.height}, ${readFrames} frames decoded`);

// ---- control-message encoding checks (sizes from control_msg.c) ----
assert.strictEqual(ctrl.encodeKeycode(0, 4).length, 14, 'keycode msg must be 14 bytes');
assert.strictEqual(ctrl.encodeTouch(0, -2n, 100, 200, 1080, 2400).length, 32, 'touch msg must be 32 bytes');
assert.strictEqual(ctrl.encodeText('hi').length, 1 + 4 + 2, 'text msg size');
assert.strictEqual(ctrl.encodeScroll(0, 0, 1080, 2400, 0, -1).length, 1 + 12 + 2 + 2 + 4, 'scroll msg size');
assert.strictEqual(ctrl.encodeSimple(11).length, 1, 'simple msg size');
assert.strictEqual(ctrl.encodeBackOrScreenOn(0).length, 2, 'back msg size');
const touch = ctrl.encodeTouch(0, -2n, 100, 200, 1080, 2400);
assert.strictEqual(touch[0], 2, 'touch type byte');
assert.strictEqual(touch.readInt32BE(10), 100, 'touch x');
assert.strictEqual(touch.readUInt16BE(18), 1080, 'touch screen width');
assert.strictEqual(touch.readUInt16BE(22), 0xffff, 'touch pressure 1.0');
console.log('Control encoding OK: keycode 14B, touch 32B, text/scroll/back sizes match upstream');
console.log('ALL TESTS PASSED');

# scrcpy-browser

**scrcpy, with one extra feature: open the phone screen in a web browser window.**

Normal scrcpy shows your Android phone in a desktop window. This project keeps
that exactly as it is — and adds a second command, `scrcpy_browser`, which
shows the same phone screen in a web browser window instead, with the same
mirroring and control (tap, swipe, type, back/home/volume) through the browser.

That matters when the thing using the phone is itself in the browser — for
example a browser-based AI assistant, which cannot control your PC's desktop
window but *can* use your PC's browser.

## The two commands

| Command | What you get |
|---|---|
| `scrcpy` | The usual scrcpy desktop window. Unchanged. |
| `scrcpy_browser` | The phone screen in a web browser window (`http://127.0.0.1:8080/`). Same mirroring and control, through the browser. |

## Quick start (Windows)

1. **Install Node.js LTS** (18 or newer) from <https://nodejs.org/> — the
   browser bridge runs on Node.js and needs no other install.
2. **Download official scrcpy** (this also gives you `adb`):
   right-click `scripts\fetch-upstream.ps1` → **Run with PowerShell**.
   It downloads `scrcpy-win64-v5.0.1.zip` from the only official source,
   <https://github.com/Genymobile/scrcpy>, and verifies its SHA-256.
3. **On the phone:** Settings → Developer options → turn on **USB debugging**,
   plug the phone in by USB, and tap **Allow** on the "Allow USB debugging?"
   prompt.
4. **Desktop mode (unchanged):**
   ```cmd
   scrcpy
   ```
5. **Browser mode (the new feature):**
   ```cmd
   scrcpy_browser
   ```
   Your default browser opens at <http://127.0.0.1:8080/> showing the phone
   screen. Tap / drag on the video to touch the phone, type on your keyboard
   to type on the phone, and use the on-screen buttons for Back, Home,
   Recent apps, Power and Volume.

### Wi-Fi instead of USB

```cmd
scrcpy_browser --wifi 192.168.1.10
```

The phone must already have TCP/IP ADB enabled — the usual way is to connect
once by USB and run `adb tcpip 5555`, then unplug and use `--wifi`.

### Other useful options

```cmd
scrcpy_browser --serial <device-serial>   :: pick one phone when several are connected
scrcpy_browser --port 8080                :: web UI port (default 8080)
scrcpy_browser --max-size 1920            :: video max size (default 1920)
scrcpy_browser --bit-rate 8000000         :: video bit rate (default 8 Mbps)
scrcpy_browser --help                     :: all options
```

## How browser mode works

```
phone ──USB / Wi-Fi ADB──> bridge on your PC (Node.js, browser/server.js)
        scrcpy-server (official, on the phone)
              │  H.264 video + control messages (scrcpy protocol)
              ▼
        bridge repackages H.264 as fragmented MP4
              ▼
        your browser (Media Source Extensions) ◀── tap / keys ──▶ phone
```

The bridge does not re-implement scrcpy's mirroring: it starts the **official
scrcpy-server** (Genymobile/scrcpy v5.0.1, `scrcpy-server-v5.0.1`,
SHA-256 `764eb6f7…bc536`, downloaded from the official release if it is not
already present) on the phone over ADB, exactly like the scrcpy client does —
`adb push` + `app_process` + an `adb reverse` tunnel (with `adb forward` as
fallback). It then:

- reads the video stream (device name, H.264 codec id, 12-byte frame headers —
  see upstream `app/src/demuxer.c`) and repackages it as fragmented MP4
  (`browser/mp4.js`) for playback in the browser;
- sends browser input back as scrcpy control messages (`browser/control.js`):
  touch (down/move/up), scroll, keycodes, text, back/home/power, rotate,
  notifications.

No account, no internet, no app installed on the phone, no root needed — same
as scrcpy. The web UI listens on `127.0.0.1` only: anyone who can open that
page on your PC can control your phone, so do not expose the port.

## What is upstream, and what is new here

- **Upstream (not written by this project):** all of scrcpy itself — the
  desktop client and the on-device server — by Romain Vimont / Genymobile,
  Apache-2.0. See [`UPSTREAM.md`](UPSTREAM.md) and [`NOTICE.md`](NOTICE.md).
  The upstream source is **not** vendored in this repo; if you want it,
  clone it yourself: `git clone --branch v5.0.1 https://github.com/Genymobile/scrcpy.git upstream`.
  The release binaries are downloaded from the official release page.
- **New in this project (by Mahbub-1018):** everything under `browser/`
  (the Node.js bridge, the H.264 → fMP4 muxer, the control-message encoder,
  the web UI), the `scrcpy_browser` launchers, and `scripts/fetch-upstream.*`.

## Limitations (browser mode v1)

- **Video only — no audio** in the browser yet. The server is started with
  `audio=false`. For audio, use desktop `scrcpy`.
- **H.264 only.** If a phone cannot encode H.264, browser mode reports an
  error instead of falling back to another codec.
- **Tested without a real phone so far** (see below). The ADB/server handshake
  follows upstream scrcpy's code paths, but it has not yet been run against a
  physical device. If it fails on your phone, please open an issue with the
  bridge log and your phone model / Android version.

## Testing (no phone needed)

```cmd
npm test
```

This runs two tests, both verified on 2026-11-29:

1. `browser/test/test-muxer.js` — feeds a real H.264 stream (generated with
   ffmpeg) through the fMP4 muxer; the output is verified with `ffprobe`
   (H.264, 640×360, **60/60 frames decoded**) and the control-message
   encodings are checked against upstream byte sizes.
2. `browser/test/test-server.js` — starts the bridge in `--test-feed` mode
   (it streams a local `.h264` file as if it were a phone), checks
   `/api/status`, and asserts that a WebSocket client receives an fMP4 init
   segment plus video fragments.

To try the UI without a phone:

```cmd
node browser\server.js --test-feed browser\test\test.h264 --no-open
```

then open <http://127.0.0.1:8080/> — you will see the test video playing in
the phone frame. Control messages are logged, not sent anywhere.

## Building scrcpy itself

You do **not** need to build scrcpy to use this project — the official
release binaries are downloaded by `scripts/fetch-upstream.ps1`. If you want
to build upstream scrcpy from source, clone the upstream repo (see
`UPSTREAM.md`) and follow its own instructions in `doc/build.md`.

## License

Apache License 2.0 — see [`LICENSE`](LICENSE). Upstream scrcpy is also
Apache-2.0; see [`NOTICE.md`](NOTICE.md) for attribution.

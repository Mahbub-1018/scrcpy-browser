# Upstream: scrcpy by Genymobile

This project is a modification of **scrcpy** — "Display and control your
Android device" — written by Romain Vimont at Genymobile.

- Upstream repository: <https://github.com/Genymobile/scrcpy>
- Upstream version used here: **v5.0.1** (released 2026-10-08)
- Upstream license: **Apache License 2.0** (see `LICENSE`)
- The upstream source is **not vendored** in this repository. To get it:
  `git clone --branch v5.0.1 https://github.com/Genymobile/scrcpy.git upstream`
- The official release binaries used at runtime are downloaded from
  <https://github.com/Genymobile/scrcpy/releases/tag/v5.0.1> and verified
  against the SHA-256 sums published there (`SHA256SUMS.txt`):
  - `scrcpy-win64-v5.0.1.zip` — `b12a2c4ee8be317422451fc7dcf8ee20a71b5ea7ef9ad73ddd825a25316227a5`
  - `scrcpy-server-v5.0.1` — `764eb6f79811d5211fe9df341120882ba9994c7a61b897d7bf3fb662e53bc536`

## What is upstream, what is new

Upstream scrcpy provides: the desktop client (C/SDL), the on-device server
(Java, `com.genymobile.scrcpy.Server`), the video/control protocols, and ADB
handling. None of that code was rewritten here.

New in this project (see `browser/` and the launchers):

- A Node.js bridge (`browser/server.js`) that starts the official
  scrcpy-server over ADB, reads its H.264 stream, and serves it to a browser.
- An H.264 Annex B → fragmented MP4 muxer (`browser/mp4.js`) for playback
  via Media Source Extensions.
- A scrcpy control-message encoder (`browser/control.js`) so browser input
  (touch, keys, text, buttons) reaches the phone as scrcpy control messages.
- A web UI (`browser/public/`) and the `scrcpy_browser` launchers.

The desktop `scrcpy` command is unchanged upstream scrcpy.

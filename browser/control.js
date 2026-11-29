// control.js — Encode scrcpy control messages (binary protocol).
//
// Format is defined by upstream server:
//   server/src/main/java/com/genymobile/scrcpy/control/ControlMessageReader.java
// and the C client:
//   app/src/control_msg.c  (sc_control_msg_serialize)
//
// All integers are big-endian. Message types (v5.0.1):
//   0 inject keycode | 1 inject text | 2 inject touch | 3 inject scroll
//   4 back-or-screen-on | 5 expand notifications | 6 expand settings
//   7 collapse panels | 8 get clipboard | 9 set clipboard
//   10 set display power | 11 rotate device | 17 reset video
//
// Android keycodes used by the browser UI (standard android.view.KeyEvent):
//   BACK=4 HOME=3 APP_SWITCH=187 MENU=82 POWER=26 VOLUME_UP=24 VOLUME_DOWN=25
//   ENTER=66 DEL=67 TAB=61 ESCAPE=111 DPAD_*: UP=19 DOWN=20 LEFT=21 RIGHT=22
// MotionEvent actions: DOWN=0 UP=1 MOVE=2 CANCEL=3
// KeyEvent actions: DOWN=0 UP=1
// Pointer ids (upstream app/src/control_msg.h): MOUSE=-1, GENERIC_FINGER=-2.
// The browser uses GENERIC_FINGER (-2) for touch/pointer input.

'use strict';

const TYPE = {
    INJECT_KEYCODE: 0,
    INJECT_TEXT: 1,
    INJECT_TOUCH_EVENT: 2,
    INJECT_SCROLL_EVENT: 3,
    BACK_OR_SCREEN_ON: 4,
    EXPAND_NOTIFICATION_PANEL: 5,
    EXPAND_SETTINGS_PANEL: 6,
    COLLAPSE_PANELS: 7,
    GET_CLIPBOARD: 8,
    SET_CLIPBOARD: 9,
    SET_DISPLAY_POWER: 10,
    ROTATE_DEVICE: 11,
    RESET_VIDEO: 17,
};

const KEYCODE = {
    HOME: 3, BACK: 4, MENU: 82, POWER: 26,
    VOLUME_UP: 24, VOLUME_DOWN: 25,
    ENTER: 66, DEL: 67, TAB: 61, ESCAPE: 111, SPACE: 62,
    DPAD_UP: 19, DPAD_DOWN: 20, DPAD_LEFT: 21, DPAD_RIGHT: 22, DPAD_CENTER: 23,
};

const ACTION = { DOWN: 0, UP: 1, MOVE: 2, CANCEL: 3 };
const POINTER_ID_FINGER = -2n; // GENERIC_FINGER

function u8(v) { const b = Buffer.alloc(1); b.writeUInt8(v & 0xff, 0); return b; }
function i32(v) { const b = Buffer.alloc(4); b.writeInt32BE(v | 0, 0); return b; }
function i64(v) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(v), 0); return b; }
function u16(v) { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff, 0); return b; }

function encodePosition(x, y, screenWidth, screenHeight) {
    return Buffer.concat([i32(x), i32(y), u16(screenWidth), u16(screenHeight)]);
}

function encodeKeycode(action, keycode, repeat = 0, metaState = 0) {
    return Buffer.concat([u8(TYPE.INJECT_KEYCODE), u8(action), i32(keycode), i32(repeat), i32(metaState)]);
}

function encodeText(text) {
    const data = Buffer.from(String(text).slice(0, 300), 'utf8');
    return Buffer.concat([u8(TYPE.INJECT_TEXT), i32(data.length), data]);
}

function encodeTouch(action, pointerId, x, y, screenWidth, screenHeight, pressure = 1.0, actionButton = 0, buttons = 0) {
    // pressure: u16 fixed point, 0xffff == 1.0 (see Binary.u16FixedPointToFloat)
    const p = pressure >= 1 ? 0xffff : Math.max(0, Math.round(pressure * 65536));
    return Buffer.concat([
        u8(TYPE.INJECT_TOUCH_EVENT), u8(action), i64(pointerId),
        encodePosition(x, y, screenWidth, screenHeight),
        u16(p), i32(actionButton), i32(buttons),
    ]);
}

function encodeScroll(x, y, screenWidth, screenHeight, hScroll, vScroll, buttons = 0) {
    // scroll values are i16 fixed point over [-16, 16]
    const enc = (v) => {
        const q = Math.max(-32768, Math.min(32767, Math.round((v / 16) * 32768)));
        const b = Buffer.alloc(2); b.writeInt16BE(q, 0); return b;
    };
    return Buffer.concat([
        u8(TYPE.INJECT_SCROLL_EVENT),
        encodePosition(x, y, screenWidth, screenHeight),
        enc(hScroll), enc(vScroll), i32(buttons),
    ]);
}

function encodeSimple(type) { return Buffer.from([type]); }
function encodeBackOrScreenOn(action) { return Buffer.concat([u8(TYPE.BACK_OR_SCREEN_ON), u8(action)]); }
function encodeSetDisplayPower(on) { return Buffer.concat([u8(TYPE.SET_DISPLAY_POWER), u8(on ? 1 : 0)]); }

function encodeSetClipboard(sequence, text, paste) {
    const data = Buffer.from(String(text), 'utf8');
    return Buffer.concat([u8(TYPE.SET_CLIPBOARD), i64(sequence), u8(paste ? 1 : 0), i32(data.length), data]);
}

module.exports = {
    TYPE, KEYCODE, ACTION, POINTER_ID_FINGER,
    encodeKeycode, encodeText, encodeTouch, encodeScroll,
    encodeSimple, encodeBackOrScreenOn, encodeSetDisplayPower, encodeSetClipboard,
};

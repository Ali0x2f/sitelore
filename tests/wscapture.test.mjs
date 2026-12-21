// content/wscapture.js in a VM with a fake WebSocket and a stand-in for Firefox's exportFunction.
// It checks the hook logic (not Xray behaviour, which only real Firefox has).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function makeWorld() {
  const sent = [];
  class FakeEventTarget {
    constructor() { this._l = {}; }
    addEventListener(type, fn) { (this._l[type] ||= []).push(fn); }
    dispatch(type, ev) { for (const fn of this._l[type] || []) fn(ev); const h = this['on' + type]; if (typeof h === 'function') h(ev); }
  }
  class FakeWebSocket extends FakeEventTarget {
    constructor(url) { super(); this.url = url; this.protocol = ''; this._onmessage = null; this.wire = []; }
    send(d) { this.wire.push(d); }
    get onmessage() { return this._onmessage; }
    set onmessage(v) { this._onmessage = v; }
    get onopen() { return this._onopen; }
    set onopen(v) { this._onopen = v; }
  }
  // dispatch reads the onmessage handler through the (possibly redefined) accessor
  FakeWebSocket.prototype.dispatch = function (type, ev) { for (const fn of this._l[type] || []) fn(ev); const h = type === 'message' ? this.onmessage : null; if (typeof h === 'function') h(ev); };
  const timers = [];
  const window = {
    WebSocket: FakeWebSocket, EventTarget: FakeEventTarget,
    addEventListener() {},
  };
  window.wrappedJSObject = window;
  const ctx = {
    window, location: { href: 'https://chat.test/room' }, TextDecoder, Uint8Array, Date, Math, String, Object, Reflect, JSON, WeakMap,
    exportFunction: (fn, target, opts) => { if (opts?.defineAs) target[opts.defineAs] = fn; return fn; },
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    browser: { runtime: { sendMessage: (m) => { sent.push(m); return Promise.resolve(); } } },
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../content/wscapture.js', import.meta.url), 'utf8'), ctx);
  const flush = () => { while (timers.length) timers.shift()(); };
  return { WS: FakeWebSocket, sent, flush };
}

test('records sent and received frames without changing them', () => {
  const { WS, sent, flush } = makeWorld();
  const ws = new WS('wss://chat.test/socket');
  const got = [];
  ws.onmessage = (e) => got.push(e.data); // the page's own handler
  ws.send('{"type":"join","room":"a"}');
  ws.dispatch('message', { data: '{"type":"msg","text":"hi"}' });
  flush();
  assert.deepEqual(ws.wire, ['{"type":"join","room":"a"}'], 'page message reached the wire unchanged');
  assert.deepEqual(got, ['{"type":"msg","text":"hi"}'], 'page handler still receives messages');
  const frames = sent.flatMap((m) => m.frames);
  assert.deepEqual(frames.map((f) => [f.dir, f.data]), [['out', '{"type":"join","room":"a"}'], ['in', '{"type":"msg","text":"hi"}']]);
  assert.equal(sent[0].sockets[0].url, 'wss://chat.test/socket');
});

test('sockets that only listen (no send) are hooked through addEventListener', () => {
  const { WS, sent, flush } = makeWorld();
  const ws = new WS('wss://feed.test/prices');
  ws.addEventListener('message', () => {});
  ws.dispatch('message', { data: '{"e":"trade"}' });
  flush();
  assert.equal(sent.flatMap((m) => m.frames).filter((f) => f.dir === 'in').length, 1);
  assert.equal(sent.flatMap((m) => m.sockets).length, 1, 'one socket registered once');
});

test('busy sockets: content kept for 25 frames a second, the rest only counted', () => {
  const { WS, sent, flush } = makeWorld();
  const ws = new WS('wss://busy.test/');
  ws.onmessage = () => {};
  for (let i = 0; i < 60; i++) ws.dispatch('message', { data: `{"type":"tick","i":${i}}` });
  flush();
  const frames = sent.flatMap((m) => m.frames);
  assert.equal(frames.length, 60);
  assert.ok(frames.filter((f) => f.dropped).length >= 35);
  assert.ok(frames.filter((f) => f.data).length <= 25);
});

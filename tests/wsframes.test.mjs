import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrame, absorbFrame } from '../lib/wsframes.js';
import { sketch } from '../lib/schema.js';

const t = (s, b) => { const r = parseFrame(s, b); return `${r.proto}|${r.type}`; };

test('parseFrame recognises common WebSocket protocols and message types', () => {
  assert.equal(t('{"type":"trade","p":"1.2","q":3}'), 'json|trade');
  assert.equal(t('{"event":"bts:subscribe","data":{"channel":"live_trades_btcusd"}}'), 'json|event=bts:subscribe');
  assert.equal(t('{"op":0,"t":"MESSAGE_CREATE","d":{"id":"1"}}'), 'json|MESSAGE_CREATE');
  assert.equal(t('{"e":"aggTrade","s":"BTCUSDT"}'), 'json|e=aggTrade');
  assert.equal(t('{"jsonrpc":"2.0","method":"eth_subscription","params":{}}'), 'json-rpc|eth_subscription');
  assert.equal(t('{"jsonrpc":"2.0","id":1,"result":"0x1"}'), 'json-rpc|result');
  assert.equal(t('{"type":"subscribe","id":"1","payload":{"query":"subscription OnMessage { message { id } }"}}'), 'graphql-ws|subscribe OnMessage');
  assert.equal(t('{"type":"connection_ack"}'), 'graphql-ws|connection_ack');
  assert.equal(t('{"type":"next","id":"1","payload":{"data":{"message":{"id":1}}}}'), 'graphql-ws|next');
  assert.equal(t('0{"sid":"abc","upgrades":[],"pingInterval":25000}'), 'socket.io|engine open');
  assert.equal(t('2'), 'socket.io|engine ping');
  assert.equal(t('40'), 'socket.io|connect');
  assert.equal(t('42["chat message",{"text":"hi"}]'), 'socket.io|chat message');
  assert.equal(t('42/admin,["stats",{"users":3}]'), 'socket.io|/admin stats');
  assert.equal(t('431[{"ok":true}]'), 'socket.io|ack');
  assert.equal(t('12345'), 'text|(text)', 'bare numbers are not socket.io');
  assert.equal(t('{"type":1,"target":"ReceiveMessage","arguments":["bob","hi"]}\x1e'), 'signalr|ReceiveMessage');
  assert.equal(t('{"protocol":"json","version":1}\x1e'), 'signalr|handshake');
  assert.equal(t('MESSAGE\ndestination:/topic/prices\ncontent-type:application/json\n\n{"sym":"X","px":1}\0'), 'stomp|MESSAGE /topic/prices');
  assert.equal(t('["3","7","room:lobby","new_msg",{"body":"hi"}]'), 'phoenix|new_msg');
  assert.equal(t('["subscribe",{"room":"a"}]'), 'json|subscribe');
  assert.equal(t('ping'), 'text|ping');
  assert.equal(t('hello there'), 'text|(text)');
  assert.equal(t(null, 'blob'), 'binary|(binary blob)');
  assert.equal(t('{"id":"x","value":12}'), 'json|(object)');
});

test('absorbFrame folds frames into typed messages with merged shapes', () => {
  let ws = null;
  const frames = [
    { dir: 'out', ts: 1, size: 40, data: '{"type":"subscribe","channel":"BTC"}' },
    { dir: 'in', ts: 2, size: 30, data: '{"type":"trade","price":1.5,"size":2}' },
    { dir: 'in', ts: 3, size: 30, data: '{"type":"trade","price":1.6,"size":1,"side":"buy"}' },
    { dir: 'in', ts: 4, size: 10, data: null, binary: 'blob' },
  ];
  for (const f of frames) ws = absorbFrame(ws, f).ws;
  assert.equal(ws.in, 3);
  assert.equal(ws.out, 1);
  assert.equal(ws.bytesIn, 70);
  assert.deepEqual(Object.keys(ws.messages).sort(), ['in (binary blob)', 'in trade', 'out subscribe']);
  const trade = ws.messages['in trade'];
  assert.equal(trade.count, 2);
  assert.match(sketch(trade.schema), /price:num.*side\?:str/);
  assert.ok(trade.example.includes('"trade"'));
  assert.deepEqual(ws.protos.sort(), ['binary', 'json']);
});

test('message types are capped so noisy discriminators cannot grow forever', () => {
  let ws = null;
  for (let i = 0; i < 300; i++) ws = absorbFrame(ws, { dir: 'in', ts: i, size: 5, data: JSON.stringify({ type: `t${i}` }) }).ws;
  assert.ok(Object.keys(ws.messages).length <= 121);
  assert.ok(ws.messages['in (other types)'].count >= 179);
});

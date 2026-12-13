/**
 * Protocol test for the Paarley signaling server.
 * Drives real WebSocket clients against a running `npm run dev`.
 */

import { WebSocket as WsClient } from "ws";

const endpoint = new URL(process.env.PARLEY_URL ?? "http://localhost:3100");
endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
if (process.env.PARTYKIT_HOST) endpoint.host = process.env.PARTYKIT_HOST;
const room = `test${Math.random().toString(36).slice(2, 8)}`;
const url = (r) => `${endpoint.origin}/parties/main/${r}`;

let pass = 0, fail = 0;
function ok(c, m) {
  if (c) { pass++; console.log(`  ✅ ${m}`); } else { fail++; console.log(`  ❌ ${m}`); }
}

function client(name, r = room) {
  const ws = new WebSocket(url(r));
  const inbox = [];
  const waiters = [];
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    inbox.push(msg);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].match(msg)) { waiters[i].resolve(msg); waiters.splice(i, 1); }
    }
  });
  return {
    name, ws, inbox,
    open: () => new Promise((res, rej) => {
      if (ws.readyState === 1) return res();
      ws.addEventListener("open", () => res(), { once: true });
      ws.addEventListener("error", rej, { once: true });
    }),
    send: (m) => ws.send(JSON.stringify(m)),
    waitFor: (match, ms = 4000) => {
      const hit = inbox.find(match);
      if (hit) return Promise.resolve(hit);
      return new Promise((resolve, reject) => {
        const w = { match, resolve };
        waiters.push(w);
        setTimeout(() => reject(new Error(`${name}: timeout waiting for message`)), ms);
      });
    },
    close: () => ws.close(),
  };
}

const t = (x) => (m) => m.t === x;

console.log(`\n🔌 Signaling protocol test — room ${room}\n`);

// ---- 1. join / welcome -----------------------------------------------------
console.log("join & roster");
const a = client("A");
await a.open();
a.send({ t: "join", name: "Ada", media: { audio: true, video: true, screen: false } });
const welcomeA = await a.waitFor(t("welcome"));
ok(welcomeA.peers.length === 0, "first peer gets an empty roster");
ok(typeof welcomeA.self === "string" && welcomeA.self.length > 0, "server assigns a peer id");
ok(welcomeA.roomId === room, "welcome echoes the room id");

const b = client("B");
await b.open();
b.send({ t: "join", name: "Grace", media: { audio: true, video: false, screen: false } });
const welcomeB = await b.waitFor(t("welcome"));
ok(welcomeB.peers.length === 1, "second peer sees one existing peer");
ok(welcomeB.peers[0].name === "Ada", "roster carries display names");
ok(welcomeB.peers[0].media.video === true, "roster carries media flags");

const joinEvt = await a.waitFor(t("peer-join"));
ok(joinEvt.peer.id === welcomeB.self, "existing peer is told who joined");
ok(joinEvt.peer.media.video === false, "join event carries the joiner's media state");

// ---- 2. targeted relay -----------------------------------------------------
console.log("\nSDP / ICE relay");
a.send({ t: "relay", to: welcomeB.self, data: { k: "description", sdp: { type: "offer", sdp: "v=0-FAKE" } } });
const relayed = await b.waitFor(t("relay"));
ok(relayed.from === welcomeA.self, "relay is stamped with the sender id");
ok(relayed.data.k === "description" && relayed.data.sdp.sdp === "v=0-FAKE", "SDP survives the round trip");

b.send({ t: "relay", to: welcomeA.self, data: { k: "candidate", candidate: { candidate: "candidate:FAKE", sdpMid: "0" } } });
const cand = await a.waitFor(t("relay"));
ok(cand.data.k === "candidate", "ICE candidates relay too");

const beforeCount = b.inbox.length;
a.send({ t: "relay", to: "no-such-peer", data: { k: "candidate", candidate: {} } });
const err = await a.waitFor(t("error"));
ok(err.code === "peer-gone", "relay to a departed peer returns peer-gone");
ok(b.inbox.length === beforeCount, "relay is targeted — B received nothing");

// ---- 3. media state --------------------------------------------------------
console.log("\nmedia state broadcast");
b.send({ t: "media", media: { audio: false, video: true, screen: false } });
const mediaEvt = await a.waitFor(t("media"));
ok(mediaEvt.id === welcomeB.self && mediaEvt.media.audio === false, "mute broadcasts to other peers");

b.send({ t: "rename", name: "Grace H" });
const renameEvt = await a.waitFor(t("rename"));
ok(renameEvt.name === "Grace H", "rename broadcasts");

// ---- 4. leave --------------------------------------------------------------
console.log("\ndeparture");
b.send({ t: "leave" });
const leaveEvt = await a.waitFor(t("peer-leave"));
ok(leaveEvt.id === welcomeB.self, "explicit leave updates the roster promptly");

// ---- 5. capacity -----------------------------------------------------------
console.log("\nroom capacity");
const capRoom = `cap${Math.random().toString(36).slice(2, 8)}`;
const filler = [];
for (let i = 0; i < 6; i++) {
  const c = client(`F${i}`, capRoom);
  await c.open();
  c.send({ t: "join", name: `P${i}`, media: { audio: true, video: true, screen: false } });
  await c.waitFor(t("welcome"));
  filler.push(c);
}
const overflow = client("X", capRoom);
await overflow.open();
overflow.send({ t: "join", name: "Late", media: { audio: true, video: true, screen: false } });
const full = await overflow.waitFor(t("room-full"));
ok(full.limit === 6, "7th participant is rejected with room-full");

// ---- 6. malformed input ----------------------------------------------------
console.log("\nbad input");
a.ws.send("this is not json");
const badJson = await a.waitFor((m) => m.t === "error" && m.code === "bad-json");
ok(!!badJson, "malformed JSON returns an error instead of crashing the room");
a.send({ t: "nonsense" });
const unknown = await a.waitFor((m) => m.t === "error" && m.code === "unknown-type");
ok(!!unknown, "unknown message type is rejected");

// Exercise the Node service boundaries using independent rooms and sockets.
const isolated = filler[0];
const isolatedId = isolated.inbox.find(t("welcome")).self;
a.send({ t: "relay", to: isolatedId, data: { k: "candidate", candidate: {} } });
await a.waitFor(m => m.t === "error" && m.code === "peer-gone" && a.inbox.filter(e => e.code === "peer-gone").length === 2);
ok(!isolated.inbox.some(t("relay")), "room boundaries isolate targeted relays");
a.send(null);
await a.waitFor(m => m.code === "bad-message");
ok(true, "non-object JSON rejected");
const newcomer = client("Rejoin");
await newcomer.open();
newcomer.send({ t: "rename", name: "Before join" });
await newcomer.waitFor(m => m.code === "join-required");
newcomer.send({ t: "join", name: "Rejoin", media: { audio: true, video: true, screen: false } });
const resync = await newcomer.waitFor(t("welcome"));
ok(resync.peers.length === 1 && resync.peers[0].id === welcomeA.self, "rejoining gets current roster");
newcomer.close();
// A TLS proxy can acknowledge a close before propagating it upstream.
// Keep checking abrupt transport cleanup separately from explicit leave.
const departed = await a.waitFor(m => m.t === "peer-leave" && m.id === resync.self, endpoint.protocol === "wss:" ? 15000 : 4000);
ok(departed.id === resync.self, "transport close also removes the correct peer");

const foreign = new WsClient(url(room), { origin: "https://foreign.invalid" });
await new Promise((resolve, reject) => {
  foreign.once("error", reject);
  foreign.once("open", () => reject(new Error("Unexpected cross-origin upgrade")));
  foreign.once("unexpected-response", (request, response) => {
    ok(response.statusCode === 403, "foreign browser origin refused");
    response.resume();
    request.destroy();
    resolve();
  });
});
const oversized = client("Oversized");
await oversized.open();
oversized.send({ t: "join", name: "Boundary", media: { audio: true, video: true, screen: false } });
const boundary = await oversized.waitFor(t("welcome"));
function paddedRename(name, size) {
  const json = JSON.stringify({ t: "rename", name });
  return json.padEnd(size, " ");
}
oversized.ws.send(paddedRename("At limit", 65536));
await a.waitFor(m => m.t === "rename" && m.id === boundary.self && m.name === "At limit");
ok(true, "64 KiB message reaches its peer");
const closed = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("Oversized socket remained open")), 35000);
  oversized.ws.addEventListener("close", event => { clearTimeout(timer); resolve(event); }, { once: true });
});
oversized.ws.send(paddedRename("Over limit", 65537));
const close = await closed;
// Render's public proxy may discard the origin's close frame. Direct tests
// require 1009. Both paths independently check server-side roster removal,
// refusal of the oversized update, and continued use of another connection.
const renderEdge = endpoint.protocol === "wss:" && endpoint.hostname.endsWith(".onrender.com");
ok(close.code === 1009 || (renderEdge && close.code === 1006), `size-limit close observed (${close.code})`);
await a.waitFor(m => m.t === "peer-leave" && m.id === boundary.self);
ok(!a.inbox.some(m => m.t === "rename" && m.name === "Over limit"), "oversized update was never relayed");
a.send({ t: "join", name: "Survivor", media: { audio: true, video: true, screen: false } });
await a.waitFor(m => m.t === "welcome" && a.inbox.filter(t("welcome")).length === 2);
ok(true, "original observer remains connected after oversized socket closes");

for (const c of [a, overflow, ...filler]) c.close();
console.log(`\n${fail === 0 ? "✅" : "❌"} ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);

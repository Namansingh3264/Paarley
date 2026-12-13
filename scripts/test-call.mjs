/**
 * End-to-end WebRTC test.
 *
 * Launches two independent Brave instances with synthetic camera/mic
 * devices, joins both to the same room, and verifies that a REAL
 * RTCPeerConnection reaches "connected" with decoded video frames.
 *
 * `videoWidth > 0` is the assertion that matters: it can only be non-zero
 * if frames actually arrived, were decoded, and were painted. Nothing about
 * it can be faked by UI state.
 */

import puppeteer from "puppeteer-core";

/**
 * Always release browsers, even when an assertion throws. Without this a
 * failed run leaves headless instances alive; they pile up across runs, eat
 * CPU, and make later runs fail for reasons unrelated to the code.
 */
const OPEN = [];
async function trackBrowser(p) {
  const b = await p;
  OPEN.push(b);
  return b;
}
async function closeAll() {
  await Promise.allSettled(OPEN.map((b) => b.close()));
  OPEN.length = 0;
}
process.on("unhandledRejection", async (err) => {
  console.error("\n💥", err instanceof Error ? err.message : err);
  await closeAll();
  process.exit(1);
});


import { browserPath as BRAVE, screenshotDir } from "./browser-env.mjs";
const BASE = process.env.PARLEY_URL ?? "http://localhost:3100";
const SHOTS = screenshotDir;

let roomId;

let pass = 0, fail = 0;
function ok(c, m) {
  if (c) { pass++; console.log(`  ✅ ${m}`); }
  else { fail++; console.log(`  ❌ ${m}`); }
}

const launch = () =>
  trackBrowser(puppeteer.launch({
    executablePath: BRAVE,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
      "--disable-gpu",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream=device-count=2",
      "--autoplay-policy=no-user-gesture-required",
      "--disable-features=WebRtcHideLocalIpsWithMdns",
    ].filter(Boolean),
  }));

console.log("WebRTC room creation and invitation test");

const browserA = await launch();
const browserB = await launch();

async function joinAs(browser, name) {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(() => {
    const NativeConnection = window.RTCPeerConnection;
    window.connections = [];
    window.RTCPeerConnection = class extends NativeConnection {
      constructor(...args) {
        super(...args);
        window.connections.push(this);
      }
    };
    const NativeSocket = window.WebSocket;
    window.WebSocket = class extends NativeSocket {
      constructor(url, ...args) {
        super(url, ...args);
        if (String(url).includes("/parties/main/")) window.roomSocket = this;
      }
    };
  });
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 1 });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

  await page.goto(BASE, { waitUntil: "networkidle2", timeout: 90000 });
  if (!roomId) {
    await page.setViewport({ width: 375, height: 812 });
    await page.waitForSelector("h1");
    ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "landing fits mobile viewport");
    await page.locator('[data-hero="cta"] button').setWaitForStableBoundingBox(true).click();
  } else {
    await page.type("#join-code", BASE + "/r/" + roomId);
    await page.click('[aria-label="Join room"]');
  }
  await page.waitForSelector("#display-name", { timeout: 60000 });
  roomId = new URL(page.url()).pathname.split("/").pop();
  await page.setViewport({ width: 1280, height: 800 });
  if (name === "Ada") {
    await page.waitForFunction(() => document.querySelector("#device-camera")?.options.length >= 2);
    const device = await page.$eval("#device-camera", el => el.options[1].value);
    await page.select("#device-camera", device);
    await page.waitForFunction(id => document.querySelector("video")?.srcObject?.getVideoTracks()[0]?.getSettings().deviceId === id, {}, device);
    ok(true, "lobby camera selector switches the captured track");
    const first = await page.$eval("#device-camera", el => el.options[0].value);
    await page.select("#device-camera", first);
    await page.waitForFunction(id => document.querySelector("video")?.srcObject?.getVideoTracks()[0]?.getSettings().deviceId === id, {}, first);
  }
  await page.click("#display-name");
  await page.type("#display-name", name);

  // Wait for getUserMedia to resolve so the Join button enables.
  await page.waitForFunction(
    () => {
      const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.includes("Join call"));
      return b && !b.disabled;
    },
    { timeout: 20000 },
  );
  await page.evaluate(() => {
    const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.includes("Join call"));
    b?.click();
  });
  return { page, errors };
}

console.log("lobby & permissions");
const a = await joinAs(browserA, "Ada");
ok(true, "peer A passed the lobby and joined");
const b = await joinAs(browserB, "Grace");
ok(true, "peer B passed the lobby and joined");

// ---- wait for the mesh to connect ------------------------------------------
console.log("\npeer connection");
const inspect = async (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-tile]")].map((t) => {
      const v = t.querySelector("video");
      const stream = v?.srcObject ?? null;
      return {
        id: t.dataset.tile,
        videoWidth: v?.videoWidth ?? 0,
        videoHeight: v?.videoHeight ?? 0,
        tracks: stream ? stream.getTracks().map((tr) => `${tr.kind}:${tr.readyState}`) : [],
      };
    }),
  );

async function waitForTiles(page, n, ms = 45000) {
  await page.waitForFunction(
    (count) => document.querySelectorAll("[data-tile]").length >= count,
    { timeout: ms },
    n,
  );
}

await waitForTiles(a.page, 2);
await waitForTiles(b.page, 2);
ok(true, "both peers see 2 tiles (local + remote)");
if (new URL(BASE).protocol === "https:") {
  for (const { page } of [a, b]) {
    ok(await page.evaluate(() => window.isSecureContext && new URL(window.roomSocket.url).origin === "wss://" + location.host), "secure context with same-origin WSS signaling");
  }
}

// Frames must actually decode — this is the real proof of media flow.
async function waitForFrames(page, ms = 45000) {
  await page.waitForFunction(
    () => {
      const vids = [...document.querySelectorAll("[data-tile] video")];
      return vids.length >= 2 && vids.every((v) => v.videoWidth > 0);
    },
    { timeout: ms },
  ).catch(async error => {
    console.error("Media timeout", JSON.stringify(await page.evaluate(async () => ({
      tiles: [...document.querySelectorAll("[data-tile]")].map(tile => ({
        label: tile.textContent, width: tile.querySelector("video")?.videoWidth
      })),
      links: await Promise.all(window.connections.filter(pc => pc.connectionState !== "closed").map(async pc => ({
        connection: pc.connectionState, signaling: pc.signalingState, ice: pc.iceConnectionState,
        stats: [...(await pc.getStats()).values()].filter(r => ["candidate-pair", "inbound-rtp", "outbound-rtp"].includes(r.type))
          .map(r => [r.type, r.state, r.kind, r.bytesReceived ?? r.bytesSent, r.framesDecoded])
      })))
    }))));
    throw error;
  });
}

await waitForFrames(a.page);
await waitForFrames(b.page);

const tilesA = await inspect(a.page);
const tilesB = await inspect(b.page);
console.log("   A tiles:", JSON.stringify(tilesA));
console.log("   B tiles:", JSON.stringify(tilesB));

ok(tilesA.every((t) => t.videoWidth > 0), "A is decoding video frames on every tile");
ok(tilesB.every((t) => t.videoWidth > 0), "B is decoding video frames on every tile");
ok(tilesA.some((t) => t.tracks.includes("video:live")), "A has a live remote video track");
ok(tilesB.some((t) => t.tracks.includes("audio:live")), "B has a live remote audio track");

for (const { page } of [a, b]) {
  await page.waitForFunction(async () => {
    for (const pc of window.connections) {
      if (pc.connectionState !== "connected") continue;
      const reports = [...(await pc.getStats()).values()];
      if (reports.some(r => r.type === "inbound-rtp" && r.kind === "audio" && r.packetsReceived > 0 && r.totalAudioEnergy > 0)) return true;
    }
    return false;
  }, { timeout: 15000 });
  ok(true, "inbound audio RTP contains non-silent samples");
}

// ---- connection state ------------------------------------------------------
const connectedA = await a.page.evaluate(
  () => !document.querySelector('[aria-label^="Connecting to"]'),
);
ok(connectedA, "A shows no lingering 'connecting' indicator");

// ---- data channel chat -----------------------------------------------------
console.log("\ndata channel chat");
await a.page.evaluate(() => {
  const b = [...document.querySelectorAll("button")].find((x) => x.getAttribute("aria-label") === "Chat");
  b?.click();
});
await b.page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find((x) => x.getAttribute("aria-label") === "Chat");
  btn?.click();
});
await a.page.waitForSelector("#chat-input", { timeout: 10000 });
await b.page.waitForSelector("#chat-input", { timeout: 10000 });

const probe = `hello-${Math.random().toString(36).slice(2, 7)}`;
await a.page.click("#chat-input");
await a.page.type("#chat-input", probe);
await a.page.keyboard.press("Enter");

await b.page.waitForFunction(
  (text) => document.body.innerText.includes(text),
  { timeout: 15000 },
  probe,
);
ok(true, "chat message crossed the WebRTC data channel (no server involved)");

const reply = `reply-${Math.random().toString(36).slice(2, 7)}`;
await b.page.click("#chat-input");
await b.page.type("#chat-input", reply);
await b.page.keyboard.press("Enter");
await a.page.waitForFunction(
  (text) => document.body.innerText.includes(text),
  { timeout: 15000 },
  reply,
);
ok(true, "data channel is bidirectional");

// ---- mute propagates -------------------------------------------------------
console.log("\nmedia state sync");
await a.page.evaluate(() => {
  const btn = [...document.querySelectorAll("button")].find((x) => x.getAttribute("aria-label") === "Mute microphone");
  btn?.click();
});
await b.page.waitForFunction(
  () => !!document.querySelector('[aria-label$="is muted"]'),
  { timeout: 12000 },
);
ok(true, "muting on A is reflected on B");

await a.page.click('[aria-label="Turn camera off"]');
await b.page.waitForSelector('[aria-label$="has their camera off"]');
await a.page.click('[aria-label="Turn camera on"]');
await waitForFrames(b.page);
ok(true, "camera resumes on the remote tile after toggling");


// Interrupt only signaling, then verify a fresh roster and media negotiation.
await a.page.evaluate(() => window.roomSocket.close(1000, "test reconnect"));
await b.page.waitForFunction(() => document.querySelectorAll("[data-tile]").length === 1);
await waitForTiles(b.page, 2);
await waitForFrames(a.page);
await waitForFrames(b.page);
ok(true, "signaling reconnect restores both peers and decoded frames");

// ---- screenshots -----------------------------------------------------------
await a.page.screenshot({ path: `${SHOTS}/call_A.png` });
await b.page.screenshot({ path: `${SHOTS}/call_B.png` });
console.log(`\n📸 ${SHOTS}/call_A.png, call_B.png`);

// ---- leave propagates ------------------------------------------------------
console.log("\ndeparture");
await b.page.close();
await a.page.waitForFunction(
  () => document.querySelectorAll("[data-tile]").length === 1,
  { timeout: 20000 },
);
ok(true, "A removes B's tile when B leaves");

const pageErrors = [...a.errors, ...b.errors].filter(
  (e) => !e.includes("favicon") && !e.includes("Download the React DevTools"),
);
ok(pageErrors.length === 0, `no page errors (${pageErrors.length})`);
if (pageErrors.length) pageErrors.slice(0, 5).forEach((e) => console.log("     " + e));

await browserA.close();
await browserB.close();

console.log(`\n${fail === 0 ? "✅" : "❌"} ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);

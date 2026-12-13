# Paarley

[Open Paarley](https://paarley.onrender.com)

Paarley is a browser-based video room for up to six people. Open a room, check your camera and microphone in the lobby, and share its link. The Next.js interface uses React hooks, TypeScript, Tailwind and GSAP. A single Render Node service serves the interface and introduces peers over WebSocket. Media and both data channels use WebRTC.

![Original landing page](docs/images/landing.png)

## Features

| | Feature | How it works |
|---|---|---|
| 🎥 | **Peer-to-peer video** | `RTCPeerConnection` per remote peer, DTLS-SRTP encrypted |
| 👥 | **Multi-party mesh** | Up to 6 participants, no SFU, no central mixer |
| 🖥️ | **Screen sharing** | `RTCRtpSender.replaceTrack()` — no renegotiation, no freeze |
| 💬 | **Chat** | WebRTC data channels, not a chat server |
| 🔊 | **Active speaker** | Web Audio RMS analysis of received streams |
| 🔗 | **Private rooms** | Unguessable random room links, nothing persisted |
| 🎛️ | **Device switching** | Mid-call camera/mic swap, live `devicechange` handling |
| ♿ | **Accessible** | Keyboard shortcuts, ARIA, real `prefers-reduced-motion` support |
| 📱 | **Responsive** | 320px → 1920px, mobile safe-area aware |

### Advanced

| | Feature | How it works |
|---|---|---|
| 📊 | **Live diagnostics** | `RTCPeerConnection.getStats()` — RTT, jitter, loss, bitrate, codec, ICE candidate pair |
| 📁 | **P2P file transfer** | 16 KiB chunks over a second data channel, binary framed, backpressure-aware |
| 🖊️ | **Collaborative whiteboard** | Stroke deltas synced P2P in normalised coordinate space |
| 🎉 | **Reactions** | Ephemeral emoji over the data channel, GSAP-animated |
| ✋ | **Raise hand** | Synced state, surfaced on the tile and in the participant panel |
| 🔦 | **Spotlight** | GSAP Flip transition — tiles glide, never teleport |
| ⏺️ | **Local recording** | `MediaRecorder` with pause/resume; nothing leaves the device |
| 🎚️ | **Per-participant volume** | Local playback only — never mutes anyone for others |
| 📻 | **Push to talk** | Hold Space; ignores keystrokes while typing |
| 🧪 | **Device lab** | Camera/mic/speaker selection, tone test, real STUN connectivity probe |
| 📱 | **QR invite** | Generated client-side — the room link never reaches a third party |

<details>
<summary><b>More screens</b></summary>

<table>
<tr>
<td width="62%"><img src="docs/images/device-lab.png" alt="Pre-call device lab"></td>
<td width="38%"><img src="docs/images/mobile.png" alt="Landing page on a 375px viewport"></td>
</tr>
<tr>
<td align="center"><sub>Device lab — camera, mic level, speaker test, live STUN probe</sub></td>
<td align="center"><sub>Mobile, 375px</sub></td>
</tr>
<tr>
<td><img src="docs/images/whiteboard.png" alt="Collaborative whiteboard"></td>
<td><img src="docs/images/files.png" alt="Peer-to-peer file transfer panel"></td>
</tr>
<tr>
<td align="center"><sub>Whiteboard — strokes replicate over the data channel</sub></td>
<td align="center"><sub>File transfer — chunked peer-to-peer, no upload</sub></td>
</tr>
</table>

The lobby exists for a reason beyond decoration: it is where the browser
permission prompt happens. Asking for camera access on a page that already shows
a preview frame gives the user context for the prompt.

</details>

---

## Architecture

```mermaid
flowchart LR
    A[Browser A] <-->|HTTPS / WSS| S[Render web service]
    B[Browser B] <-->|HTTPS / WSS| S
    S --> N[Next.js app and assets]
    S --> R[Node ws server and in-memory rooms]
    A <-->|WebRTC audio, video and data| B
```

PartySocket opens `/parties/main/<roomId>` on the page host. Each join receives a roster and triggers peer discovery. The relay forwards SDP offers, answers and ICE candidates to the addressed room member. Browsers negotiate an encrypted connection for each pair. A ping/pong heartbeat detects stale signaling sockets. Empty rooms are discarded. A reconnect fetches a fresh roster and resumes negotiation.


## Perfect Negotiation

If both peers offer at the same moment ("glare"), the connection wedges. Each peer
is assigned a role by comparing peer IDs, so both sides independently compute
**opposite, consistent** answers with zero extra signaling.

```mermaid
flowchart TD
    Start["Incoming SDP description"] --> Ready{"Ready for an offer?<br/>not makingOffer AND<br/>signalingState is stable"}

    Ready -->|yes| Accept["setRemoteDescription()"]
    Ready -->|no| Collision{"Is it an offer?"}

    Collision -->|no| Accept
    Collision -->|yes| Role{"Am I polite?<br/><code>selfId &lt; remoteId</code>"}

    Role -->|"polite ✋"| Yield["setRemoteDescription()<br/>rolls back my own offer<br/>automatically"]
    Role -->|"impolite ✊"| Ignore["ignoreOffer = true<br/>discard, keep my own offer"]

    Yield --> Answer["setLocalDescription() → answer"]
    Accept --> Answer
    Answer --> Done["Connected"]
    Ignore --> Done

    style Role fill:#1a1530,stroke:#8b7cf6,stroke-width:2px,color:#f2f0ff
    style Ignore fill:#2a1520,stroke:#f43f5e,color:#fecdd3
    style Yield fill:#102a2e,stroke:#22d3ee,color:#cffafe
```

```ts
// lib/webrtc/peer.ts — roles are derived, never negotiated
this.polite = opts.selfId < opts.remoteId;
```

This matters far beyond the first connection: **every screen-share toggle
renegotiates.** Without this pattern, two people sharing simultaneously would
deadlock the call.

---

## Connection states

`RTCPeerConnection.connectionState` has six values; users only care about three
ideas. The mapping matters — showing "failed" for a transient blip would be both
wrong and alarming.

```mermaid
stateDiagram-v2
    [*] --> new
    new --> connecting: addTrack / negotiation
    connecting --> connected: ICE pair succeeded
    connected --> disconnected: packets stopped
    disconnected --> connected: recovered on its own
    disconnected --> failed: ICE gave up
    failed --> connecting: restartIce()
    connected --> closed: leave call
    failed --> closed
    closed --> [*]

    note right of disconnected
        Shown as "Reconnecting…"
        NOT fatal — the browser
        is still trying
    end note

    note right of failed
        Only here do we call
        restartIce(), which lets a
        call survive wifi → cellular
    end note
```

---

## Mesh topology

<div align="center">
  <img src="docs/diagrams/mesh.svg" alt="Mesh topology growth from 2 to 6 peers" width="88%">
</div>

Connections grow as **`n(n-1)/2`**, and each browser uploads its own video
**`n-1`** times. At 720p that saturates a typical residential uplink around six
people — so `ROOM_CAPACITY = 6`.

The failure mode of exceeding it is ugly: everyone's quality degrades at once
rather than one clear error. Capping the room is the honest choice. Scaling past
it needs an **SFU**, where peers upload once to a server that forwards to
everyone — which trades away the privacy property that motivates this project.

---

## Screen sharing

```mermaid
flowchart LR
    subgraph before["Before"]
        C1["Camera track"] --> S1["RTCRtpSender"]
    end

    subgraph after["After replaceTrack()"]
        C2["Screen track"] --> S2["RTCRtpSender<br/><i>same SSRC, same transport,<br/>same ICE path</i>"]
    end

    before -->|"sender.replaceTrack(screenTrack)"| after
    after -->|"track.onended → restore"| before

    style S2 fill:#1a1530,stroke:#8b7cf6,stroke-width:2px,color:#f2f0ff
```

`addTrack()` returns an **`RTCRtpSender`** — the object that actually transmits.
`replaceTrack()` hot-swaps its source, so **no renegotiation happens** and the
remote `<video>` simply starts showing different pixels.

Two edge cases that bite:

1. **The browser draws its own "Stop sharing" bar** outside the page. Clicking it
   ends the track without telling your UI — you must listen for `track.onended`,
   or the app claims to be sharing a dead track.
2. **Dismissing the picker throws `NotAllowedError`.** That is a user *choice*,
   not a failure, so it must surface nothing.

The test suite asserts the remote track **id is unchanged** across a
share-and-restore cycle — proof the fast path is actually being taken.

---

## Chat over data channels

Chat rides the **same peer connection as media**, encrypted the same way. There is
no chat server.

```ts
// Both sides create the channel with the SAME id, out of band.
pc.createDataChannel("parley", { negotiated: true, id: 0, ordered: true });
```

With in-band channels only the offerer's channel exists until the answer arrives —
and under Perfect Negotiation you cannot be sure which side that is. Fixing the id
removes the `ondatachannel` race entirely.

> **The honest trade-off:** there is no history. A late joiner cannot see messages
> sent before they arrived, because nothing stored them. That is inherent to
> serverless chat, and the UI says so rather than hiding it.

---

## Diagnostics

The HUD reads `RTCPeerConnection.getStats()` once per second. Two details make
it non-trivial:

**1. Most counters are cumulative.** `bytesReceived` alone says nothing about
current bitrate, and lifetime `packetsLost` keeps displaying a blip from ten
minutes ago. Every figure shown is **differentiated against the previous
sample**, so loss can recover and bitrate reflects now.

**2. The report is a graph, not a list.** A codec name means reading
`inbound-rtp.codecId`, then looking that id up in the same map. Same for the
candidate pair behind the connection.

```
CALL HEALTH                 Excellent
Round trip                     42 ms
Jitter                        3.2 ms
Packet loss                    0.10 %

VIDEO            1280 × 720 · 30 fps
Bitrate                    2410 kbps
Codec                            VP9

TRANSPORT
Candidate pair          srflx ⇄ srflx
Path                          Direct
```

Polling only runs while the panel is open — `getStats()` is not free.

---

## Two data channels

```mermaid
flowchart LR
    subgraph pc["One RTCPeerConnection"]
        C["CONTROL · id 0<br/>chat · reactions · hand · presence"]
        B["BULK · id 1<br/>file chunks · whiteboard strokes"]
    end
    C --> R["Responsive:<br/>never queues behind a file"]
    B --> T["High volume:<br/>backpressure-aware"]

    style C fill:#1a1530,stroke:#8b7cf6,color:#f2f0ff
    style B fill:#102a2e,stroke:#22d3ee,color:#cffafe
```

SCTP guarantees ordering **within** a channel, not across channels. A single
channel would make a chat message queue behind a 200 MB file transfer, so bulk
traffic gets its own.

### File transfer wire format

```
┌──────────────┬────────────────────────────┐
│ uint32 id LE │ payload (≤ 16 KiB)         │
└──────────────┴────────────────────────────┘
```

The 4-byte prefix lets interleaved chunks from several concurrent files be
routed without a channel per file. Binary rather than base64-in-JSON: base64
inflates payload ~33% and forces a string copy per chunk.

**Backpressure** is mandatory, not optional. `bufferedAmount` is what SCTP has
accepted but not yet sent; writing without checking it grows an unbounded queue
and eventually aborts the connection on a slow link. Sending pauses above 4 MB
and resumes on `bufferedamountlow`.

---

## Source layout

| Directory | Responsibility |
| --- | --- |
| app, components | App Router pages, landing animations, lobby, call controls and panels |
| hooks | React state and effects for media devices, signaling, stats, chat, recording and sharing |
| lib/webrtc, lib/signaling | Browser peer connections, negotiated data channels and PartySocket client |
| types | Shared signaling messages, participant state and six-person limit |
| server | Combined HTTP server, health endpoint and bounded room signaling |
| worker, wrangler.jsonc | Original Cloudflare Worker and Durable Object reference implementation |
| scripts, docs, public | Browser and protocol tests, screenshots, diagrams and static assets |

## Local development

Use Node 22.14 or later in the 22.x line. Install with `npm ci --include=dev` and run `npm run dev`. Open http://localhost:3100. For a production build run `npm run build`, then `npm start`. The compiled server listens on all interfaces. Allow camera and microphone access. Remote devices need HTTPS for media capture.

## Configuration

| Setting | Behavior |
| --- | --- |
| PORT | HTTP and WebSocket listener. Render supplies it. Local default 3100. |
| NODE_ENV | Production on Render. The local dev command enables Next development mode. |
| NEXT_PUBLIC_REPO_URL | Project navigation link. Defaults to the destination GitHub repository. |
| NEXT_PUBLIC_PARTYKIT_HOST | Optional signaling host. Leave unset for same-origin signaling. HTTPS pages use WSS. |
| NEXT_PUBLIC_STUN_URL | Optional STUN URL override for the default Google STUN servers. |
| NEXT_PUBLIC_TURN_URL, NEXT_PUBLIC_TURN_USERNAME, NEXT_PUBLIC_TURN_CREDENTIAL | Optional browser-visible relay configuration inherited from upstream. Use only short-lived credentials. Rebuild to change these values. |

Copy `.env.example` to `.env.local` for optional Next settings. Set PORT in the launching shell. A TURN relay can be needed behind restrictive NATs or firewalls. No relay service is provisioned by this project.

## Render deployment

Connect this repository in Render and apply `render.yaml` on main. It defines one Free Node web service in Singapore. Render installs development build tools with `npm ci --include=dev`, builds Next and the TypeScript server, and starts the result with `npm start`. Health checks use `/health`. Use the HTTPS hostname assigned by Render for both the application and WSS. Review the workspace's billing settings and included usage before creating resources.

Free web services spin down after 15 minutes without incoming traffic. A cold start typically takes about a minute. In-memory room state resets on restart. The workspace shares 750 free instance hours monthly, and bandwidth and build minutes have separate limits. See [Render free limits](https://render.com/docs/free).

## Testing and troubleshooting

Run `npm run lint`, `npm run typecheck` and `npm run build`. With the service running, run `npm run test:all` for signaling, calls, three-browser mesh, screen share, features and accessibility. Run one suite with `npm run test:call` or the corresponding test:signaling, test:mesh, test:share, test:features or test:a11y script. Tests detect common Chromium installations. Set CHROME_PATH for another executable, PARLEY_URL for the target origin and SHOT_DIR to retain screenshots in a chosen directory.

If the landing page works but joins fail, inspect the browser Network panel for a 101 upgrade on the room path. If the roster works but video stalls, use the in-call diagnostics to inspect ICE and bitrate. Test a second network and an authorized TURN relay for restrictive firewalls. If a capture device is unavailable, inspect browser permissions and the lobby device selector. Recording and desktop capture depend on browser support.

## Migration and license

Imported all 132 tracked files from [Aditya Raj's Parley](https://github.com/me-adityaraj8/parley/tree/ad76428bf1728c9d09df108a8e486e1c04dcc773) into a fresh root commit. Both inventories matched by path and Git blob hash, including binary assets. The initial staged Git tree also matched upstream, including executable permissions. The original implementation and documentation are available in the root commit. The original MIT license and copyright are in [LICENSE](LICENSE).

The migration adds the combined Node signaling service, same-origin signaling, Render Blueprint and Windows-compatible browser tests. It updates project branding, room roster recovery, initial negotiation, camera-off playback and dependency security patches. The original Cloudflare source is retained for reference.

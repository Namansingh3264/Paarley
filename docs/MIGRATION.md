# Paarley migration verification

## Source integrity

| Check | Recorded result |
| --- | --- |
| Source | [me-adityaraj8/parley](https://github.com/me-adityaraj8/parley) |
| Destination | [Namansingh3264/Paarley](https://github.com/Namansingh3264/Paarley) |
| Source main | `ad76428bf1728c9d09df108a8e486e1c04dcc773` |
| Fresh import on main | `eb9f8f6da7933533a6ec8192291c1a104f2a26cd` |
| Git tree in both commits | `e3c5876fb671ec925f94278520188ddf3dc9eb91` |
| Tracked files | 132 source, 132 imported |
| Path or byte differences at import | 0 missing, 0 modified, 0 unexpected |
| Exclusions | None |
| Special entries | 10 binary files detected by NUL bytes. No submodules, symlinks or LFS pointers. The executable mode on scripts/deploy.sh matched. |
| License | MIT, copyright 2026 Aditya Raj |
| Identity | GitHub authenticated as Namansingh3264, account ID 159561298. Both author and committer use 159561298+Namansingh3264@users.noreply.github.com. |

The import read each blob from the pinned upstream commit, wrote its exact bytes into an empty workspace and compared an independent hash of every imported file. The fresh staged index produced the same Git tree ID before the root commit. The upstream Git directory stayed in its temporary clone. The destination initially advertised zero refs.

## Local release checklist

- [x] Install the lockfile on Windows with Node 22.14.0 and npm 10.9.2.
- [x] Type-check, lint and build the frontend and compiled Node server.
- [x] Verify health responses and same-origin WebSocket upgrades on the combined service.
- [x] Verify targeted signaling, six-person capacity, independent rooms, origin policy, malformed messages, oversized frames and disconnect handling.
- [x] Use independent Chromium processes with synthetic audio and video.
- [x] Create a room from the mobile-width homepage and join from an invitation.
- [x] Switch synthetic cameras and check that the selected device supplies the captured track.
- [x] Decode video on both remote tiles, exchange chat messages, mute the microphone, toggle the camera and reconnect signaling.
- [x] Decode three-browser mesh video, share a screen, remove a participant and continue the surviving call.
- [x] Exercise live diagnostics, reactions, raised hands, participant controls, spotlight, shared whiteboard, file transfer, local recording, playback volume and QR invitations.
- [x] Check reduced-motion content, accessible labels, page landmarks, heading and keyboard focus.
- [x] Review dependency advisories. The upstream install reported 31 findings. The patched lockfile returned zero during the migration audit.

The production browser tests recorded remote videos at 320×180 and 640×360, a byte-for-byte match for a 614,400-byte transfer, and a 321,200-byte local recording. Automated audio evidence includes live received audio tracks and mute propagation. Actual speaker audibility, physical cameras, hardware device switching, mobile operating systems, separate networks and restrictive-NAT relay behavior require device testing.

## Engineering changes

The added Node HTTP server dispatches Next.js traffic, health checks and signaling upgrades on one port. Per-room maps hold the roster, and `ws` handles targeted negotiation messages. The original Worker and Durable Object remain available in `worker/`. Browser signaling defaults to the current origin. The migration also updates branding and navigation, reconciles peer links after a signaling reconnect, retains audio playback while a camera is off, and waits for all announced file bytes before offering a download.

One early run received 606,208 of 614,400 file bytes because the control-channel completion notice arrived before the last bulk-channel frame. The receiver now requires both conditions. During Windows browser testing some headless sessions established ICE and carried audio while their synthetic camera produced zero outbound frames. The tests disable background throttling and verify remote video dimensions. Browser results apply to the tested sessions and network.

## Deployment verification

Render assigned [paarley.onrender.com](https://paarley.onrender.com) to service `srv-dcf403k0916s739ql540`. It uses a single Free Node instance in Singapore, builds the destination repository on main, and serves health checks at `/health`. Browser signaling uses `wss://paarley.onrender.com/parties/main/<roomId>`. The workspace showed Hobby with no payment method at provisioning.

The first public browser run passed the two-way call, three-way mesh, screen sharing, advanced features and accessibility suites. Browsers verified same-origin WSS, decoded remote frames, exchanged 614,400 matching file bytes and generated a 320,555-byte local recording. All 19 referenced static assets returned HTTP 200.

Live protocol testing measured about ten seconds between an unannounced WebSocket close and its roster update behind the TLS proxy. Intentional departures now send an explicit leave message. Socket closure still removes peers if a browser disconnects without sending that message. The tests check both paths and verify non-silent received audio in both browsers.

The public proxy reported 1006 on server-initiated WebSocket closes, including ordinary exits. The client therefore acts on the explicit room-full response. Boundary tests require 1009 directly at the Node origin and verify the public behavior independently: a 64 KiB update arrives, a 64 KiB plus one byte update is rejected, the sender leaves the roster, and the observer remains connected.

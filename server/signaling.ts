import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import { ROOM_CAPACITY, type MediaFlags, type RosterEntry, type ServerMessage, type SignalPayload } from "../types/signaling";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function media(value: unknown): value is MediaFlags {
  return record(value) && Object.keys(value).length === 3 && ["audio", "video", "screen"].every(key => typeof value[key] === "boolean");
}

function payload(data: unknown): data is SignalPayload {
  if (!record(data)) return false;
  if (data.k === "description" && record(data.sdp)) {
    return ["offer", "answer", "pranswer", "rollback"].includes(String(data.sdp.type))
      && (data.sdp.sdp === undefined || typeof data.sdp.sdp === "string");
  }
  if (data.k !== "candidate" || !record(data.candidate)) return false;
  const ice = data.candidate;
  return ["candidate", "sdpMid", "usernameFragment"].every(k => ice[k] == null || typeof ice[k] === "string")
    && (ice.sdpMLineIndex == null || Number.isInteger(ice.sdpMLineIndex));
}

type Participant = { socket: WebSocket; entry: RosterEntry };
function send(socket: WebSocket, message: ServerMessage) {
  if (socket.bufferedAmount > 256 * 1024) return socket.terminate();
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

export function signaling() {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
  const rooms = new Map<string, Map<string, Participant>>();
  const waitingForPong = new Set<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (waitingForPong.has(socket)) socket.terminate();
      else if (socket.readyState === WebSocket.OPEN) {
        waitingForPong.add(socket);
        socket.ping();
      }
    }
  }, 30000);
  heartbeat.unref();

  function upgrade(req: IncomingMessage, stream: Duplex, head: Buffer, url: URL) {
    const match = /^\/parties\/main\/([\w-]{1,128})\/?$/.exec(url.pathname);
    const reject = (status: string) => stream.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    if (!match?.[1]) return reject("404 Not Found");
    const origin = req.headers.origin;
    const host = req.headers.host;
    const localHttp = !process.env.RENDER && origin === `http://${host}`;
    if (origin && origin !== `https://${host}` && !localHttp) return reject("403 Forbidden");
    if (wss.clients.size >= 512) return reject("503 Service Unavailable");
    const id = url.searchParams.get("_pk") ?? randomUUID();
    if (!/^[\w-]{1,128}$/.test(id)) return reject("400 Bad Request");
    const roomId = match[1];
    wss.handleUpgrade(req, stream, head, socket => {
      let joined = false;
      let allowance = 160;
      let refill = Date.now();
      const joinTimeout = setTimeout(() => socket.close(1008, "join timeout"), 15000);
      const error = (code: string, message: string) => send(socket, { t: "error", code, message });
      const broadcast = (message: ServerMessage) => {
        for (const peer of rooms.get(roomId)?.values() ?? []) {
          if (peer.socket !== socket) send(peer.socket, message);
        }
      };
      socket.on("pong", () => waitingForPong.delete(socket));
      socket.on("error", () => {
        // ws starts the closing handshake for protocol and size errors.
        // Let its close frame flush before releasing the TCP connection.
        if (socket.readyState === WebSocket.OPEN) socket.terminate();
      });
      const leaveRoom = () => {
        const room = rooms.get(roomId);
        if (!room || room.get(id)?.socket !== socket) return;
        room.delete(id);
        broadcast({ t: "peer-leave", id });
        if (!room.size) rooms.delete(roomId);
        joined = false;
      };
      socket.on("close", () => {
        clearTimeout(joinTimeout);
        waitingForPong.delete(socket);
        leaveRoom();
      });
      socket.on("message", (raw, binary) => {
        if (socket.readyState !== WebSocket.OPEN) return;
        const now = Date.now();
        allowance = Math.min(160, allowance + (now - refill) / 25);
        refill = now;
        if (--allowance < 0 || binary) return socket.close(1008, "invalid traffic");
        let msg: unknown;
        try { msg = JSON.parse(raw.toString()); }
        catch { return error("bad-json", "Message was not valid JSON."); }
        if (!record(msg)) return error("bad-message", "Expected an object.");
        const room = rooms.get(roomId);
        const peer = room?.get(id);
        if (msg.t === "join") {
          if (typeof msg.name !== "string" || !media(msg.media)) return error("bad-message", "Invalid join.");
          if (peer && peer.socket !== socket) return socket.close(4002, "duplicate id");
          if (!joined && (room?.size ?? 0) >= ROOM_CAPACITY) {
            send(socket, { t: "room-full", limit: ROOM_CAPACITY });
            return socket.close(4001, "room-full");
          }
          const entry = { id, name: cleanName(msg.name), media: msg.media, joinedAt: peer?.entry.joinedAt ?? now };
          const members = room ?? new Map<string, Participant>();
          rooms.set(roomId, members);
          members.set(id, { entry, socket });
          clearTimeout(joinTimeout);
          joined = true;
          const peers = [...members.values()].map(p => p.entry).filter(p => p.id !== id)
            .sort((a,b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
          send(socket, { t: "welcome", self: id, roomId, peers });
          broadcast({ t: "peer-join", peer: entry });
          return;
        }
        if (!joined || !peer) return error("join-required", "Join the room first.");
        switch (msg.t) {
          case "leave":
            leaveRoom();
            return socket.close(1000, "left room");
          case "relay": {
            if (typeof msg.to !== "string" || !payload(msg.data)) return error("bad-message", "Invalid relay.");
            const target = room?.get(msg.to);
            if (!target) return error("peer-gone", "That participant has left the room.");
            return send(target.socket, { t: "relay", from: id, data: msg.data });
          }
          case "rename":
            if (typeof msg.name !== "string") return error("bad-message", "Invalid name.");
            peer.entry.name = cleanName(msg.name);
            return broadcast({ t: "rename", id, name: peer.entry.name });
          case "media":
            if (!media(msg.media)) return error("bad-message", "Invalid media flags.");
            peer.entry.media = msg.media;
            return broadcast({ t: "media", id, media: msg.media });
          default: return error("unknown-type", "Unrecognised message type.");
        }
      });
    });
  }
  function close() {
    clearInterval(heartbeat);
    for (const socket of wss.clients) socket.close(1001, "service restarting");
    wss.close();
  }
  return { upgrade, close };
}
function cleanName(raw: string) {
  return raw.replace(/\s+/g, " ").trim().slice(0, 32) || "Guest";
}

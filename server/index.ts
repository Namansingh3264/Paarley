import { createServer } from "node:http";
import next from "next";
import { signaling } from "./signaling";

async function main() {
  const dev = process.argv.includes("--dev");
  if (!process.env.NODE_ENV) Object.assign(process.env, { NODE_ENV: dev ? "development" : "production" });
  const port = Number(process.env.PORT || 3100);
  // Next attaches its HMR upgrade listener to this event target. Only the
  // public HTTP server listens on a port and dispatches signaling upgrades.
  const nextTransport = createServer();
  const app = next({ dev, hostname: "0.0.0.0", port, httpServer: nextTransport });
  await app.prepare();
  const handle = app.getRequestHandler();
  const rooms = signaling();
  const server = createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
      return res.end("ok");
    }
    handle(req, res).catch(() => { res.statusCode = 500; res.end(); });
  });
  server.on("upgrade", (req, socket, head) => {
    let url: URL;
    try { url = new URL(req.url ?? "/", "http://localhost"); }
    catch { return socket.destroy(); }
    if (url.pathname.startsWith("/parties/")) rooms.upgrade(req, socket, head, url);
    else if (!nextTransport.emit("upgrade", req, socket, head)) socket.destroy();
  });
  server.listen(port, "0.0.0.0", () => console.log(`Paarley listening on ${port}`));
  const shutdown = () => {
    rooms.close();
    server.close(() => { void app.close().then(() => process.exit(0)); });
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}
main().catch(error => { console.error(error); process.exit(1); });

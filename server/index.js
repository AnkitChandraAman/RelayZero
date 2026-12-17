import express from "express";
import { createServer } from "http";
import { WebSocketServer } from "ws";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

// roomCode -> { senderWs: WebSocket, receiverWs: WebSocket | null }
const rooms = new Map();

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; 
  let code = "";
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function sendJson(ws, data) {
  if (ws && ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

wss.on("connection", (ws, req) => {
  ws.isAlive = true;
  ws.roomCode = null;
  ws.role = null;

  ws.on("pong", () => {
    ws.isAlive = true;
  });

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return sendJson(ws, { type: "error", message: "Invalid JSON" });
    }

    switch (msg.type) {
      case "create-room": {
        const roomCode = generateRoomCode();
        rooms.set(roomCode, { senderWs: ws, receiverWs: null });
        ws.roomCode = roomCode;
        ws.role = "sender";

        const protocol = req.headers["x-forwarded-proto"] || "http";
        const host = req.headers.host;
        const shareUrl = `${protocol}://${host}/?room=${roomCode}`;

        sendJson(ws, { type: "room-created", roomCode, shareUrl });
        break;
      }

      case "join-room": {
        const roomCode = String(msg.roomCode || "").toUpperCase().trim();
        const room = rooms.get(roomCode);

        if (!room) {
          return sendJson(ws, { type: "error", message: "Room not found or expired." });
        }
        if (room.receiverWs) {
          return sendJson(ws, { type: "error", message: "Room is already full." });
        }

        room.receiverWs = ws;
        ws.roomCode = roomCode;
        ws.role = "receiver";

        sendJson(ws, { type: "room-joined", roomCode });
        sendJson(room.senderWs, { type: "peer-joined" });
        break;
      }

      case "signal": {
        const room = rooms.get(ws.roomCode);
        if (!room) return;

        const target = ws.role === "sender" ? room.receiverWs : room.senderWs;
        sendJson(target, {
          type: "signal",
          signalType: msg.signalType, // "offer" | "answer" | "ice-candidate"
          payload: msg.payload,
        });
        break;
      }
    }
  });

  ws.on("close", () => {
    const { roomCode, role } = ws;
    if (!roomCode || !rooms.has(roomCode)) return;

    const room = rooms.get(roomCode);
    const peer = role === "sender" ? room.receiverWs : room.senderWs;
    sendJson(peer, { type: "peer-disconnected" });
    rooms.delete(roomCode);
  });
});

const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 25000);

wss.on("close", () => clearInterval(heartbeat));

// Production static file hosting
if (process.env.NODE_ENV === "production") {
  const clientDist = path.resolve(__dirname, "../client/dist");
  app.use(express.static(clientDist));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(clientDist, "index.html"));
  });
}

server.listen(PORT, () => {
  console.log(`Signaling & web server listening on http://localhost:${PORT}`);
});
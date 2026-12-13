// NETBREAKER · servidor de salas con código (Update 0.3.2 ROOM CODE)
// HECHO POR @BYALVARO__
//
// Qué hace: el que CREA la sala recibe un código de 4 letras (p. ej. KX4P).
// Los amigos entran con ese código. A partir de ahí el servidor solo reenvía
// los paquetes del juego entre el anfitrión y los demás (nadie abre puertos
// ni instala VPN: todos se conectan hacia fuera, a este servidor).
//
// Arrancar:  npm install  ·  node server.js   (puerto: variable PORT o 8080)

const http = require("http");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT) || 8080;
const MAX_PLAYERS = 4;
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin O/0 ni I/1
const rooms = new Map(); // código -> { host, peers: Map<id, ws>, created }

function newCode() {
  for (;;) {
    let c = "";
    for (let i = 0; i < 4; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}

function newId(room) {
  for (;;) {
    const id = 2 + Math.floor(Math.random() * 0x7ffffff0);
    if (!room.peers.has(id)) return id;
  }
}

function sendJson(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

// Paquete del juego: [int32 destino/origen][u8 canal][u8 modo][datos…]
function forward(room, fromId, buf) {
  if (buf.length < 6) return;
  const target = buf.readInt32LE(0);
  const out = Buffer.from(buf); // copia: cambiamos el destino por el origen
  out.writeInt32LE(fromId, 0);
  const sendTo = (id) => {
    const ws = room.peers.get(id);
    if (ws && ws.readyState === 1 && ws.bufferedAmount < 4 * 1024 * 1024) ws.send(out);
  };
  if (target > 0) {
    sendTo(target);
  } else {
    // 0 = todos · negativo = todos menos ese
    for (const id of room.peers.keys()) {
      if (id !== fromId && id !== -target) sendTo(id);
    }
  }
}

function closeRoom(code, why) {
  const room = rooms.get(code);
  if (!room) return;
  rooms.delete(code);
  for (const [id, ws] of room.peers) {
    if (id !== 1) {
      sendJson(ws, { t: "closed", msg: why });
      ws.close();
    }
  }
}

const server = http.createServer((req, res) => {
  // página simple para comprobar que está vivo (y para "despertarlo")
  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
  res.end(`NETBREAKER servidor de salas · ${rooms.size} sala(s) abiertas\n`);
});

const wss = new WebSocketServer({ server, maxPayload: 1 << 20 });

wss.on("connection", (ws) => {
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  let room = null;
  let code = "";
  let myId = 0;

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      if (room) forward(room, myId, data);
      return;
    }
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (msg.t === "host" && !room) {
      code = newCode();
      room = { host: ws, peers: new Map([[1, ws]]), created: Date.now() };
      rooms.set(code, room);
      myId = 1;
      sendJson(ws, { t: "hosted", code, id: 1 });
      console.log(`sala ${code} creada (${rooms.size} abiertas)`);
    } else if (msg.t === "join" && !room) {
      const c = String(msg.code || "").toUpperCase().trim();
      const r = rooms.get(c);
      if (!r) return sendJson(ws, { t: "error", msg: `No existe la sala ${c}.` });
      if (r.peers.size >= MAX_PLAYERS) return sendJson(ws, { t: "error", msg: "La sala está llena." });
      room = r;
      code = c;
      myId = newId(r);
      r.peers.set(myId, ws);
      sendJson(ws, { t: "joined", id: myId, code });
      sendJson(r.host, { t: "peer", id: myId });
      console.log(`sala ${code}: entra ${myId} (${r.peers.size} jugadores)`);
    } else if (msg.t === "kick" && room && myId === 1) {
      const target = room.peers.get(Number(msg.id));
      if (target) {
        sendJson(target, { t: "closed", msg: msg.msg || "El anfitrión te ha sacado." });
        target.close();
      }
    }
  });

  ws.on("close", () => {
    if (!room) return;
    if (myId === 1) {
      closeRoom(code, "El anfitrión ha cerrado la partida.");
      console.log(`sala ${code} cerrada`);
    } else if (room.peers.get(myId) === ws) {
      room.peers.delete(myId);
      sendJson(room.host, { t: "gone", id: myId });
    }
  });
});

// latido: corta conexiones muertas y mantiene vivas las buenas
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 15000);

server.listen(PORT, () => console.log(`NETBREAKER servidor de salas en el puerto ${PORT}`));

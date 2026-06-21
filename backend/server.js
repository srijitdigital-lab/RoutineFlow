// server.js
import express from "express";
import http from "http";
import { Server as SocketIOServer } from "socket.io";
import cors from "cors";

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new SocketIOServer(server, {
  cors: { origin: "*" },
});

io.on("connection", (socket) => {
  console.log("🔌 Client connected:", socket.id);
  // TODO: emit/receive real‑time routine updates here
});

app.get("/", (_, res) => res.send("RoutineFlow backend is alive!"));

const PORT = process.env.PORT || 4000;
server.listen(PORT, () => console.log(`🚀 Backend listening on http://localhost:${PORT}`));
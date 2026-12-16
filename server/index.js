import "dotenv/config";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express from "express";
import mongoose from "mongoose";
import { Server } from "socket.io";
import Board from "./board.js";
import { isValidPoint, normalizeRoomId, validateStroke } from "./validation.js";

const app = express();
const httpServer = createServer(app);
const port = Number(process.env.PORT) || 5000;
const clientOrigin = process.env.CLIENT_ORIGIN || "http://localhost:5173";
const io = new Server(httpServer, {
  cors: { origin: clientOrigin, methods: ["GET", "POST"] },
});
const clientDist = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../client/dist",
);

app.use(cors({ origin: clientOrigin }));
app.get("/api/health", (_request, response) => {
  response.json({ status: "ok", persistence: mongoose.connection.readyState === 1 });
});
app.use(express.static(clientDist));

io.on("connection", (socket) => {
  let joinedRoom = null;

  socket.on("join-room", async ({ room, name } = {}, acknowledge = () => {}) => {
    const roomId = normalizeRoomId(room);
    const username =
      typeof name === "string" ? name.trim().slice(0, 24) : "";

    if (!roomId || !username) {
      acknowledge({ error: "Enter a valid room name and display name." });
      return;
    }

    if (joinedRoom) {
      await socket.leave(joinedRoom);
      io.to(joinedRoom).emit(
        "room:participants",
        io.sockets.adapter.rooms.get(joinedRoom)?.size ?? 0,
      );
    }

    joinedRoom = roomId;
    socket.data.username = username;
    await socket.join(roomId);

    let strokes = [];
    if (mongoose.connection.readyState === 1) {
      try {
        const board = await Board.findOne({ roomId }).lean();
        strokes = board?.strokes ?? [];
      } catch (error) {
        console.error("Could not load board:", error.message);
      }
    }

    acknowledge({ roomId, username, strokes });
    io.to(roomId).emit(
      "room:participants",
      io.sockets.adapter.rooms.get(roomId)?.size ?? 0,
    );
    socket.to(roomId).emit("room:notice", `${username} joined the board`);
  });

  socket.on("stroke:start", (payload = {}) => {
    if (!joinedRoom || payload.roomId !== joinedRoom || !isValidPoint(payload.point)) {
      return;
    }
    if (typeof payload.id !== "string" || payload.id.length > 80) return;
    if (!/^#[0-9a-fA-F]{6}$/.test(payload.color)) return;
    if (!Number.isFinite(payload.width) || payload.width < 1 || payload.width > 40) return;

    socket.to(joinedRoom).emit("stroke:start", {
      id: payload.id,
      color: payload.color,
      width: payload.width,
      point: payload.point,
    });
  });

  socket.on("stroke:point", (payload = {}) => {
    if (
      joinedRoom &&
      payload.roomId === joinedRoom &&
      typeof payload.id === "string" &&
      isValidPoint(payload.point)
    ) {
      socket.to(joinedRoom).emit("stroke:point", {
        id: payload.id,
        point: payload.point,
      });
    }
  });

  socket.on("stroke:complete", async (payload = {}) => {
    if (!joinedRoom || payload.roomId !== joinedRoom) return;
    const stroke = validateStroke(payload.stroke);
    if (!stroke) return;

    if (mongoose.connection.readyState === 1) {
      try {
        await Board.findOneAndUpdate(
          { roomId: joinedRoom },
          { $push: { strokes: stroke } },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
      } catch (error) {
        console.error("Could not save stroke:", error.message);
      }
    }

    socket.to(joinedRoom).emit("stroke:complete", stroke);
  });

  socket.on("board:clear", async (roomId) => {
    if (!joinedRoom || roomId !== joinedRoom) return;
    if (mongoose.connection.readyState === 1) {
      try {
        await Board.findOneAndUpdate(
          { roomId: joinedRoom },
          { $set: { strokes: [] } },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        );
      } catch (error) {
        console.error("Could not clear board:", error.message);
      }
    }
    io.to(joinedRoom).emit("board:clear");
  });

  socket.on("disconnect", () => {
    if (!joinedRoom) return;
    io.to(joinedRoom).emit(
      "room:participants",
      io.sockets.adapter.rooms.get(joinedRoom)?.size ?? 0,
    );
  });
});

const clientIndex = path.join(clientDist, "index.html");
app.get("*path", (request, response, next) => {
  if (request.path.startsWith("/api/")) return next();
  response.sendFile(clientIndex, (error) => {
    if (error) next();
  });
});

if (process.env.MONGODB_URI) {
  mongoose
    .connect(process.env.MONGODB_URI)
    .then(() => console.log("Connected to MongoDB"))
    .catch((error) => console.error("MongoDB connection failed:", error.message));
} else {
  console.warn("MONGODB_URI is not set; boards will not persist between sessions.");
}

httpServer.listen(port, () => {
  console.log(`BoardCollab server listening on http://localhost:${port}`);
});

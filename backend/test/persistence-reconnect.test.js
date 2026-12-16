import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import dotenv from "dotenv";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { io as createClient } from "socket.io-client";
import { attachSocketServer } from "../src/socket.js";
import roomRoutes from "../src/routes/roomRoutes.js";
import Session from "../src/models/Session.js";
import User from "../src/models/User.js";

dotenv.config();

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function eventOnce(socket, event, predicate = () => true, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, listener);
      reject(new Error(`Timed out waiting for Socket.IO ${event}`));
    }, timeout);
    function listener(value) {
      if (!predicate(value)) return;
      clearTimeout(timer);
      socket.off(event, listener);
      resolve(value);
    }
    socket.on(event, listener);
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    const acknowledge = (timeoutError, result) => {
      if (timeoutError) return reject(timeoutError);
      resolve(result);
    };
    if (event === "canvas:clear") socket.timeout(7000).emit(event, acknowledge);
    else socket.timeout(7000).emit(event, payload, acknowledge);
  });
}

function joinRoom(socket, roomId) {
  return new Promise((resolve, reject) => {
    socket.timeout(7000).emit("room:join", { roomId }, (timeoutError, result) => {
      if (timeoutError) return reject(timeoutError);
      resolve(result);
    });
  });
}

test("MongoDB canvas persistence and Socket.IO reconnect recovery", async (t) => {
  assert.ok(process.env.MONGO_URI, "MONGO_URI must be set (backend/.env is loaded by this test)");
  assert.ok(process.env.JWT_SECRET, "JWT_SECRET must be set (backend/.env is loaded by this test)");
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 5000 });

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const ownerEmail = `persistence-owner-${suffix}@example.invalid`;
  const guestEmail = `persistence-guest-${suffix}@example.invalid`;
  const roomId = `persistence-${suffix}`;
  const owner = await User.create({ name: "Persistence Owner", email: ownerEmail, password: "test-only-hash" });
  const guest = await User.create({ name: "Persistence Guest", email: guestEmail, password: "test-only-hash" });
  const ownerToken = jwt.sign({ userId: owner.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
  const guestToken = jwt.sign({ userId: guest.id }, process.env.JWT_SECRET, { expiresIn: "1h" });
  const room = await Session.create({ roomId, owner: owner.id, users: [{ userId: owner.id, name: owner.name }] });

  const app = express();
  app.use(express.json());
  app.use("/api/rooms", roomRoutes);
  const httpServer = createServer(app);
  const socketServer = attachSocketServer(httpServer, "http://localhost");
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const address = httpServer.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const clients = new Set();

  function connect(tokenProvider = () => ownerToken) {
    const socket = createClient(baseUrl, {
      auth: (callback) => callback({ token: tokenProvider() }),
      reconnection: true,
      reconnectionAttempts: 20,
      reconnectionDelay: 60,
      reconnectionDelayMax: 180,
      timeout: 3000,
    });
    clients.add(socket);
    return new Promise((resolve, reject) => {
      socket.once("connect", () => resolve(socket));
      socket.once("connect_error", reject);
    });
  }

  async function httpGet(path, token) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    return { status: response.status, body: await response.json() };
  }

  let ownerSocket;
  let guestSocket;
  try {
    await t.test("1. drawing types persist after MongoDB confirms the batch", async () => {
      ownerSocket = await connect();
      const joined = await joinRoom(ownerSocket, roomId);
      assert.equal(joined.roomId, roomId);
      const before = (await Session.findOne({ roomId })).lastUpdated;
      await wait(15);
      const shapes = [
        { id: "persist-line", type: "line", data: { points: [1, 2, 3, 4], stroke: "#123456" } },
        { id: "persist-rect", type: "rect", data: { x: 5, y: 6, width: 30, height: 20 } },
        { id: "persist-circle", type: "circle", data: { x: 8, y: 9, width: 18, height: 18 } },
        { id: "persist-text", type: "text", data: { x: 11, y: 12, text: "Saved note" } },
      ];
      const acknowledgements = await Promise.all(shapes.map((element) => emitAck(ownerSocket, "canvas:upsert", { ...element, version: 1 })));
      assert.ok(acknowledgements.every((ack) => ack.ok && ack.persisted));
      const stored = await Session.findOne({ roomId });
      assert.deepEqual(new Set(stored.elements.map((element) => element.type)), new Set(["line", "rect", "circle", "text"]));
      assert.ok(stored.lastUpdated > before, "lastUpdated advances only after the MongoDB write");
    });

    await t.test("2. opening a new client restores the persisted drawing snapshot", async () => {
      ownerSocket.disconnect();
      ownerSocket = await connect();
      const result = await joinRoom(ownerSocket, roomId);
      assert.equal(result.elements.length, 4);
      assert.deepEqual(new Set(result.elements.map((element) => element.id)), new Set(["persist-line", "persist-rect", "persist-circle", "persist-text"]));
    });

    await t.test("3. the room GET endpoint reopens an old room with all elements", async () => {
      const result = await httpGet(`/api/rooms/${roomId}`, ownerToken);
      assert.equal(result.status, 200);
      assert.equal(result.body.id, roomId);
      assert.equal(result.body.elements.length, 4);
    });

    await t.test("4. clearing a canvas is acknowledged only after the empty state is saved", async () => {
      const acknowledgement = await emitAck(ownerSocket, "canvas:clear");
      assert.equal(acknowledgement.ok, true);
      assert.equal(acknowledgement.persisted, true);
      const stored = await Session.findOne({ roomId });
      assert.equal(stored.elements.length, 0);
      assert.ok(stored.elementVersions.every((slot) => slot.deleted));
    });

    await t.test("5. unrelated users cannot fetch or join the room", async () => {
      const response = await httpGet(`/api/rooms/${roomId}`, guestToken);
      assert.equal(response.status, 403);
      guestSocket = await connect(() => guestToken);
      const joined = await joinRoom(guestSocket, roomId);
      assert.equal(joined.error, "Join this room first");
    });

    await t.test("6. a disconnected client reauthenticates and rejoins its room", async () => {
      await fetch(`${baseUrl}/api/rooms/${roomId}/join`, { method: "POST", headers: { Authorization: `Bearer ${guestToken}` } });
      const renewedGuest = await Session.findOne({ roomId });
      assert.ok(renewedGuest.users.some((participant) => participant.userId === guest.id));

      let currentToken = guestToken;
      guestSocket.disconnect();
      guestSocket = await connect(() => currentToken);
      const initialJoin = await joinRoom(guestSocket, roomId);
      assert.equal(initialJoin.roomId, roomId);
      currentToken = jwt.sign({ userId: guest.id }, process.env.JWT_SECRET, { expiresIn: "-1s" });
      const authError = eventOnce(guestSocket, "connect_error", (error) => /expired|invalid/i.test(error.message));
      const disconnected = eventOnce(guestSocket, "disconnect");
      guestSocket.io.engine.close();
      await disconnected;
      await authError;

      currentToken = guestToken;
      const reauthenticated = eventOnce(guestSocket, "connect");
      guestSocket.connect();
      await reauthenticated;
      const recovered = await joinRoom(guestSocket, roomId);
      assert.equal(recovered.roomId, roomId);
    });

    await t.test("7. reconnect recovery returns edits saved by another collaborator", async () => {
      const disconnecting = eventOnce(ownerSocket, "disconnect");
      const recoveredJoin = eventOnce(ownerSocket, "connect").then(() => joinRoom(ownerSocket, roomId));
      ownerSocket.io.engine.close();
      await disconnecting;
      const latest = await emitAck(guestSocket, "canvas:upsert", {
        id: "collaborator-latest", type: "text", version: 1,
        data: { x: 120, y: 90, text: "Added while owner reconnected" },
      });
      assert.equal(latest.persisted, true);
      const recovered = await recoveredJoin;
      assert.equal(recovered.elements.filter((element) => element.id === "collaborator-latest").length, 1);
    });

    await t.test("8. a failed MongoDB save is retried and never acknowledged as saved early", async () => {
      const originalSave = Session.prototype.save;
      let failedOnce = false;
      Session.prototype.save = async function (...args) {
        if (this.roomId === roomId && !failedOnce) {
          failedOnce = true;
          throw new Error("Injected MongoDB save failure for persistence test");
        }
        return originalSave.apply(this, args);
      };
      try {
        const startedAt = Date.now();
        const acknowledgement = await emitAck(ownerSocket, "canvas:upsert", {
          id: "retry-after-failure", type: "rect", version: 1,
          data: { x: 2, y: 3, width: 22, height: 12 },
        });
        assert.equal(failedOnce, true);
        assert.equal(acknowledgement.persisted, true);
        assert.ok(Date.now() - startedAt >= 850, "ack waits for the server retry and successful save");
        assert.ok((await Session.findOne({ roomId })).elements.some((element) => element.id === "retry-after-failure"));
      } finally {
        Session.prototype.save = originalSave;
      }
    });
  } finally {
    for (const socket of clients) socket.disconnect();
    await new Promise((resolve) => socketServer.close(resolve));
    await Promise.all([
      Session.deleteOne({ roomId }),
      User.deleteMany({ _id: { $in: [owner._id, guest._id] } }),
    ]);
    await mongoose.disconnect();
  }
});

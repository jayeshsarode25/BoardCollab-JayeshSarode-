import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import User from "./models/User.js";
import Session from "./models/Session.js";

const allowedTypes = new Set(["line", "rect", "circle", "text"]);
const roomStates = new Map();
const pendingWrites = new Map();
const timers = new Map();
const writesInFlight = new Set();
let socketServer;

function getRoomState(room) {
  let state = roomStates.get(room.roomId);
  if (!state) {
    const elements = new Map(room.elements.map((element) => [element.id, element.toObject?.() ?? element]));
    const versions = new Map((room.elementVersions ?? []).map(({ id, version }) => [id, version]));
    const persistedVersions = new Map(versions);
    for (const element of elements.values()) {
      const version = Math.max(versions.get(element.id) ?? 0, element.version ?? 1);
      versions.set(element.id, version);
      persistedVersions.set(element.id, version);
    }
    state = { elements, versions, persistedVersions };
    roomStates.set(room.roomId, state);
  }
  return state;
}

function makeBatch() {
  return { clear: false, clearVersions: null, operations: new Map(), waiters: [], retryCount: 0 };
}

function scheduleFlush(roomId, delay = 300) {
  if (timers.has(roomId)) return;
  timers.set(roomId, setTimeout(() => flushRoom(roomId), delay));
}

function settle(waiters, result) {
  for (const acknowledge of waiters) {
    try { acknowledge(result); } catch { /* A disconnected client will retry after reconnecting. */ }
  }
}

function mergeBatches(older, newer) {
  const operations = newer.clear
    ? new Map(newer.operations)
    : new Map([...older.operations, ...newer.operations]);
  return {
    clear: older.clear || newer.clear,
    clearVersions: newer.clear ? newer.clearVersions : older.clearVersions,
    operations,
    waiters: [...older.waiters, ...newer.waiters],
    retryCount: Math.max(older.retryCount, newer.retryCount),
  };
}

async function flushRoom(roomId) {
  timers.delete(roomId);
  if (writesInFlight.has(roomId)) return scheduleFlush(roomId, 300);
  const batch = pendingWrites.get(roomId);
  if (!batch) return;
  pendingWrites.delete(roomId);
  writesInFlight.add(roomId);

  try {
    const room = await Session.findOne({ roomId });
    if (!room) {
      settle(batch.waiters, { ok: false, error: "Room no longer exists" });
      return;
    }

    const elements = new Map(room.elements.map((element) => [element.id, element.toObject?.() ?? element]));
    const versionSlots = new Map((room.elementVersions ?? []).map((slot) => [slot.id, { version: slot.version, deleted: slot.deleted }]));
    if (batch.clear) {
      const versionsAtClear = batch.clearVersions ?? roomStates.get(roomId)?.versions;
      if (versionsAtClear) for (const [id, version] of versionsAtClear) {
        versionSlots.set(id, { version: Math.max(versionSlots.get(id)?.version ?? 0, version), deleted: true });
      }
      else for (const element of elements.values()) {
        const nextVersion = Math.max(versionSlots.get(element.id)?.version ?? 0, element.version ?? 1) + 1;
        versionSlots.set(element.id, { version: nextVersion, deleted: true });
      }
      elements.clear();
    }

    for (const operation of batch.operations.values()) {
      const currentVersion = versionSlots.get(operation.id)?.version ?? elements.get(operation.id)?.version ?? 0;
      if (operation.version <= currentVersion) continue;
      versionSlots.set(operation.id, { version: operation.version, deleted: operation.action === "delete" });
      if (operation.action === "delete") elements.delete(operation.id);
      else elements.set(operation.id, { id: operation.id, type: operation.type, data: operation.data, userId: operation.userId, version: operation.version, timestamp: new Date() });
    }

    room.elements = [...elements.values()];
    room.elementVersions = [...versionSlots].map(([id, slot]) => ({ id, ...slot }));
    room.lastUpdated = new Date();
    await room.save();

    const state = roomStates.get(roomId);
    if (state) {
      for (const [id, slot] of versionSlots) {
        state.persistedVersions.set(id, Math.max(state.persistedVersions.get(id) ?? 0, slot.version));
      }
    }
    socketServer?.to(roomId).emit("canvas:persisted", { lastUpdated: room.lastUpdated });
    settle(batch.waiters, { ok: true, persisted: true, lastUpdated: room.lastUpdated });
  } catch (error) {
    console.error(`Canvas batch save failed for room ${roomId}:`, error.message);
    const newerBatch = pendingWrites.get(roomId);
    pendingWrites.set(roomId, newerBatch ? mergeBatches(batch, newerBatch) : batch);
    const retained = pendingWrites.get(roomId);
    retained.retryCount += 1;
    scheduleFlush(roomId, Math.min(1000 * (2 ** Math.min(retained.retryCount - 1, 4)), 15000));
  } finally {
    writesInFlight.delete(roomId);
    if (pendingWrites.has(roomId) && !timers.has(roomId)) scheduleFlush(roomId, 300);
  }
}

function addWaiter(batch, acknowledge) {
  if (typeof acknowledge === "function") batch.waiters.push(acknowledge);
}

function queueOperation(roomId, operation, acknowledge) {
  const batch = pendingWrites.get(roomId) ?? makeBatch();
  batch.operations.set(operation.id, operation);
  addWaiter(batch, acknowledge);
  pendingWrites.set(roomId, batch);
  scheduleFlush(roomId);
}

export function attachSocketServer(httpServer, clientUrl) {
  const io = new Server(httpServer, {
    cors: { origin: clientUrl || "http://localhost:5173", methods: ["GET", "POST"] },
  });
  socketServer = io;

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (!token || !process.env.JWT_SECRET) return next(new Error("Authentication required"));
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      const user = await User.findById(payload.userId).select("name email");
      if (!user) return next(new Error("Account no longer exists"));
      socket.data.user = { id: user._id.toString(), name: user.name, email: user.email };
      return next();
    } catch {
      return next(new Error("Invalid or expired token"));
    }
  });

  async function emitPresence(roomId) {
    const sockets = await io.in(roomId).fetchSockets();
    const unique = new Map(sockets.map((client) => [client.data.user.id, { userId: client.data.user.id, name: client.data.user.name }]));
    io.to(roomId).emit("presence:update", [...unique.values()]);
  }

  io.on("connection", (socket) => {
    socket.on("room:join", async ({ roomId } = {}, acknowledge = () => {}) => {
      try {
        if (typeof roomId !== "string" || !roomId.trim()) return acknowledge({ error: "Room ID is required" });
        const room = await Session.findOne({ roomId: roomId.trim() });
        if (!room) return acknowledge({ error: "Room not found" });
        const isMember = room.owner?.toString() === socket.data.user.id
          || room.users.some((participant) => participant.userId === socket.data.user.id);
        if (!isMember) return acknowledge({ error: "Join this room first" });
        socket.join(room.roomId);
        const state = getRoomState(room);
        acknowledge({
          roomId: room.roomId,
          elements: [...state.elements.values()],
          versions: Object.fromEntries(state.versions),
          lastUpdated: room.lastUpdated,
          persisted: !pendingWrites.has(room.roomId) && !writesInFlight.has(room.roomId),
        });
        await emitPresence(room.roomId);
      } catch (error) {
        acknowledge({ error: "Unable to join room" });
      }
    });

    socket.on("canvas:upsert", (element, acknowledge) => {
      const roomId = [...socket.rooms].find((id) => id !== socket.id);
      if (!roomId || !element || typeof element.id !== "string" || !allowedTypes.has(element.type) || !element.data || typeof element.data !== "object" || !Number.isInteger(element.version) || element.version < 1) {
        return acknowledge?.({ ok: false, error: "Invalid canvas element" });
      }
      const state = roomStates.get(roomId);
      if (!state) return acknowledge?.({ ok: false, error: "Join the room before drawing" });
      const currentVersion = state.versions.get(element.id) ?? 0;
      if (element.version <= currentVersion) {
        const persistedVersion = state.persistedVersions.get(element.id) ?? 0;
        if (persistedVersion >= element.version) return acknowledge?.({ ok: true, persisted: true, version: persistedVersion });
        const batch = pendingWrites.get(roomId);
        if (batch && (batch.clear || batch.operations.has(element.id))) return addWaiter(batch, acknowledge);
        return acknowledge?.({ ok: false, error: "Canvas update is stale", latestVersion: currentVersion });
      }

      const safeElement = { id: element.id, type: element.type, data: element.data, userId: socket.data.user.id, version: element.version, timestamp: new Date() };
      state.versions.set(element.id, element.version);
      state.elements.set(element.id, safeElement);
      io.to(roomId).emit("canvas:upsert", safeElement);
      queueOperation(roomId, { action: "upsert", ...safeElement }, acknowledge);
    });

    socket.on("canvas:delete", ({ id, version } = {}, acknowledge) => {
      const roomId = [...socket.rooms].find((room) => room !== socket.id);
      if (!roomId || typeof id !== "string" || !Number.isInteger(version) || version < 1) return acknowledge?.({ ok: false, error: "Invalid canvas delete" });
      const state = roomStates.get(roomId);
      if (!state) return acknowledge?.({ ok: false, error: "Join the room before drawing" });
      const currentVersion = state.versions.get(id) ?? 0;
      if (version <= currentVersion) {
        const persistedVersion = state.persistedVersions.get(id) ?? 0;
        if (persistedVersion >= version) return acknowledge?.({ ok: true, persisted: true, version: persistedVersion });
        const batch = pendingWrites.get(roomId);
        if (batch && (batch.clear || batch.operations.has(id))) return addWaiter(batch, acknowledge);
        return acknowledge?.({ ok: false, error: "Canvas delete is stale", latestVersion: currentVersion });
      }
      state.versions.set(id, version);
      state.elements.delete(id);
      io.to(roomId).emit("canvas:delete", { id, version, userId: socket.data.user.id });
      queueOperation(roomId, { action: "delete", id, version, userId: socket.data.user.id }, acknowledge);
    });

    socket.on("canvas:clear", (acknowledge) => {
      const roomId = [...socket.rooms].find((room) => room !== socket.id);
      if (!roomId) return acknowledge?.({ ok: false, error: "Join the room before clearing" });
      const state = roomStates.get(roomId);
      if (state) {
        for (const [id, version] of state.versions) state.versions.set(id, version + 1);
        state.elements.clear();
      }
      io.to(roomId).emit("canvas:clear", { userId: socket.data.user.id });
      const batch = pendingWrites.get(roomId) ?? makeBatch();
      batch.clear = true;
      batch.clearVersions = new Map(state?.versions ?? []);
      batch.operations.clear();
      addWaiter(batch, acknowledge);
      pendingWrites.set(roomId, batch);
      scheduleFlush(roomId);
    });

    socket.on("disconnecting", () => {
      for (const roomId of socket.rooms) if (roomId !== socket.id) setImmediate(() => emitPresence(roomId));
    });
  });
  return io;
}

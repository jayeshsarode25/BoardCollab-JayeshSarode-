import express from "express";
import { randomBytes } from "node:crypto";
import Session from "../models/Session.js";
import requireAuth from "../middleware/auth.js";

const router = express.Router();
router.use(requireAuth);

function roomView(room) {
  return {
    id: room.roomId,
    owner: room.owner?.toString() ?? null,
    elements: room.elements,
    participants: room.users.map(({ userId, name, joinedAt }) => ({ userId, name, joinedAt })),
    lastUpdated: room.lastUpdated,
  };
}

// Create a room, generating an invite id when one is not supplied.
router.post("/", async (req, res) => {
  try {
    const roomId = typeof req.body?.roomId === "string" && req.body.roomId.trim()
      ? req.body.roomId.trim()
      : randomBytes(6).toString("base64url");
    if (roomId.length > 80) return res.status(400).json({ message: "Room ID must be 80 characters or fewer" });

    const room = await Session.create({
      roomId,
      owner: req.user.id,
      elements: [],
      users: [{ userId: req.user.id, name: req.user.name }],
    });
    return res.status(201).json({ message: "Room created successfully", room: roomView(room) });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ message: "Room already exists" });
    console.error("Room creation failed:", error.message);
    return res.status(500).json({ message: "Unable to create room right now" });
  }
});

// Return only rooms owned by or explicitly shared with the authenticated user.
router.get("/", async (req, res) => {
  try {
    const rooms = await Session.find({
      $or: [{ owner: req.user.id }, { "users.userId": req.user.id }],
    })
      .select("roomId owner users lastUpdated")
      .sort({ lastUpdated: -1 })
      .lean();

    return res.json({
      sessions: rooms.map((room) => ({
        id: room.roomId,
        name: "Untitled Whiteboard",
        lastUpdated: room.lastUpdated,
        participantCount: new Set([
          ...(room.owner ? [room.owner.toString()] : []),
          ...(room.users ?? []).map((participant) => participant.userId),
        ]).size,
      })),
    });
  } catch (error) {
    console.error("Recent sessions fetch failed:", error.message);
    return res.status(500).json({ message: "Unable to load recent sessions right now" });
  }
});

// Joining records the user once and returns the persisted canvas snapshot.
router.post("/:id/join", async (req, res) => {
  try {
    const room = await Session.findOne({ roomId: req.params.id });
    if (!room) return res.status(404).json({ message: "Room not found" });
    const isMember = room.owner?.toString() === req.user.id
      || room.users.some((participant) => participant.userId === req.user.id);
    if (!isMember) {
      room.users.push({ userId: req.user.id, name: req.user.name });
      await room.save();
    }
    return res.json({ message: "Joined room successfully", room: roomView(room) });
  } catch (error) {
    console.error("Joining room failed:", error.message);
    return res.status(500).json({ message: "Unable to join room right now" });
  }
});

router.get("/:id", async (req, res) => {
  try {
    const room = await Session.findOne({ roomId: req.params.id });
    if (!room) return res.status(404).json({ message: "Room not found" });
    const isMember = room.owner?.toString() === req.user.id
      || room.users.some((participant) => participant.userId === req.user.id);
    if (!isMember) {
      return res.status(403).json({ message: "Join this room before viewing it" });
    }
    return res.json(roomView(room));
  } catch (error) {
    console.error("Room fetch failed:", error.message);
    return res.status(500).json({ message: "Unable to fetch room right now" });
  }
});

// Merge a canvas snapshot by element id. Higher versions win; equal versions keep
// the stored value, which makes duplicate retries safe for the current room size.
router.put("/:id/elements", async (req, res) => {
  try {
    const { elements } = req.body ?? {};
    if (!Array.isArray(elements) || elements.length > 2000) {
      return res.status(400).json({ message: "Elements must be an array of at most 2000 items" });
    }
    if (elements.some((element) => !element?.id || typeof element.id !== "string" || !element.type || typeof element.type !== "string" || !element.data || typeof element.data !== "object")) {
      return res.status(400).json({ message: "Each element needs an id, type and data object" });
    }
    const room = await Session.findOne({ roomId: req.params.id });
    if (!room) return res.status(404).json({ message: "Room not found" });
    if (room.owner?.toString() !== req.user.id && !room.users.some((participant) => participant.userId === req.user.id)) return res.status(403).json({ message: "Join this room before editing it" });

    const byId = new Map(room.elements.map((element) => [element.id, element]));
    const versions = new Map((room.elementVersions ?? []).map((slot) => [slot.id, { version: slot.version, deleted: slot.deleted }]));
    for (const current of byId.values()) {
      const stored = versions.get(current.id);
      if (!stored || stored.version < current.version) versions.set(current.id, { version: current.version, deleted: false });
    }
    for (const incoming of elements) {
      const currentVersion = versions.get(incoming.id)?.version ?? byId.get(incoming.id)?.version ?? 0;
      const version = Number.isInteger(incoming.version) && incoming.version > 0 ? incoming.version : 1;
      if (version > currentVersion) {
        byId.set(incoming.id, { id: incoming.id, type: incoming.type, data: incoming.data, userId: req.user.id, version, timestamp: new Date() });
        versions.set(incoming.id, { version, deleted: false });
      }
    }
    room.elements = [...byId.values()];
    room.elementVersions = [...versions].map(([id, slot]) => ({ id, ...slot }));
    room.lastUpdated = new Date();
    await room.save();
    return res.json({ elements: room.elements, lastUpdated: room.lastUpdated });
  } catch (error) {
    console.error("Canvas save failed:", error.message);
    return res.status(500).json({ message: "Unable to save canvas right now" });
  }
});

router.delete("/:id/elements", async (req, res) => {
  try {
    const room = await Session.findOne({ roomId: req.params.id });
    if (!room) return res.status(404).json({ message: "Room not found" });
    if (room.owner?.toString() !== req.user.id && !room.users.some((participant) => participant.userId === req.user.id)) return res.status(403).json({ message: "Join this room before editing it" });
    const versions = new Map((room.elementVersions ?? []).map((slot) => [slot.id, { version: slot.version, deleted: slot.deleted }]));
    for (const element of room.elements) {
      const nextVersion = Math.max(versions.get(element.id)?.version ?? 0, element.version ?? 1) + 1;
      versions.set(element.id, { version: nextVersion, deleted: true });
    }
    room.elements = [];
    room.elementVersions = [...versions].map(([id, slot]) => ({ id, ...slot }));
    room.lastUpdated = new Date();
    await room.save();
    return res.json({ elements: [], lastUpdated: room.lastUpdated });
  } catch (error) {
    console.error("Canvas clear failed:", error.message);
    return res.status(500).json({ message: "Unable to clear canvas right now" });
  }
});

export default router;

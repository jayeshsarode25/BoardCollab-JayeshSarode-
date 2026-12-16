import test from "node:test";
import assert from "node:assert/strict";
import { isValidPoint, normalizeRoomId, validateStroke } from "./validation.js";

test("room names are normalized and restricted to safe identifiers", () => {
  assert.equal(normalizeRoomId("  Team-Board_2 "), "team-board_2");
  assert.equal(normalizeRoomId(""), null);
  assert.equal(normalizeRoomId("../private"), null);
  assert.equal(normalizeRoomId("x".repeat(41)), null);
});

test("points must be finite normalized canvas coordinates", () => {
  assert.equal(isValidPoint({ x: 0, y: 1 }), true);
  assert.equal(isValidPoint({ x: -0.1, y: 0.5 }), false);
  assert.equal(isValidPoint({ x: Infinity, y: 0.5 }), false);
});

test("stroke validation accepts bounded strokes and rejects malformed data", () => {
  const stroke = {
    id: "stroke-1",
    color: "#123abc",
    width: 4,
    points: [{ x: 0, y: 0.5 }, { x: 1, y: 1 }],
  };
  assert.deepEqual(validateStroke(stroke), stroke);
  assert.equal(validateStroke({ ...stroke, color: "red" }), null);
  assert.equal(validateStroke({ ...stroke, points: [] }), null);
  assert.equal(validateStroke({ ...stroke, width: 50 }), null);
});

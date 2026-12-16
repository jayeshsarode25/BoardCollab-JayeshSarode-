const roomPattern = /^[a-zA-Z0-9_-]{1,40}$/;
const colorPattern = /^#[0-9a-fA-F]{6}$/;

export function normalizeRoomId(value) {
  if (typeof value !== "string") return null;
  const roomId = value.trim();
  return roomPattern.test(roomId) ? roomId.toLowerCase() : null;
}

export function isValidPoint(point) {
  return (
    point &&
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    point.x >= 0 &&
    point.x <= 1 &&
    point.y >= 0 &&
    point.y <= 1
  );
}

export function validateStroke(stroke) {
  if (
    !stroke ||
    typeof stroke.id !== "string" ||
    stroke.id.length > 80 ||
    !colorPattern.test(stroke.color) ||
    !Number.isFinite(stroke.width) ||
    stroke.width < 1 ||
    stroke.width > 40 ||
    !Array.isArray(stroke.points) ||
    stroke.points.length < 1 ||
    stroke.points.length > 5000 ||
    !stroke.points.every(isValidPoint)
  ) {
    return null;
  }

  return {
    id: stroke.id,
    color: stroke.color,
    width: stroke.width,
    points: stroke.points.map(({ x, y }) => ({ x, y })),
  };
}

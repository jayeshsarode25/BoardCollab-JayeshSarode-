import { useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import "./App.css";

const colors = ["#20242c", "#e55353", "#f0a52b", "#35a878", "#4d7fe8", "#9659d8"];

function drawStroke(context, stroke, width, height) {
  const points = stroke.points ?? [];
  if (!points.length) return;

  context.strokeStyle = stroke.color;
  context.fillStyle = stroke.color;
  context.lineWidth = stroke.width;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.beginPath();
  context.moveTo(points[0].x * width, points[0].y * height);
  if (points.length === 1) {
    context.arc(
      points[0].x * width,
      points[0].y * height,
      stroke.width / 2,
      0,
      Math.PI * 2,
    );
    context.fill();
    return;
  }
  for (const point of points.slice(1)) {
    context.lineTo(point.x * width, point.y * height);
  }
  context.stroke();
}

function renderCanvas(canvas, strokes, activeStrokes) {
  if (!canvas) return;
  const bounds = canvas.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;

  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(bounds.width * scale);
  canvas.height = Math.round(bounds.height * scale);
  const context = canvas.getContext("2d");
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.clearRect(0, 0, bounds.width, bounds.height);
  for (const stroke of strokes) drawStroke(context, stroke, bounds.width, bounds.height);
  for (const stroke of activeStrokes.values()) {
    drawStroke(context, stroke, bounds.width, bounds.height);
  }
}

function App() {
  const canvasRef = useRef(null);
  const socketRef = useRef(null);
  const joinedRoomRef = useRef("");
  const strokesRef = useRef([]);
  const activeStrokesRef = useRef(new Map());
  const localStrokeRef = useRef(null);
  const [name, setName] = useState("");
  const [room, setRoom] = useState(
    new URLSearchParams(window.location.search).get("room") ?? "",
  );
  const [joinedRoom, setJoinedRoom] = useState("");
  const [strokes, setStrokes] = useState([]);
  const [color, setColor] = useState(colors[0]);
  const [brushSize, setBrushSize] = useState(4);
  const [participants, setParticipants] = useState(0);
  const [connected, setConnected] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const socket = io(import.meta.env.VITE_SERVER_URL || "http://localhost:5000", {
      autoConnect: false,
    });
    socketRef.current = socket;

    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));
    socket.on("room:participants", setParticipants);
    socket.on("room:notice", (message) => {
      setNotice(message);
      window.setTimeout(() => setNotice(""), 3000);
    });
    socket.on("stroke:start", (stroke) => {
      activeStrokesRef.current.set(stroke.id, { ...stroke, points: [stroke.point] });
      renderCanvas(canvasRef.current, strokesRef.current, activeStrokesRef.current);
    });
    socket.on("stroke:point", ({ id, point }) => {
      const stroke = activeStrokesRef.current.get(id);
      if (!stroke) return;
      stroke.points.push(point);
      renderCanvas(canvasRef.current, strokesRef.current, activeStrokesRef.current);
    });
    socket.on("stroke:complete", (stroke) => {
      activeStrokesRef.current.delete(stroke.id);
      strokesRef.current = [...strokesRef.current, stroke];
      setStrokes(strokesRef.current);
    });
    socket.on("board:clear", () => {
      activeStrokesRef.current.clear();
      strokesRef.current = [];
      setStrokes([]);
    });
    socket.connect();

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, []);

  useEffect(() => {
    strokesRef.current = strokes;
    renderCanvas(canvasRef.current, strokes, activeStrokesRef.current);
  }, [strokes]);

  useEffect(() => {
    const resizeCanvas = () =>
      renderCanvas(canvasRef.current, strokesRef.current, activeStrokesRef.current);
    window.addEventListener("resize", resizeCanvas);
    return () => window.removeEventListener("resize", resizeCanvas);
  }, []);

  function joinBoard(event) {
    event.preventDefault();
    setError("");
    if (!socketRef.current?.connected) {
      setError("Connecting to the board server. Please try again in a moment.");
      return;
    }

    socketRef.current.emit(
      "join-room",
      { room, name },
      (response) => {
        if (response.error) {
          setError(response.error);
          return;
        }
        joinedRoomRef.current = response.roomId;
        setJoinedRoom(response.roomId);
        setRoom(response.roomId);
        strokesRef.current = response.strokes ?? [];
        setStrokes(strokesRef.current);
        window.history.replaceState(
          null,
          "",
          `${window.location.pathname}?room=${encodeURIComponent(response.roomId)}`,
        );
      },
    );
  }

  function getPoint(event) {
    const bounds = canvasRef.current.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
      y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
    };
  }

  function startStroke(event) {
    if (!joinedRoomRef.current || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = getPoint(event);
    const stroke = {
      id: crypto.randomUUID(),
      color,
      width: brushSize,
      points: [point],
    };
    localStrokeRef.current = stroke;
    activeStrokesRef.current.set(stroke.id, stroke);
    socketRef.current.emit("stroke:start", {
      roomId: joinedRoomRef.current,
      id: stroke.id,
      color: stroke.color,
      width: stroke.width,
      point,
    });
    renderCanvas(canvasRef.current, strokesRef.current, activeStrokesRef.current);
  }

  function continueStroke(event) {
    const stroke = localStrokeRef.current;
    if (!stroke) return;
    const point = getPoint(event);
    stroke.points.push(point);
    socketRef.current.emit("stroke:point", {
      roomId: joinedRoomRef.current,
      id: stroke.id,
      point,
    });
    renderCanvas(canvasRef.current, strokesRef.current, activeStrokesRef.current);
  }

  function finishStroke() {
    const stroke = localStrokeRef.current;
    if (!stroke) return;
    localStrokeRef.current = null;
    activeStrokesRef.current.delete(stroke.id);
    socketRef.current.emit("stroke:complete", {
      roomId: joinedRoomRef.current,
      stroke,
    });
    strokesRef.current = [...strokesRef.current, stroke];
    setStrokes(strokesRef.current);
  }

  function clearBoard() {
    if (!joinedRoomRef.current) return;
    socketRef.current.emit("board:clear", joinedRoomRef.current);
  }

  async function copyInvite() {
    const invite = new URL(window.location.href);
    invite.searchParams.set("room", joinedRoom);
    try {
      await navigator.clipboard.writeText(invite.toString());
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Could not copy the invite link. Copy it from your browser address bar.");
    }
  }

  if (!joinedRoom) {
    return (
      <main className="welcome">
        <div className="welcome-card">
          <div className="brand-mark" aria-hidden="true">B</div>
          <p className="eyebrow">A shared space to think out loud</p>
          <h1>Ideas are better<br />when drawn together.</h1>
          <p className="welcome-copy">
            Open a room, invite your team, and sketch in real time on one
            collaborative canvas.
          </p>
          <form className="join-form" onSubmit={joinBoard}>
            <label>
              Your name
              <input
                autoComplete="name"
                maxLength={24}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Alex"
                required
                value={name}
              />
            </label>
            <label>
              Room name
              <input
                maxLength={40}
                onChange={(event) => setRoom(event.target.value)}
                placeholder="e.g. product-brainstorm"
                required
                value={room}
              />
            </label>
            {error && <p className="form-error" role="alert">{error}</p>}
            <button className="primary-button" type="submit">
              Create or join a board <span aria-hidden="true">→</span>
            </button>
          </form>
          <div className="connection-note">
            <span className={`status-dot ${connected ? "online" : ""}`} />
            {connected ? "Board server connected" : "Connecting to board server…"}
          </div>
        </div>
        <div className="welcome-art" aria-hidden="true">
          <div className="art-note note-one">big ideas<br />start here</div>
          <div className="art-note note-two">✦</div>
          <div className="art-circle" />
          <svg className="art-squiggle" viewBox="0 0 300 180" fill="none">
            <path d="M12 146C49 35 89 188 130 78S211 24 226 112s37 52 62-18" stroke="currentColor" strokeWidth="8" strokeLinecap="round" />
          </svg>
        </div>
      </main>
    );
  }

  return (
    <main className="workspace">
      <header className="topbar">
        <a className="brand" href="/" aria-label="BoardCollab home">
          <span className="brand-mark">B</span>
          <span>boardcollab</span>
        </a>
        <div className="room-heading">
          <span className="room-label">Workspace</span>
          <strong>{joinedRoom}</strong>
        </div>
        <div className="topbar-actions">
          <div className="collaborators" title={`${participants} people in this room`}>
            <span className="people-icon" aria-hidden="true">♧</span>
            <span>{participants} here</span>
          </div>
          <button className="invite-button" onClick={copyInvite} type="button">
            {copied ? "Link copied!" : "↗ Invite"}
          </button>
          <span className={`connection-pill ${connected ? "online" : ""}`}>
            <span className="status-dot" /> {connected ? "Live" : "Reconnecting"}
          </span>
        </div>
      </header>

      <section className="board-shell" aria-label={`${joinedRoom} whiteboard`}>
        <div className="board-toolbar">
          <div className="tool-group" aria-label="Drawing tools">
            <button
              aria-label="Pen"
              aria-pressed={color !== "#ffffff"}
              className={`tool-button ${color !== "#ffffff" ? "selected" : ""}`}
              onClick={() => setColor(colors[0])}
              title="Pen"
              type="button"
            >✎</button>
            <button
              aria-label="Eraser"
              aria-pressed={color === "#ffffff"}
              className={`tool-button ${color === "#ffffff" ? "selected" : ""}`}
              onClick={() => setColor("#ffffff")}
              title="Eraser"
              type="button"
            >⌫</button>
          </div>
          <span className="toolbar-divider" />
          <div className="color-group" aria-label="Ink color">
            {colors.map((option) => (
              <button
                aria-label={`Use ${option} ink`}
                aria-pressed={color === option}
                className={`color-swatch ${color === option ? "active" : ""}`}
                key={option}
                onClick={() => setColor(option)}
                style={{ "--swatch": option }}
                type="button"
              />
            ))}
          </div>
          <span className="toolbar-divider" />
          <label className="size-control">
            <span>Size</span>
            <input
              aria-label="Brush size"
              max="18"
              min="2"
              onChange={(event) => setBrushSize(Number(event.target.value))}
              type="range"
              value={brushSize}
            />
          </label>
          <button className="clear-button" onClick={clearBoard} type="button">
            <span aria-hidden="true">⌫</span> Clear board
          </button>
        </div>
        <div className="canvas-wrap">
          <canvas
            aria-label="Whiteboard drawing area"
            className="drawing-canvas"
            onPointerCancel={finishStroke}
            onPointerDown={startStroke}
            onPointerMove={continueStroke}
            onPointerUp={finishStroke}
            ref={canvasRef}
          />
          {notice && <div className="room-notice" role="status">{notice}</div>}
          <div className="canvas-tip">Draw anywhere · Changes are shared live</div>
        </div>
        <footer className="board-footer">
          <span>Room <strong>{joinedRoom}</strong></span>
          <span>Made for making things together <span aria-hidden="true">✦</span></span>
        </footer>
      </section>
    </main>
  );
}

export default App;

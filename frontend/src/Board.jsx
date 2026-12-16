import { useEffect, useRef, useState } from "react";
import { Circle, Layer, Line, Rect, Stage, Text } from "react-konva";
import { io } from "socket.io-client";
import "./Board.css";

const initialColors = ["#263d31", "#c87958", "#d3a84f", "#688baf", "#aa83ac"];
const makeId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const pendingStorageKey = (roomId) => `boardcollab-pending:${roomId}`;

function readPendingOperations(roomId) {
  try {
    const records = JSON.parse(sessionStorage.getItem(pendingStorageKey(roomId)) || "[]");
    return new Map(records.map((record) => [record.key, record]));
  } catch {
    return new Map();
  }
}

function Board({ room, user, token, onBack }) {
  const stageRef = useRef(null);
  const containerRef = useRef(null);
  const socketRef = useRef(null);
  const joinedRoomRef = useRef(false);
  const pendingOpsRef = useRef(readPendingOperations(room.id));
  const inFlightOpsRef = useRef(new Set());
  const retryTimerRef = useRef(null);
  const joinRetryTimerRef = useRef(null);
  const sendPendingRef = useRef(() => {});
  const persistPendingRef = useRef(() => {});
  const outboxStorageFailedRef = useRef(false);
  const versionsRef = useRef(
    new Map(
      (room.elements ?? []).map((element) => [
        element.id,
        element.version ?? 1,
      ]),
    ),
  );
  const [size, setSize] = useState({ width: 900, height: 560 });
  const [elements, setElements] = useState(room.elements ?? []);
  const [tool, setTool] = useState("pen");
  const [color, setColor] = useState(initialColors[0]);
  const [customColor, setCustomColor] = useState(initialColors[0]);
  const [draft, setDraft] = useState(null);
  const [undoStack, setUndoStack] = useState([]);
  const [redoStack, setRedoStack] = useState([]);
  const [connectionState, setConnectionState] = useState("connecting");
  const [persistenceState, setPersistenceState] = useState(pendingOpsRef.current.size ? "saving" : "saved");
  const [persistenceMessage, setPersistenceMessage] = useState("");
  const [copied, setCopied] = useState(false);
  const [participants, setParticipants] = useState(room.participants ?? []);
  const drawing = useRef(false);

  function persistPendingOperations() {
    try {
      const records = [...pendingOpsRef.current.values()];
      if (records.length) sessionStorage.setItem(pendingStorageKey(room.id), JSON.stringify(records));
      else sessionStorage.removeItem(pendingStorageKey(room.id));
      outboxStorageFailedRef.current = false;
      return true;
    } catch {
      outboxStorageFailedRef.current = true;
      setPersistenceState("error");
      setPersistenceMessage("Could not store pending edits in this tab. Keep it open while reconnecting.");
      return false;
    }
  }

  function queuePendingOperation(operation) {
    operation.requestId = makeId();
    inFlightOpsRef.current.delete(operation.key);
    pendingOpsRef.current.set(operation.key, operation);
    const hasBlocked = [...pendingOpsRef.current.values()].some((item) => item.blocked);
    setPersistenceState(hasBlocked ? "error" : "saving");
    if (!hasBlocked) setPersistenceMessage("");
    persistPendingOperations();
    sendPendingOperations();
  }

  function settlePendingOperation(operation, result) {
      const current = pendingOpsRef.current.get(operation.key);
    if (!current || current.requestId !== operation.requestId) return;
    if (result?.ok) {
      pendingOpsRef.current.delete(operation.key);
      inFlightOpsRef.current.delete(operation.key);
      const outboxStored = persistPendingOperations();
      const hasBlocked = [...pendingOpsRef.current.values()].some((item) => item.blocked);
      const hasPending = pendingOpsRef.current.size > 0;
      if (!outboxStored) return;
      setPersistenceState(hasBlocked ? "error" : hasPending ? "saving" : "saved");
      if (!hasBlocked && !hasPending) setPersistenceMessage("");
      return;
    }
    if (result?.latestVersion) {
      current.blocked = true;
      inFlightOpsRef.current.delete(operation.key);
      persistPendingOperations();
      setPersistenceState("error");
      setPersistenceMessage("A newer canvas edit conflicts with a pending local edit. It is retained in this tab.");
      return;
    }
    inFlightOpsRef.current.delete(operation.key);
    setPersistenceState("error");
    setPersistenceMessage(result?.error || "Save is still pending. Your edit is retained and will retry.");
    schedulePendingRetry();
  }

  function sendPendingOperations() {
    const socket = socketRef.current;
    if (!socket?.connected || !joinedRoomRef.current) return;
    for (const operation of pendingOpsRef.current.values()) {
      if (operation.blocked || inFlightOpsRef.current.has(operation.key)) continue;
      const event = operation.kind === "clear" ? "canvas:clear" : operation.kind === "delete" ? "canvas:delete" : "canvas:upsert";
      const payload = operation.kind === "clear" ? undefined : operation.payload;
      inFlightOpsRef.current.add(operation.key);
      const acknowledge = (timeoutError, result) => {
        if (timeoutError) return settlePendingOperation(operation, null);
        settlePendingOperation(operation, result);
      };
      if (operation.kind === "clear") socket.timeout(5000).emit(event, acknowledge);
      else socket.timeout(5000).emit(event, payload, acknowledge);
    }
  }

  function schedulePendingRetry() {
    if (retryTimerRef.current) return;
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      for (const operation of pendingOpsRef.current.values()) inFlightOpsRef.current.delete(operation.key);
      sendPendingOperations();
    }, 1500);
  }

  sendPendingRef.current = sendPendingOperations;
  persistPendingRef.current = persistPendingOperations;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const resize = new ResizeObserver(([entry]) =>
      setSize({
        width: entry.contentRect.width,
        height: Math.max(340, entry.contentRect.height),
      }),
    );
    resize.observe(el);
    return () => resize.disconnect();
  }, []);

  useEffect(() => {
    let disposed = false;
    const socket = io(import.meta.env.VITE_API_URL || "http://localhost:5001", {
      auth: { token },
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 500,
      reconnectionDelayMax: 5000,
      timeout: 6000,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      joinedRoomRef.current = false;
      setConnectionState("reconnecting");
      socket.timeout(6000).emit("room:join", { roomId: room.id }, (timeoutError, result) => {
        if (disposed) return;
        if (timeoutError || result?.error) {
          joinedRoomRef.current = false;
          setConnectionState("offline");
          setPersistenceState("error");
          setPersistenceMessage(result?.error || "Could not rejoin the room. Pending edits are retained.");
          if (timeoutError || result?.error === "Unable to join room") {
            setConnectionState("reconnecting");
            socket.disconnect();
            joinRetryTimerRef.current = setTimeout(() => socket.connect(), 1000);
          }
          return;
        }

        const snapshot = result.elements ?? [];
        const serverVersions = new Map(Object.entries(result.versions ?? {}).map(([id, version]) => [id, Number(version)]));
        for (const element of snapshot) serverVersions.set(element.id, Math.max(serverVersions.get(element.id) ?? 0, element.version ?? 1));
        const merged = new Map(snapshot.map(element => [element.id, element]));
        let hasConflict = false;

        for (const operation of pendingOpsRef.current.values()) {
          if (operation.blocked) {
            hasConflict = true;
            continue;
          }
          if (operation.kind === "clear") {
            const base = new Map(Object.entries(operation.baseVersions ?? {}).map(([id, version]) => [id, Number(version)]));
            const sameBase = snapshot.length === (operation.baseElements?.length ?? 0)
              && snapshot.every(element => operation.baseElements.some(baseElement => baseElement.id === element.id && baseElement.version === element.version));
            const alreadyClear = snapshot.length === 0 && [...base].every(([id, version]) => (serverVersions.get(id) ?? 0) > version);
            if (alreadyClear) pendingOpsRef.current.delete(operation.key);
            else if (sameBase || snapshot.length === 0) merged.clear();
            else {
              operation.blocked = true;
              hasConflict = true;
            }
            continue;
          }
          const id = operation.kind === "upsert" ? operation.payload.id : operation.payload.id;
          const localVersion = operation.payload.version;
          const serverVersion = serverVersions.get(id) ?? 0;
          if (localVersion > serverVersion) {
            if (operation.kind === "delete") merged.delete(id);
            else merged.set(id, operation.payload);
          } else if (localVersion < serverVersion) {
            operation.blocked = true;
            hasConflict = true;
          }
        }

        versionsRef.current = serverVersions;
        for (const operation of pendingOpsRef.current.values()) {
          if (operation.kind !== "clear" && operation.payload?.version) {
            versionsRef.current.set(operation.payload.id, Math.max(versionsRef.current.get(operation.payload.id) ?? 0, operation.payload.version));
          }
        }
        persistPendingRef.current();
        setElements([...merged.values()]);
        joinedRoomRef.current = true;
        setConnectionState("online");
        if (hasConflict) {
          setPersistenceState("error");
          setPersistenceMessage("Some pending edits conflict with newer room changes. They remain saved in this tab.");
        } else if (pendingOpsRef.current.size || result.persisted === false) {
          setPersistenceState("saving");
          setPersistenceMessage("");
        } else {
          setPersistenceState("saved");
          setPersistenceMessage("");
        }
        sendPendingRef.current();
        if (outboxStorageFailedRef.current) {
          setPersistenceState("error");
          setPersistenceMessage("Pending edits could not be stored in this tab. Keep it open until MongoDB confirms them.");
        }
      });
    });

    socket.on("disconnect", () => {
      joinedRoomRef.current = false;
      inFlightOpsRef.current.clear();
      setConnectionState(socket.active ? "reconnecting" : "offline");
    });
    socket.io.on("reconnect_attempt", () => setConnectionState("reconnecting"));
    socket.io.on("reconnect_failed", () => setConnectionState("offline"));
    socket.on("connect_error", error => {
      const authFailure = /authentication required|invalid or expired token|account no longer exists/i.test(error.message);
      setConnectionState(authFailure ? "offline" : "reconnecting");
      if (authFailure) {
        setPersistenceState("error");
        setPersistenceMessage("Your sign-in expired. Return to the dashboard and sign in again; pending edits remain in this tab.");
        socket.disconnect();
      }
    });
    socket.on("canvas:upsert", element => {
      if (element.version <= (versionsRef.current.get(element.id) ?? 0)) return;
      versionsRef.current.set(element.id, element.version);
      const pending = pendingOpsRef.current.get(element.id);
      if (pending && pending.kind === "upsert" && pending.payload.version < element.version) {
        pending.blocked = true;
        persistPendingRef.current();
        setPersistenceState("error");
        setPersistenceMessage("A newer collaborator edit conflicts with a pending local edit. The local edit is retained.");
      }
      setElements(current => [...current.filter(item => item.id !== element.id), element]);
      setPersistenceState(current => current === "error" ? current : "saving");
    });
    socket.on("canvas:delete", ({ id, version }) => {
      if (version <= (versionsRef.current.get(id) ?? 0)) return;
      versionsRef.current.set(id, version);
      const pending = pendingOpsRef.current.get(id);
      if (pending && pending.version < version) {
        pending.blocked = true;
        persistPendingRef.current();
        setPersistenceState("error");
        setPersistenceMessage("A collaborator removed an element with a pending local edit. The local edit is retained.");
      }
      setElements(current => current.filter(item => item.id !== id));
      setPersistenceState(current => current === "error" ? current : "saving");
    });
    socket.on("canvas:clear", ({ userId: clearingUserId } = {}) => {
      setElements([]);
      setUndoStack([]);
      setRedoStack([]);
      setPersistenceState(current => current === "error" ? current : "saving");
      if (clearingUserId === user.id) {
        for (const key of [...pendingOpsRef.current.keys()]) if (key !== "clear") pendingOpsRef.current.delete(key);
        inFlightOpsRef.current.clear();
        persistPendingRef.current();
      } else {
        for (const operation of pendingOpsRef.current.values()) operation.blocked = true;
        persistPendingRef.current();
        if (pendingOpsRef.current.size) {
          setPersistenceState("error");
          setPersistenceMessage("A collaborator cleared the canvas while local edits were pending. Those edits remain stored in this tab.");
        }
      }
    });
    socket.on("presence:update", setParticipants);
    socket.on("canvas:persisted", () => {
      if (pendingOpsRef.current.size === 0) {
        setPersistenceState("saved");
        setPersistenceMessage("");
      }
    });

    return () => {
      disposed = true;
      joinedRoomRef.current = false;
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
      if (joinRetryTimerRef.current) clearTimeout(joinRetryTimerRef.current);
      socket.disconnect();
      socketRef.current = null;
    };
  }, [room.id, token, user.id]);

  function pointer() {
    return stageRef.current?.getPointerPosition();
  }
  function startDraw() {
    if (tool === "text") {
      const pos = pointer();
      const text = window.prompt("Type your note");
      if (text?.trim() && pos)
        commit({
          id: makeId(),
          type: "text",
          data: {
            x: pos.x,
            y: pos.y,
            text: text.trim(),
            fill: color,
            fontSize: 22,
          },
          userId: user.id,
          version: 1,
        });
      return;
    }
    const pos = pointer();
    if (!pos) return;
    drawing.current = true;
    const data =
      tool === "pen"
        ? {
            points: [pos.x, pos.y],
            stroke: color,
            strokeWidth: 3,
            lineCap: "round",
            lineJoin: "round",
          }
        : {
            x: pos.x,
            y: pos.y,
            width: 0,
            height: 0,
            stroke: color,
            strokeWidth: 2,
            fill: `${color}18`,
          };
    setDraft({
      id: makeId(),
      type: tool === "pen" ? "line" : tool,
      data,
      userId: user.id,
      version: 1,
    });
  }

  function moveDraw() {
    if (!drawing.current || !draft) return;
    const pos = pointer();
    if (!pos) return;
    setDraft((current) =>
      current.type === "line"
        ? {
            ...current,
            data: {
              ...current.data,
              points: [...current.data.points, pos.x, pos.y],
            },
          }
        : {
            ...current,
            data: {
              ...current.data,
              x: Math.min(current.data.x, pos.x),
              y: Math.min(current.data.y, pos.y),
              width: Math.abs(pos.x - current.data.x),
              height: Math.abs(pos.y - current.data.y),
            },
          },
    );
  }

  function endDraw() {
    if (!drawing.current || !draft) return;
    drawing.current = false;
    commit(draft);
    setDraft(null);
  }

  function commit(element) {
    setUndoStack((stack) => [...stack, elements]);
    setRedoStack([]);
    const version =
      Math.max(versionsRef.current.get(element.id) ?? 0, element.version ?? 0) +
      1;
    versionsRef.current.set(element.id, version);
    const next = { ...element, version };
    setElements((current) => [
      ...current.filter((item) => item.id !== next.id),
      next,
    ]);
    queuePendingOperation({ key: next.id, kind: "upsert", payload: next, version: next.version });
  }

  function restoreOwnElements(snapshot) {
    const currentOwn = elements.filter((element) => element.userId === user.id);
    const desiredOwn = snapshot
      .filter((element) => element.userId === user.id)
      .map((element) => {
        if (currentOwn.some((current) => current.id === element.id))
          return element;
        const version =
          (versionsRef.current.get(element.id) ?? element.version ?? 0) + 1;
        versionsRef.current.set(element.id, version);
        const restored = { ...element, version };
        queuePendingOperation({ key: restored.id, kind: "upsert", payload: restored, version: restored.version });
        return restored;
      });
    for (const element of currentOwn)
      if (!desiredOwn.some((item) => item.id === element.id)) {
        const version =
          (versionsRef.current.get(element.id) ?? element.version ?? 0) + 1;
        versionsRef.current.set(element.id, version);
        queuePendingOperation({ key: element.id, kind: "delete", payload: { id: element.id, version }, version });
      }
    setElements([
      ...elements.filter((element) => element.userId !== user.id),
      ...desiredOwn,
    ]);
  }

  function undo() {
    if (!undoStack.length) return;
    const previous = undoStack.at(-1);
    setRedoStack((stack) => [...stack, elements]);
    restoreOwnElements(previous);
    setUndoStack((stack) => stack.slice(0, -1));
  }

  function redo() {
    if (!redoStack.length) return;
    const next = redoStack.at(-1);
    setUndoStack((stack) => [...stack, elements]);
    restoreOwnElements(next);
    setRedoStack((stack) => stack.slice(0, -1));
  }

  function clearCanvas() {
    if (
      !elements.length ||
      !window.confirm("Clear the canvas for everyone in this room?")
    )
      return;
    setUndoStack((stack) => [...stack, elements]);
    setRedoStack([]);
    setElements([]);
    pendingOpsRef.current.clear();
    inFlightOpsRef.current.clear();
    persistPendingOperations();
    const operation = {
      key: "clear",
      kind: "clear",
      version: Date.now(),
      baseVersions: Object.fromEntries(versionsRef.current),
      baseElements: elements.map(({ id, version }) => ({ id, version: version ?? 1 })),
    };
    queuePendingOperation(operation);
  }

  function exportPng() {
    const uri = stageRef.current?.toDataURL({ pixelRatio: 2 });
    if (!uri) return;
    const link = document.createElement("a");
    link.download = `boardcollab-${room.id}.png`;
    link.href = uri;
    link.click();
  }

  async function copyInvite() {
    try {
      await navigator.clipboard.writeText(room.id);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* Clipboard access may be unavailable outside a secure browser context. */
    }
  }

  const activeElements = draft ? [...elements, draft] : elements;
  return (
    <section className="board-page">
      <header className="board-header">
        <button className="back-link" onClick={onBack}>
          ← Rooms
        </button>
        <div className="board-room-title">
          <strong>BoardCollab</strong>
          <span>/</span>
          <span>Room {room.id}</span>
        </div>
        <div className="board-presence">
          <i className={connectionState === "online" ? "" : "offline-dot"} />
          {connectionState === "online" ? "Online" : connectionState === "reconnecting" ? "Reconnecting" : connectionState === "connecting" ? "Connecting" : "Offline"}
          <button onClick={copyInvite}>
            {copied ? "Copied!" : "↗ Invite"}
          </button>
          <button onClick={exportPng}>↓ Export</button>
        </div>
      </header>
      <nav className="toolbar" aria-label="Whiteboard tools">
        <div className="tool-group">
          {[
            ["pen", "✎", "Pen"],
            ["rect", "□", "Rectangle"],
            ["circle", "◯", "Circle"],
            ["text", "T", "Text"],
          ].map(([id, icon, label]) => (
            <button
              key={id}
              title={label}
              aria-label={label}
              aria-pressed={tool === id}
              className={tool === id ? "active" : ""}
              onClick={() => setTool(id)}
            >
              {icon}
            </button>
          ))}
        </div>
        <span className="tool-separator" />
        <div className="color-group" aria-label="Drawing color">
          {initialColors.map((value) => (
            <button
              key={value}
              aria-label={`Color ${value}`}
              aria-pressed={color === value}
              className={color === value ? "color-selected" : ""}
              style={{ "--swatch": value }}
              onClick={() => {
                setColor(value);
                setCustomColor(value);
              }}
            />
          ))}
        </div>
        <label className="custom-color" title="Custom color">
          <input
            aria-label="Custom color"
            type="color"
            value={customColor}
            onChange={(event) => {
              setCustomColor(event.target.value);
              setColor(event.target.value);
            }}
          />
          <span>＋</span>
        </label>
        <span className="tool-separator" />
        <div className="tool-group history-tools">
          <button
            aria-label="Undo"
            title="Undo"
            disabled={!undoStack.length}
            onClick={undo}
          >
            ↶
          </button>
          <button
            aria-label="Redo"
            title="Redo"
            disabled={!redoStack.length}
            onClick={redo}
          >
            ↷
          </button>
          <button
            aria-label="Clear canvas"
            title="Clear canvas"
            className="clear-tool"
            disabled={!elements.length}
            onClick={clearCanvas}
          >
            ⌫
          </button>
        </div>
      </nav>
      <div className="board-canvas-wrap" ref={containerRef}>
        <Stage
          ref={stageRef}
          width={size.width}
          height={size.height}
          onMouseDown={startDraw}
          onMouseMove={moveDraw}
          onMouseUp={endDraw}
          onTouchStart={startDraw}
          onTouchMove={moveDraw}
          onTouchEnd={endDraw}
        >
          <Layer>
            {activeElements.map((element) => {
              const data = element.data ?? {};
              if (element.type === "line")
                return <Line key={element.id} {...data} listening={false} />;
              if (element.type === "rect")
                return <Rect key={element.id} {...data} listening={false} />;
              if (element.type === "circle")
                return (
                  <Circle
                    key={element.id}
                    x={data.x + data.width / 2}
                    y={data.y + data.height / 2}
                    radiusX={Math.abs(data.width / 2)}
                    radiusY={Math.abs(data.height / 2)}
                    stroke={data.stroke}
                    strokeWidth={data.strokeWidth}
                    fill={data.fill}
                    listening={false}
                  />
                );
              if (element.type === "text")
                return <Text key={element.id} {...data} listening={false} />;
              return null;
            })}
          </Layer>
        </Stage>
        {elements.length === 0 && !draft && (
          <div className="canvas-hint">Pick a tool and start sketching</div>
        )}
      </div>
      <div className="board-bottom">
        <span>
          <i /> {participants.length} online
          {participants.length
            ? ` · ${participants.map((person) => person.name).join(", ")}`
            : ""}
        </span>
        <span>
          {persistenceMessage || (persistenceState === "saved" ? "Saved to MongoDB" : persistenceState === "saving" ? connectionState === "online" ? "Saving changes…" : "Pending edits retained; reconnecting…" : "Save needs attention; pending edits are retained")}
        </span>
      </div>
    </section>
  );
}

export default Board;

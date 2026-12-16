
# BoardCollab

Real-time collaborative whiteboard built with React, Vite, React Konva, Express, MongoDB, Mongoose and Socket.IO.

## Run locally

1. Set `MONGO_URI`, `JWT_SECRET`, `PORT` and `CLIENT_URL` in `backend/.env`.
2. Start the backend with `cd backend && npm install && npm run dev`.
3. Start the frontend with `cd frontend && npm install && npm run dev`.
4. Open the Vite URL, register an account, then create a room or join with its room ID.

The frontend uses `VITE_API_URL` when set and otherwise connects to `http://localhost:5001`.

Run the backend integration suite with `cd backend && npm test`. It requires a reachable `MONGO_URI` and `JWT_SECRET` in `backend/.env`; its uniquely named test users and room are removed at the end.

## Canvas conflict handling

Every canvas element has a UUID and an integer version. The server accepts an upsert or delete only when its version is greater than the latest version it has observed for that element. Equal or older updates are ignored, so retries and stale edits do not overwrite newer element state. Accepted changes are broadcast to room members immediately and grouped into MongoDB writes with a 300 ms debounce. Version records are retained for deleted elements, so a reconnecting client cannot revive a previously deleted element with an older version. Clearing a room removes its current elements and records higher deletion versions for them.

This is per-element last-write-wins version checking; it does not merge concurrent edits to the same element and is not an OT or CRDT implementation. Socket.IO room state and presence are held in process memory. The implementation has no Redis adapter or multi-process coordination, and no high-concurrency claim has been tested.

Canvas socket acknowledgements are sent only after `room.save()` succeeds. Failed batches stay queued and retry with backoff. The browser retains unacknowledged upserts, deletes, and clears in tab-scoped session storage; after reconnect it authenticates again, rejoins the authorized room, reconciles by element ID/version, then replays eligible pending operations. A same-element version conflict remains pending and is surfaced in the canvas status. This client outbox survives refreshes in the same tab, but not closing that tab or clearing its session storage.

# BoardCollab-JayeshSarode-
 09185577ebcc947122e42ea6d486357b0b3776b4

# BoardCollab

A real-time collaborative whiteboard built with React, Express, Socket.IO, and
MongoDB. People in the same room can draw together, choose ink colors and
brush sizes, erase marks, and clear the board. Completed strokes are saved to
MongoDB when it is configured.

## Requirements

- Node.js 20.19 or newer
- npm
- MongoDB (optional; without it, live collaboration works but boards are not
  saved between sessions)

## Setup

```sh
npm install
npm install --prefix client
cp .env.example .env
```

Set `MONGODB_URI` in `.env` to your MongoDB connection string to enable board
persistence. The defaults use `mongodb://127.0.0.1:27017/boardcollab`.

Run the API/socket server and the React development server in separate
terminals:

```sh
npm run dev
npm run dev --prefix client
```

Open `http://localhost:5173`, enter a display name and room name, and share the
room invite link with collaborators.

For production, build the client and start the server; the server serves the
generated client from `client/dist`:

```sh
npm run build
npm start
```

The health endpoint is available at `http://localhost:5000/api/health`.

## Validation

```sh
npm test
npm run lint --prefix client
npm run build
```
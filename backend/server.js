
import express from "express";
import dotenv from "dotenv";
import cors from "cors";
import { createServer } from "node:http";
import connectDB from "./src/config/db.js";
import roomRoutes from "./src/routes/roomRoutes.js";
import authRoutes from "./src/routes/authRoutes.js";
import { attachSocketServer } from "./src/socket.js";

dotenv.config();

const app = express();
const httpServer = createServer(app);

// Middleware
app.use(cors({
  origin: process.env.CLIENT_URL
}));

app.use(express.json());

// Database connection
await connectDB();

// Health check API
app.get("/", (req, res) => {
  res.json({
    message: "BoardCollab API is running"
  });
});

// Room routes
app.use("/api/rooms", roomRoutes);
app.use("/api/auth", authRoutes);

const PORT = process.env.PORT || 5000;

attachSocketServer(httpServer, process.env.CLIENT_URL);
httpServer.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

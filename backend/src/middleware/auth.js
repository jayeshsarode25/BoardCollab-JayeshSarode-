import jwt from "jsonwebtoken";
import User from "../models/User.js";

export default async function requireAuth(req, res, next) {
  const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ message: "Authentication required" });
  if (!process.env.JWT_SECRET) return res.status(500).json({ message: "Authentication is not configured" });

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(payload.userId).select("name email");
    if (!user) return res.status(401).json({ message: "Account no longer exists" });
    req.user = { id: user._id.toString(), name: user.name, email: user.email };
    next();
  } catch {
    return res.status(401).json({ message: "Invalid or expired token" });
  }
}


import mongoose from "mongoose";

const elementSchema = new mongoose.Schema({
  id: { type: String, required: true },
  type: { type: String, required: true },
  data: { type: mongoose.Schema.Types.Mixed, required: true },
  userId: String,
  version: { type: Number, default: 1 },
  timestamp: { type: Date, default: Date.now },
}, { _id: false });

const elementVersionSchema = new mongoose.Schema({
  id: { type: String, required: true },
  version: { type: Number, default: 1 },
  deleted: { type: Boolean, default: false },
}, { _id: false });

const participantSchema = new mongoose.Schema({
  userId: String,
  name: String,
  joinedAt: { type: Date, default: Date.now },
}, { _id: false });

const SessionSchema = new mongoose.Schema({
  roomId: {
    type: String,
    required: true,
    unique: true
  },

  owner: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "User"
  },

  elements: { type: [elementSchema], default: [] },

  elementVersions: { type: [elementVersionSchema], default: [] },

  users: { type: [participantSchema], default: [] },

  lastUpdated: {
    type: Date,
    default: Date.now
  }
});

const Session = mongoose.model("Session", SessionSchema);

export default Session;

import mongoose from "mongoose";

const boardSchema = new mongoose.Schema(
  {
    roomId: { type: String, required: true, unique: true, index: true },
    strokes: {
      type: [
        {
          id: String,
          color: String,
          width: Number,
          points: [{ x: Number, y: Number }],
        },
      ],
      default: [],
    },
  },
  { timestamps: true },
);

export default mongoose.model("Board", boardSchema);

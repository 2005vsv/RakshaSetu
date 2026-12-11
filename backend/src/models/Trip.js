const mongoose = require("mongoose");

const TripSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  startPoint: { type: String, default: "", trim: true },
  destination: { type: String, required: true, trim: true },
  startDate: { type: Date, default: Date.now },
  endDate: { type: Date, default: null },
  modeOfTravel: { type: String, default: "other" },
  description: { type: String, default: "" },
  additionalDestinations: [{ type: String, trim: true }],
  status: { type: String, enum: ["planned", "active", "completed"], default: "active" },
  startCoords: {
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null }
  },
  destCoords: {
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null }
  },
  shadowToken: { type: String, index: true, sparse: true, default: null },
  shadowEncryptedPayload: { type: String, default: "" },
  shadowActive: { type: Boolean, default: false },
  shadowExpiresAt: { type: Date, default: null },
  shadowCreatedAt: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.model("Trip", TripSchema);

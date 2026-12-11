const mongoose = require("mongoose");

const RoadIncidentSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: ["accident", "traffic_jam", "waterlogging", "road_closed", "poor_lighting"],
    default: "traffic_jam",
    index: true,
  },
  severity: {
    type: String,
    enum: ["amber", "red"],
    default: "red",
  },
  title: { type: String, required: true, trim: true, maxlength: 140 },
  description: { type: String, default: "", maxlength: 500 },
  latitude: { type: Number, required: true, min: -90, max: 90 },
  longitude: { type: Number, required: true, min: -180, max: 180 },
  radiusMeters: { type: Number, default: 280 },
  source: {
    type: String,
    enum: ["tourist", "admin", "crowd_speed", "iot", "tomtom"],
    default: "tourist",
  },
  reportedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  reportedByName: { type: String, default: "" },
  active: { type: Boolean, default: true, index: true },
  expiresAt: {
    type: Date,
    default: () => new Date(Date.now() + 45 * 60 * 1000),
    index: true,
  },
  clearedAt: { type: Date, default: null },
  clearedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
}, { timestamps: true });

module.exports = mongoose.model("RoadIncident", RoadIncidentSchema);

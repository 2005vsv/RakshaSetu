const mongoose = require("mongoose");

const IotSensorSchema = new mongoose.Schema(
  {
    nodeId: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    sector: { type: String, default: "Tourist Route Corridor", trim: true },
    location: {
      latitude: { type: Number, required: true },
      longitude: { type: Number, required: true },
      address: { type: String, default: "" },
    },
    linkedTouristId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    linkedTouristName: { type: String, default: "" },
    readings: {
      temperatureC: { type: Number, default: 28 },
      smokePpm: { type: Number, default: 24 },
      waterLevelCm: { type: Number, default: 8 },
      seismicG: { type: Number, default: 0.2 },
    },
    thresholds: {
      temperatureC: { type: Number, default: 58 },
      smokePpm: { type: Number, default: 300 },
      waterLevelCm: { type: Number, default: 120 },
      seismicG: { type: Number, default: 4.5 },
    },
    status: {
      type: String,
      enum: ["normal", "warning", "critical"],
      default: "normal",
    },
    activeDisasterType: {
      type: String,
      enum: ["none", "fire", "flood", "seismic"],
      default: "none",
    },
    hazardRadiusMeters: { type: Number, default: 650 },
    activeZoneId: { type: mongoose.Schema.Types.ObjectId, ref: "Zone", default: null },
    activeAlertIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "Alert" }],
    lastTriggerReason: { type: String, default: "" },
    lastTriggeredAt: { type: Date, default: null },
    isSimulated: { type: Boolean, default: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model("IotSensor", IotSensorSchema);

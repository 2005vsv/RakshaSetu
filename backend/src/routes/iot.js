const express = require("express");
const router = express.Router();
const IotSensor = require("../models/IotSensor");
const User = require("../models/User");
const Trip = require("../models/Trip");
const Location = require("../models/Location");
const auth = require("../middleware/auth");
const iotService = require("../services/iotDisasterService");

/**
 * GET /iot/nodes
 * List all IoT sensors + active tourists (with live coordinates / trips) for live targeting
 */
router.get("/nodes", async (_req, res) => {
  try {
    await iotService.ensureDefaultSensors();
    const [sensors, tourists, activeTrips] = await Promise.all([
      IotSensor.find().sort({ createdAt: 1 }).populate("activeZoneId").lean(),
      User.find({ role: "user", accountStatus: "active" })
        .select("_id name digitalId email currentLocation")
        .sort({ updatedAt: -1 })
        .limit(50)
        .lean(),
      Trip.find({ status: "active" })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
    ]);

    const touristIds = tourists.map((u) => u._id);
    const latestLocations = touristIds.length
      ? await Location.aggregate([
          { $match: { user: { $in: touristIds } } },
          { $sort: { recordedAt: -1 } },
          { $group: { _id: "$user", point: { $first: "$$ROOT" } } },
        ])
      : [];

    const locationByUser = new Map(latestLocations.map((row) => [String(row._id), row.point]));

    const tripByUser = new Map();
    activeTrips.forEach((t) => {
      const uid = String(t.user);
      if (!tripByUser.has(uid)) tripByUser.set(uid, t);
    });

    const touristTargets = tourists.map((u) => {
      const latestPt = locationByUser.get(String(u._id));
      const fallbackLng = u?.currentLocation?.coordinates?.[0];
      const fallbackLat = u?.currentLocation?.coordinates?.[1];
      const lat = Number.isFinite(Number(latestPt?.latitude)) ? Number(latestPt.latitude) : fallbackLat;
      const lng = Number.isFinite(Number(latestPt?.longitude)) ? Number(latestPt.longitude) : fallbackLng;
      const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);
      const trip = tripByUser.get(String(u._id)) || null;
      return {
        _id: u._id,
        name: u.name,
        digitalId: u.digitalId,
        email: u.email,
        latitude: hasCoords ? lat : null,
        longitude: hasCoords ? lng : null,
        address: u?.currentLocation?.address || (trip ? `En route to ${trip.destination}` : ""),
        timestamp: latestPt?.recordedAt || u?.currentLocation?.timestamp || null,
        activeTrip: trip
          ? {
              _id: trip._id,
              startPoint: trip.startPoint,
              destination: trip.destination,
              modeOfTravel: trip.modeOfTravel,
            }
          : null,
      };
    });

    res.json({
      success: true,
      sensors,
      tourists: touristTargets,
    });
  } catch (err) {
    console.error("Error listing IoT nodes:", err);
    res.status(500).json({ success: false, error: "Could not load IoT sensors" });
  }
});

/**
 * POST /iot/telemetry
 * Ingest sensor stream (from virtual IoT dashboard OR physical ESP32/Arduino hardware)
 * Automatically spawns hazard risk zones & pushes phone alerts when danger thresholds break.
 */
router.post("/telemetry", async (req, res) => {
  try {
    const io = req.app.get("io");
    const result = await iotService.processTelemetry({
      nodeId: req.body.nodeId || "IOT-ROUTE-01",
      name: req.body.name,
      sector: req.body.sector,
      latitude: req.body.latitude,
      longitude: req.body.longitude,
      address: req.body.address,
      readings: req.body.readings || req.body,
      hazardRadiusMeters: req.body.hazardRadiusMeters,
      linkedTouristId: req.body.linkedTouristId,
      linkedTouristName: req.body.linkedTouristName,
      targetTouristId: req.body.targetTouristId || null,
      io,
      actorUserId: req.user?.id || null,
    });

    res.json({
      success: true,
      ...result,
    });
  } catch (err) {
    console.error("IoT telemetry processing error:", err);
    res.status(400).json({ success: false, error: err.message || "Telemetry rejected" });
  }
});

/**
 * POST /iot/nodes/:nodeId/simulate
 * 1-click disaster presets: 'fire' | 'flood' | 'seismic' | 'normal'
 */
router.post("/nodes/:nodeId/simulate", auth, async (req, res) => {
  try {
    const {
      scenario = "fire",
      latitude,
      longitude,
      address,
      hazardRadiusMeters,
      targetTouristId = null,
    } = req.body;
    const nodeId = decodeURIComponent(req.params.nodeId);

    const presets = {
      fire: { temperatureC: 76.5, smokePpm: 540, waterLevelCm: 8, seismicG: 0.3 },
      flood: { temperatureC: 24.0, smokePpm: 15, waterLevelCm: 185, seismicG: 0.4 },
      seismic: { temperatureC: 28.0, smokePpm: 25, waterLevelCm: 10, seismicG: 6.2 },
      normal: { temperatureC: 28.5, smokePpm: 22, waterLevelCm: 8, seismicG: 0.2 },
    };

    const readings = presets[String(scenario).toLowerCase()] || presets.fire;
    const io = req.app.get("io");
    console.log(
      `[IoT Simulate] node=${nodeId} scenario=${scenario} targetTouristId=${targetTouristId || "none"}`
    );

    const result = await iotService.processTelemetry({
      nodeId,
      latitude,
      longitude,
      address,
      readings,
      hazardRadiusMeters,
      targetTouristId,
      io,
      actorUserId: req.user?.id || null,
    });

    res.json({
      success: true,
      scenario,
      ...result,
    });
  } catch (err) {
    console.error("IoT simulate error:", err);
    res.status(400).json({ success: false, error: err.message || "Simulation failed" });
  }
});

/**
 * POST /iot/nodes/:nodeId/sync-tourist
 * Move a sensor node directly onto a tourist's live GPS coordinate (or custom coordinate on their route)
 */
router.post("/nodes/:nodeId/sync-tourist", auth, async (req, res) => {
  try {
    const nodeId = decodeURIComponent(req.params.nodeId);
    const { touristId, latitude, longitude, address } = req.body;

    let targetLat = Number(latitude);
    let targetLng = Number(longitude);
    let targetAddress = address || "";
    let touristName = "";
    let linkedId = touristId || null;

    if (touristId) {
      const [tourist, latestLoc] = await Promise.all([
        User.findById(touristId).select("_id name currentLocation").lean(),
        Location.findOne({ user: touristId }).sort({ recordedAt: -1 }).lean(),
      ]);
      if (!tourist) {
        return res.status(404).json({ success: false, error: "Tourist not found" });
      }
      touristName = tourist.name;
      const uLng = Number.isFinite(Number(latestLoc?.longitude))
        ? Number(latestLoc.longitude)
        : tourist?.currentLocation?.coordinates?.[0];
      const uLat = Number.isFinite(Number(latestLoc?.latitude))
        ? Number(latestLoc.latitude)
        : tourist?.currentLocation?.coordinates?.[1];
      if (!Number.isFinite(targetLat) || !Number.isFinite(targetLng)) {
        if (!Number.isFinite(uLat) || !Number.isFinite(uLng)) {
          return res.status(400).json({
            success: false,
            error: `${tourist.name} has not shared a live GPS fix yet. Open Safety Map on their phone or tap Sync GPS once.`,
          });
        }
        targetLat = uLat;
        targetLng = uLng;
        targetAddress = tourist?.currentLocation?.address || `${tourist.name}'s Live Route`;
      }
    }

    if (!Number.isFinite(targetLat) || !Number.isFinite(targetLng)) {
      return res.status(400).json({ success: false, error: "Valid latitude and longitude required" });
    }

    const sensor = await IotSensor.findOneAndUpdate(
      { nodeId },
      {
        $set: {
          location: {
            latitude: targetLat,
            longitude: targetLng,
            address: targetAddress || `GPS (${targetLat.toFixed(4)}, ${targetLng.toFixed(4)})`,
          },
          linkedTouristId: linkedId,
          linkedTouristName: touristName,
        },
      },
      { new: true }
    ).populate("activeZoneId");

    if (!sensor) {
      return res.status(404).json({ success: false, error: "Sensor node not found" });
    }

    req.app.get("io")?.emit("iot:telemetry", { sensor: sensor.toObject() });
    res.json({ success: true, sensor });
  } catch (err) {
    console.error("IoT sync-tourist error:", err);
    res.status(500).json({ success: false, error: "Failed to position IoT sensor" });
  }
});

/**
 * POST /iot/nodes/:nodeId/reset
 * Return sensor readings to ambient baseline & automatically clear associated Risk Zone
 */
router.post("/nodes/:nodeId/reset", auth, async (req, res) => {
  try {
    const nodeId = decodeURIComponent(req.params.nodeId);
    const sensor = await IotSensor.findOne({ nodeId });
    if (!sensor) {
      return res.status(404).json({ success: false, error: "Sensor node not found" });
    }

    sensor.readings = { temperatureC: 28.5, smokePpm: 22, waterLevelCm: 8, seismicG: 0.2 };
    sensor.status = "normal";
    const clearedZone = await iotService.clearSensorHazard(
      sensor,
      req.app.get("io"),
      req.user?.id || null
    );

    res.json({
      success: true,
      sensor,
      clearedZone,
    });
  } catch (err) {
    console.error("IoT reset error:", err);
    res.status(500).json({ success: false, error: "Failed to reset sensor node" });
  }
});

/**
 * POST /iot/reset-all
 * Reset all sensor nodes to safe ambient baselines and deactivate all auto-generated hazard zones
 */
router.post("/reset-all", auth, async (req, res) => {
  try {
    const sensors = await IotSensor.find();
    const io = req.app.get("io");
    for (const sensor of sensors) {
      sensor.readings = { temperatureC: 28.5, smokePpm: 22, waterLevelCm: 8, seismicG: 0.2 };
      sensor.status = "normal";
      await iotService.clearSensorHazard(sensor, io, req.user?.id || null);
    }
    res.json({ success: true, resetCount: sensors.length });
  } catch (err) {
    res.status(500).json({ success: false, error: "Could not reset all sensors" });
  }
});

module.exports = router;

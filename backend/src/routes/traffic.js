const router = require("express").Router();
const auth = require("../middleware/auth");
const RoadIncident = require("../models/RoadIncident");
const Trip = require("../models/Trip");
const { getActiveRoadIncidents } = require("../services/trafficService");

const TYPE_META = {
  accident: { title: "Road Accident Reported", defaultSeverity: "red" },
  traffic_jam: { title: "Heavy Traffic Jam", defaultSeverity: "red" },
  waterlogging: { title: "Road Waterlogging / Flash Flood", defaultSeverity: "red" },
  road_closed: { title: "Road Blocked / Closure", defaultSeverity: "red" },
  poor_lighting: { title: "Poor Street Lighting Caution", defaultSeverity: "amber" },
};

async function notifyShadowTrips(io) {
  if (!io) return;
  try {
    const activeShadows = await Trip.find({
      shadowActive: true,
      status: { $ne: "completed" },
    })
      .select("shadowToken")
      .lean();
    for (const t of activeShadows) {
      if (t.shadowToken) {
        io.to(`shadow:${t.shadowToken}`).emit("shadow:update", { reason: "traffic_change" });
      }
    }
  } catch (_) {}
}

// GET /traffic/incidents — active road incidents + optional TomTom flow tiles URL
router.get("/incidents", async (_req, res) => {
  try {
    const incidents = await getActiveRoadIncidents();
    const tomtomKey = String(process.env.TOMTOM_API_KEY || "").trim();
    const tomtomFlowTileUrl = tomtomKey
      ? `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=${encodeURIComponent(tomtomKey)}`
      : null;

    return res.json({
      success: true,
      incidents,
      tomtomFlowTileUrl,
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: "Could not load live road incidents" });
  }
});

// POST /traffic/incidents — Tourist or Admin reports Waze-style live road incident
router.post("/incidents", auth, async (req, res) => {
  try {
    const type = String(req.body?.type || "traffic_jam").toLowerCase();
    const meta = TYPE_META[type] || TYPE_META.traffic_jam;
    const lat = Number(req.body?.latitude);
    const lng = Number(req.body?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ success: false, error: "Valid latitude and longitude are required." });
    }

    const severity = ["amber", "red"].includes(String(req.body?.severity || "").toLowerCase())
      ? String(req.body.severity).toLowerCase()
      : meta.defaultSeverity;

    const ttlMinutes = Math.min(180, Math.max(5, Number(req.body?.ttlMinutes) || 45));
    const inc = await RoadIncident.create({
      type: TYPE_META[type] ? type : "traffic_jam",
      severity,
      title: String(req.body?.title || meta.title).trim().slice(0, 140),
      description: String(req.body?.description || "").trim().slice(0, 500),
      latitude: lat,
      longitude: lng,
      radiusMeters: Math.min(1200, Math.max(150, Number(req.body?.radiusMeters) || 280)),
      source: req.user?.role === "admin" ? "admin" : "tourist",
      reportedBy: req.user?.id || null,
      reportedByName: req.user?.name || "Traveler",
      active: true,
      expiresAt: new Date(Date.now() + ttlMinutes * 60 * 1000),
    });

    const io = req.app.get("io");
    io?.emit("traffic:update", { incident: inc.toObject() });
    await notifyShadowTrips(io);

    return res.status(201).json({ success: true, incident: inc });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// PATCH /traffic/incidents/:id/clear — Mark road incident cleared (immediately removes red segment)
router.patch("/incidents/:id/clear", auth, async (req, res) => {
  try {
    const inc = await RoadIncident.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          active: false,
          clearedAt: new Date(),
          clearedBy: req.user?.id || null,
        },
      },
      { new: true }
    );
    if (!inc) return res.status(404).json({ success: false, error: "Road incident not found" });

    const io = req.app.get("io");
    io?.emit("hazard:cleared", { id: String(inc._id), type: inc.type, reason: "manual_clear" });
    await notifyShadowTrips(io);

    return res.json({ success: true, incident: inc });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;

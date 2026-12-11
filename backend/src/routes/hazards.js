const router = require("express").Router();
const auth = require("../middleware/auth");
const Alert = require("../models/Alert");
const { scanLiveEnvironmentalHazards } = require("../services/envHazardService");

// GET /hazards/live?lat=...&lng=...&destLat=...&destLng=...&scenario=...
router.get("/live", auth, async (req, res) => {
  try {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return res.status(400).json({ success: false, error: "Valid lat and lng query parameters are required." });
    }

    const destLat = req.query.destLat != null ? Number(req.query.destLat) : null;
    const destLng = req.query.destLng != null ? Number(req.query.destLng) : null;
    const scenario = String(req.query.scenario || "").trim();

    const scan = await scanLiveEnvironmentalHazards({
      lat,
      lng,
      destLat: Number.isFinite(destLat) ? destLat : null,
      destLng: Number.isFinite(destLng) ? destLng : null,
      scenario,
    });

    // Deduplicated alert persistence ONLY for real (non-simulated) high/critical environmental hazards
    if (!scenario && Array.isArray(scan.hazards) && scan.hazards.length > 0) {
      const severe = scan.hazards.find((h) => h.severity === "critical" || h.severity === "high");
      if (severe) {
        const recentCutoff = new Date(Date.now() - 30 * 60 * 1000);
        const existing = await Alert.findOne({
          user: req.user.id,
          type: "env_hazard",
          createdAt: { $gte: recentCutoff },
          message: { $regex: severe.title.slice(0, 24).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" },
        }).lean();

        if (!existing) {
          const alertDoc = await Alert.create({
            user: req.user.id,
            type: "env_hazard",
            severity: severe.severity === "critical" ? "high" : "medium",
            message: `${severe.emoji} ${severe.title}: ${severe.message}`,
            geoLocation: {
              type: "Point",
              coordinates: [Number(severe.longitude || lng), Number(severe.latitude || lat)],
            },
            is_resolved: false,
          });
          const io = req.app.get("io");
          const payload = {
            alert: {
              ...alertDoc.toObject(),
              latitude: Number(severe.latitude || lat),
              longitude: Number(severe.longitude || lng),
            },
          };
          io?.to(`user:${req.user.id}`).emit("alert:new", payload);
          io?.to("admins").emit("alert:new", payload);
          const { sendPushToUsers } = require("../services/pushService");
          sendPushToUsers([req.user.id], {
            title: `${severe.emoji || "⚠️"} ${severe.title}`,
            body: severe.message,
            data: { screen: "Alerts" },
            isEmergency: severe.severity === "critical",
          }).catch(() => {});
        }
      }
    }

    return res.json({ success: true, ...scan });
  } catch (err) {
    console.warn("Environmental hazard scan note:", err.message);
    return res.status(500).json({ success: false, error: "Could not scan live environmental hazards." });
  }
});

module.exports = router;

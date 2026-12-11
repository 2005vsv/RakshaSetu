const crypto = require("crypto");
const router = require("express").Router();
const Trip = require("../models/Trip");
const auth = require("../middleware/auth");
const { encryptShadowPayload, getShadowState, resolvePlaceCoords } = require("../services/tripShadowService");

router.get("/", auth, async (req, res) => res.json(await Trip.find({ user: req.user.id }).sort({ createdAt: -1 })));
router.post("/", auth, async (req, res) => {
  if (!req.body.destination?.trim() || !req.body.startPoint?.trim()) return res.status(400).json({ error: "startPoint and destination are required" });
  if (req.body.endDate && req.body.startDate && new Date(req.body.endDate) < new Date(req.body.startDate)) return res.status(400).json({ error: "endDate must be on or after startDate" });
  const trip = await Trip.create({
    user: req.user.id,
    startPoint: req.body.startPoint || "",
    destination: req.body.destination,
    startDate: req.body.startDate,
    endDate: req.body.endDate,
    modeOfTravel: req.body.modeOfTravel || "other",
    description: req.body.description || "",
    additionalDestinations: Array.isArray(req.body.additionalDestinations) ? req.body.additionalDestinations : [],
    status: req.body.status || "active"
  });
  req.app.get("io")?.to("admins").emit("trip:updated", { userId: req.user.id, status: trip.status });
  res.status(201).json(trip);
});
router.patch("/:id", auth, async (req, res) => {
  const allowed = {};
  for (const key of ["startPoint", "destination", "startDate", "endDate", "modeOfTravel", "description", "additionalDestinations", "status"]) {
    if (req.body[key] !== undefined) allowed[key] = req.body[key];
  }
  if (allowed.status && !["planned", "active", "completed"].includes(allowed.status)) return res.status(400).json({ error: "Invalid trip status" });
  if (allowed.endDate && allowed.startDate && new Date(allowed.endDate) < new Date(allowed.startDate)) return res.status(400).json({ error: "endDate must be on or after startDate" });
  if (allowed.status === "completed") {
    allowed.shadowActive = false;
  }
  const trip = await Trip.findOneAndUpdate({ _id: req.params.id, user: req.user.id }, { $set: allowed }, { new: true, runValidators: true });
  if (!trip) return res.status(404).json({ error: "Trip not found" });
  req.app.get("io")?.to("admins").emit("trip:updated", { userId: req.user.id, status: trip.status });
  res.json(trip);
});
router.delete("/:id", auth, async (req, res) => {
  const trip = await Trip.findOneAndDelete({ _id: req.params.id, user: req.user.id });
  if (!trip) return res.status(404).json({ error: "Trip not found" });
  req.app.get("io")?.to("admins").emit("trip:updated", { userId: req.user.id, deleted: true });
  res.json({ success: true });
});

// --- "Guardian Angel" No-App Family Live Shadow Link ---
router.post("/:id/shadow-link", auth, async (req, res) => {
  try {
    const trip = await Trip.findOne({ _id: req.params.id, user: req.user.id });
    if (!trip) return res.status(404).json({ error: "Trip not found" });
    if (trip.status === "completed") {
      return res.status(400).json({ error: "Cannot share a live link for a completed trip." });
    }

    const token =
      trip.shadowActive && trip.shadowToken && trip.shadowExpiresAt && new Date(trip.shadowExpiresAt) > new Date()
        ? trip.shadowToken
        : `t-${crypto.randomBytes(3).toString("hex")}`;

    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const encryptedPayload = encryptShadowPayload({
      tripId: String(trip._id),
      userId: String(req.user.id),
      expiresAt: expiresAt.toISOString(),
    });

    trip.shadowToken = token;
    trip.shadowEncryptedPayload = encryptedPayload;
    trip.shadowActive = true;
    trip.shadowExpiresAt = expiresAt;
    trip.shadowCreatedAt = trip.shadowCreatedAt || new Date();
    if (trip.status === "planned") {
      trip.status = "active";
    }

    if (req.body?.destCoords?.latitude && req.body?.destCoords?.longitude) {
      trip.destCoords = {
        latitude: Number(req.body.destCoords.latitude),
        longitude: Number(req.body.destCoords.longitude),
      };
    } else if (!trip.destCoords?.latitude && trip.destination) {
      const resolvedDest = await resolvePlaceCoords(trip.destination).catch(() => null);
      if (resolvedDest) {
        trip.destCoords = { latitude: resolvedDest.latitude, longitude: resolvedDest.longitude };
      }
    }

    if (req.body?.startCoords?.latitude && req.body?.startCoords?.longitude) {
      trip.startCoords = {
        latitude: Number(req.body.startCoords.latitude),
        longitude: Number(req.body.startCoords.longitude),
      };
    }

    await trip.save();
    req.app.get("io")?.to("admins").emit("trip:updated", { userId: req.user.id, status: trip.status });

    const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
    const host = req.headers["x-forwarded-host"] || req.get("host");
    const publicBase = process.env.PUBLIC_WEB_URL
      ? String(process.env.PUBLIC_WEB_URL).replace(/\/+$/, "")
      : `${proto}://${host}`;
    const shareUrl = `${publicBase}/live/${token}`;

    return res.json({
      success: true,
      shadowToken: token,
      shareUrl,
      expiresAt,
      trip,
    });
  } catch (err) {
    console.error("Shadow link generation failed:", err.message);
    return res.status(500).json({ error: "Could not generate encrypted live link" });
  }
});

router.delete("/:id/shadow-link", auth, async (req, res) => {
  try {
    const trip = await Trip.findOneAndUpdate(
      { _id: req.params.id, user: req.user.id },
      { $set: { shadowActive: false } },
      { new: true }
    );
    if (!trip) return res.status(404).json({ error: "Trip not found" });
    if (trip.shadowToken) {
      req.app.get("io")?.to(`shadow:${trip.shadowToken}`).emit("shadow:update", { revoked: true });
    }
    return res.json({ success: true, trip });
  } catch (err) {
    return res.status(500).json({ error: "Could not revoke shadow link" });
  }
});

// Public endpoint (No login required) — secured by encrypted token & expiry
router.get("/shadow/:token", async (req, res) => {
  try {
    const state = await getShadowState(req.params.token);
    if (!state.valid) {
      return res.status(state.statusCode || 404).json(state);
    }
    return res.json(state);
  } catch (err) {
    console.error("Shadow dashboard fetch failed:", err.message);
    return res.status(500).json({ valid: false, error: "Could not load live journey data." });
  }
});

module.exports = router;

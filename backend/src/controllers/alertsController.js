const Alert = require("../models/Alert");
const AuditLog = require("../models/AuditLog");

exports.listAlerts = async (req, res) => {
  try {
    const isAdmin = req.user?.role === "admin" || req.headers["x-portal"] === "admin";
    const Zone = require("../models/Zone");
    const Incident = require("../models/Incident");
    const inactiveZones = await Zone.find({ is_active: false }).select("_id").lean();
    const inactiveZoneIds = inactiveZones.map((z) => z._id);

    const filter = isAdmin
      ? { geofenceZone: { $nin: inactiveZoneIds } }
      : { user: req.user?.id, geofenceZone: { $nin: inactiveZoneIds } };

    const [alerts, activeIncidents] = await Promise.all([
      Alert.find(filter).sort({ createdAt: -1 }).limit(150),
      Incident.find(
        isAdmin
          ? { status: { $in: ["new", "acknowledged", "assigned", "responding"] } }
          : { tourist: req.user?.id, status: { $in: ["new", "acknowledged", "assigned", "responding"] } }
      ).populate("tourist", "name digitalId phone emergencyContacts").lean(),
    ]);
    
    // Normalize coordinates so frontend has direct, reliable access
    const normalized = alerts.map((alert) => {
      const obj = alert.toObject();
      let loc = obj.location;
      if (!loc && obj.geoLocation?.coordinates && (obj.geoLocation.coordinates[0] !== 0 || obj.geoLocation.coordinates[1] !== 0)) {
        loc = {
          latitude: obj.geoLocation.coordinates[1],
          longitude: obj.geoLocation.coordinates[0]
        };
      }
      return {
        ...obj,
        location: loc || undefined,
        latitude: loc?.latitude ?? obj.latitude,
        longitude: loc?.longitude ?? obj.longitude,
        status: alert.is_resolved ? "resolved" : "active"
      };
    });

    // Merge in any active SOS / Offline Beacon incidents not already captured in Alert collection
    for (const inc of activeIncidents) {
      const alreadyIncluded = normalized.some((a) =>
        (String(a._id) === String(inc._id) || (String(a.user) === String(inc.tourist?._id) && ["sos", "offline"].includes(String(a.type || "").toLowerCase()))) &&
        a.status === "active"
      );
      if (!alreadyIncluded) {
        const isOffline = String(inc.message || "").includes("OFFLINE");
        const lat = inc.location?.latitude;
        const lng = inc.location?.longitude;
        const hasCoords = Number.isFinite(Number(lat)) && Number.isFinite(Number(lng));
        normalized.unshift({
          _id: inc._id,
          user: inc.tourist?._id,
          type: isOffline ? "offline" : "sos",
          severity: "high",
          message: isOffline
            ? `🚨 [📴 OFFLINE SMS BEACON] Tourist ${inc.tourist?.name || "Tourist"} (#${inc.tourist?.digitalId || "ID"}): ${inc.message}`
            : `🚨 Emergency SOS: ${inc.tourist?.name || "Tourist"} (#${inc.tourist?.digitalId || "ID"}) - ${inc.message}`,
          location: hasCoords ? { latitude: Number(lat), longitude: Number(lng), recordedAt: inc.createdAt } : undefined,
          latitude: hasCoords ? Number(lat) : undefined,
          longitude: hasCoords ? Number(lng) : undefined,
          geoLocation: hasCoords ? { type: "Point", coordinates: [Number(lng), Number(lat)] } : undefined,
          assigned_station_name: inc.assignedPolice?.[0]?.name ? `${inc.assignedPolice[0].name} (${inc.assignedPolice[0].station || 'Police'})` : (inc.assignedName || null),
          is_resolved: false,
          status: "active",
          createdAt: inc.createdAt,
          isIncidentSos: true,
        });
      }
    }

    // Ensure newest alerts & SOS events always appear first
    normalized.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

    res.json(normalized);
  } catch (err) {
    console.error("List alerts error:", err);
    res.status(500).json({ error: "DB error" });
  }
};

exports.createAlert = async (req, res) => {
  try {
    const { type, severity = "medium", message, geoLocation } = req.body;
    if (!type || !message) return res.status(400).json({ error: "type and message are required" });
    if (["sos", "panic"].includes(String(type).toLowerCase())) return res.status(409).json({ error: "Emergency alerts must use the incident workflow at POST /incidents/sos" });
    if (!/^[a-z][a-z0-9_-]{1,39}$/i.test(String(type)) || String(message).trim().length > 1000) return res.status(400).json({ error: "Alert type or message is invalid" });
    if (geoLocation?.coordinates && (!Array.isArray(geoLocation.coordinates) || geoLocation.coordinates.length !== 2 || !Number.isFinite(Number(geoLocation.coordinates[0])) || Math.abs(Number(geoLocation.coordinates[0])) > 180 || !Number.isFinite(Number(geoLocation.coordinates[1])) || Math.abs(Number(geoLocation.coordinates[1])) > 90)) return res.status(400).json({ error: "Alert coordinates are invalid" });
    const a = new Alert({ type, severity, message, geoLocation, user: req.user?.id });
    await a.save();
    if (req.user?.role === "admin") await AuditLog.create({ actor: req.user.id, action: "alert.created", targetType: "alert", targetId: a._id.toString(), details: { type: a.type, severity: a.severity } });
    req.app.get("io")?.to("admins").emit("alert:new", { alert: a.toObject() });
    res.status(201).json({ ...a.toObject(), status: "active" });
  } catch (err) {
    res.status(400).json({ error: "Invalid data" });
  }
};

exports.assignAlert = async (req, res) => {
  try {
    const { id } = req.params;
    const { station_id, station_name } = req.body;
    if (!station_id || !station_name) {
      return res.status(400).json({ error: "station_id and station_name are required" });
    }
    let updated = await Alert.findByIdAndUpdate(
      id,
      { $set: { assigned_station_id: station_id, assigned_station_name: station_name } },
      { new: true }
    );
    if (!updated) {
      const Incident = require("../models/Incident");
      const inc = await Incident.findByIdAndUpdate(
        id,
        { $set: { status: "assigned", assignedName: station_name, assignedTo: station_id } },
        { new: true }
      );
      if (inc) {
        req.app.get("io")?.to("admins").emit("incident:updated", { incident: inc.toObject() });
        req.app.get("io")?.to("admins").emit("alert:updated", {});
        req.app.get("io")?.emit("alert:updated", {});
        return res.json({ _id: inc._id, assigned_station_id: station_id, assigned_station_name: station_name, status: "active" });
      }
      return res.status(404).json({ error: "Alert not found" });
    }
    if (req.user?.id) await AuditLog.create({ actor: req.user.id, action: "alert.assigned", targetType: "alert", targetId: updated._id.toString(), details: { station_id, station_name } }).catch(() => {});
    req.app.get("io")?.to("admins").emit("alert:updated", { alert: updated.toObject() });
    req.app.get("io")?.emit("alert:updated", {});
    res.json({ ...updated.toObject(), status: updated.is_resolved ? "resolved" : "active" });
  } catch (err) {
    res.status(500).json({ error: "Failed to assign alert" });
  }
};

exports.resolveAlert = async (req, res) => {
  try {
    let updated = await Alert.findByIdAndUpdate(
      req.params.id,
      { $set: { is_resolved: true } },
      { new: true }
    );
    if (!updated) {
      const Incident = require("../models/Incident");
      const inc = await Incident.findByIdAndUpdate(
        req.params.id,
        { $set: { status: "resolved", dedupeKey: undefined, resolution: "Resolved via Alert Centre" } },
        { new: true }
      );
      if (inc) {
        req.app.get("io")?.to("admins").emit("incident:updated", { incident: inc.toObject() });
        req.app.get("io")?.to("admins").emit("alert:updated", {});
        req.app.get("io")?.emit("alert:updated", {});
        return res.json({ _id: inc._id, status: "resolved", is_resolved: true });
      }
      return res.status(404).json({ error: "Alert not found" });
    }
    if (req.user?.id) await AuditLog.create({ actor: req.user.id, action: "alert.resolved", targetType: "alert", targetId: updated._id.toString() }).catch(() => {});
    req.app.get("io")?.to("admins").emit("alert:updated", { alert: updated.toObject() });
    req.app.get("io")?.emit("alert:updated", {});
    res.json({ ...updated.toObject(), status: "resolved" });
  } catch (err) {
    res.status(500).json({ error: "Failed to resolve alert" });
  }
};

exports.getBackgroundFeed = async (req, res) => {
  try {
    const userId = req.user?.id;
    const rawSince = Number(req.query.since || 0);
    const lookbackMs = Number.isFinite(rawSince) && rawSince > 0
      ? Math.max(rawSince - 5000, Date.now() - 24 * 60 * 60 * 1000)
      : Date.now() - 5 * 60 * 1000;
    const sinceDate = new Date(lookbackMs);

    const Zone = require("../models/Zone");
    const Incident = require("../models/Incident");
    const Announcement = require("../models/Announcement");
    const SupportRequest = require("../models/SupportRequest");

    const [alerts, zones, incidents, announcements, supportReplies] = await Promise.all([
      Alert.find({
        $or: [{ user: userId }, { user: null }, { user: { $exists: false } }],
        is_resolved: false,
        createdAt: { $gte: sinceDate },
      })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean(),
      Zone.find({
        is_active: true,
        $or: [{ targetUser: null }, { targetUser: { $exists: false } }, { targetUser: userId }],
        createdAt: { $gte: sinceDate },
      })
        .sort({ createdAt: -1 })
        .limit(10)
        .lean(),
      Incident.find({
        tourist: userId,
        status: { $in: ["assigned", "responding", "resolved"] },
        updatedAt: { $gte: sinceDate },
      })
        .sort({ updatedAt: -1 })
        .limit(10)
        .lean(),
      Announcement.find({
        published: { $ne: false },
        createdAt: { $gte: sinceDate },
      })
        .sort({ createdAt: -1 })
        .limit(10)
        .lean(),
      SupportRequest.find({
        tourist: userId,
        response: { $exists: true, $ne: "" },
        updatedAt: { $gte: sinceDate },
      })
        .sort({ updatedAt: -1 })
        .limit(5)
        .lean(),
    ]);

    const events = [];

    for (const a of alerts) {
      const t = String(a.type || "").toLowerCase();
      const isEmergency = a.severity === "critical" || a.severity === "high" || t === "sos" || t === "iot_disaster" || t === "geofence";
      const title = t === "iot_disaster"
        ? "🚨 IoT Disaster Alert"
        : t === "env_hazard"
        ? "⚠️ Live Weather / Hazard Alert"
        : t === "geofence"
        ? "⚠️ Risk Zone Alert"
        : "🚨 Emergency Alert Active";
      events.push({
        id: `alert:${a._id}`,
        title,
        body: a.message || "Important safety alert in your area.",
        isEmergency,
        screen: t === "iot_disaster" || t === "geofence" ? "Map" : "Alerts",
        createdAt: new Date(a.createdAt || Date.now()).getTime(),
      });
    }

    for (const z of zones) {
      if (String(z.description || "").includes("[AUTO-IOT-SENSOR]")) continue;
      events.push({
        id: `zone:${z._id}`,
        title: "⚠️ New Risk Zone Created",
        body: `Admin created "${z.name || "High Risk Zone"}". Avoid entering this perimeter.`,
        isEmergency: z.zone_type === "restricted",
        screen: "Map",
        createdAt: new Date(z.createdAt || Date.now()).getTime(),
      });
    }

    for (const inc of incidents) {
      const st = String(inc.status || "").toLowerCase();
      const station = inc.assignedPolice?.[0]?.station || inc.assignedName || "Local Police Unit";
      events.push({
        id: `inc:${inc._id}:${st}`,
        title: st === "resolved" ? "✅ SOS Incident Resolved" : "🚓 Police Response Confirmed!",
        body: st === "resolved"
          ? "Authorities have marked your emergency case as safely resolved."
          : `Officer/Station [${station}] is assigned and responding to your location!`,
        isEmergency: st !== "resolved",
        screen: "Sos",
        createdAt: new Date(inc.updatedAt || inc.createdAt || Date.now()).getTime(),
      });
    }

    for (const ann of announcements) {
      events.push({
        id: `ann:${ann._id}`,
        title: `📢 ${ann.title || "Safety Announcement"}`,
        body: ann.body || ann.message || "New safety announcement published by administration.",
        isEmergency: ann.severity === "urgent",
        screen: "Alerts",
        createdAt: new Date(ann.createdAt || Date.now()).getTime(),
      });
    }

    for (const sup of supportReplies) {
      events.push({
        id: `sup:${sup._id}:${sup.status}`,
        title: "💬 Support Response Received",
        body: `Admin reply: ${sup.response}`,
        isEmergency: false,
        screen: "Support",
        createdAt: new Date(sup.updatedAt || sup.createdAt || Date.now()).getTime(),
      });
    }

    events.sort((a, b) => a.createdAt - b.createdAt);
    return res.json({ success: true, serverTime: Date.now(), events });
  } catch (err) {
    return res.status(500).json({ error: "Could not load background alert feed" });
  }
};

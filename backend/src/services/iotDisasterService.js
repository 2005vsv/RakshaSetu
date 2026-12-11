const IotSensor = require("../models/IotSensor");
const Zone = require("../models/Zone");
const Alert = require("../models/Alert");
const User = require("../models/User");
const Location = require("../models/Location");
const AuditLog = require("../models/AuditLog");
const { sendPushToUsers } = require("./pushService");

/**
 * Calculate Haversine distance in meters between two GPS coordinates
 */
function haversineMeters(lat1, lng1, lat2, lng2) {
  const nLat1 = Number(lat1);
  const nLng1 = Number(lng1);
  const nLat2 = Number(lat2);
  const nLng2 = Number(lng2);
  if (
    !Number.isFinite(nLat1) ||
    !Number.isFinite(nLng1) ||
    !Number.isFinite(nLat2) ||
    !Number.isFinite(nLng2)
  ) {
    return Infinity;
  }
  const R = 6371000;
  const dLat = ((nLat2 - nLat1) * Math.PI) / 180;
  const dLng = ((nLng2 - nLng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((nLat1 * Math.PI) / 180) *
      Math.cos((nLat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Generate a closed circular GeoJSON Polygon around a disaster epicenter
 * Compatible with Zone model validation (validateGeometry requires ring[0] === ring[last])
 */
function buildCircleGeoJsonPolygon(lat, lng, radiusMeters = 650, steps = 24) {
  const centerLat = Number(lat);
  const centerLng = Number(lng);
  const rad = Math.max(10, Number(radiusMeters) || 650);
  const latDegPerMeter = 1 / 111320;
  const lngDegPerMeter =
    1 / (111320 * Math.max(0.15, Math.cos((centerLat * Math.PI) / 180)));

  const ring = [];
  for (let i = 0; i < steps; i++) {
    const angle = (2 * Math.PI * i) / steps;
    const ptLng = Number((centerLng + Math.cos(angle) * rad * lngDegPerMeter).toFixed(6));
    const ptLat = Number((centerLat + Math.sin(angle) * rad * latDegPerMeter).toFixed(6));
    ring.push([ptLng, ptLat]);
  }
  // Ensure strict closure required by polygon.js validateGeometry
  ring.push([ring[0][0], ring[0][1]]);

  return {
    type: "Polygon",
    coordinates: [ring],
  };
}

/**
 * Evaluate raw sensor telemetry against hazard thresholds
 */
function evaluateTelemetry(readings = {}, thresholds = {}) {
  const temp = Number(readings.temperatureC ?? 28);
  const smoke = Number(readings.smokePpm ?? 24);
  const water = Number(readings.waterLevelCm ?? 8);
  const seismic = Number(readings.seismicG ?? 0.2);

  const maxTemp = Number(thresholds.temperatureC ?? 58);
  const maxSmoke = Number(thresholds.smokePpm ?? 300);
  const maxWater = Number(thresholds.waterLevelCm ?? 120);
  const maxSeismic = Number(thresholds.seismicG ?? 4.5);

  if (temp >= maxTemp || smoke >= maxSmoke) {
    const parts = [];
    if (temp >= maxTemp) parts.push(`Temperature ${temp.toFixed(1)}°C (Threshold ${maxTemp}°C)`);
    if (smoke >= maxSmoke) parts.push(`Smoke ${Math.round(smoke)} PPM (Threshold ${maxSmoke} PPM)`);
    return {
      status: "critical",
      disasterType: "fire",
      recommendedRadius: 650,
      title: "🔥 Wildfire / Fire Hazard Detected",
      reason: `Fire threshold breached: ${parts.join(" & ")}`,
    };
  }

  if (water >= maxWater) {
    return {
      status: "critical",
      disasterType: "flood",
      recommendedRadius: 950,
      title: "🌊 Flash Flood Hazard Detected",
      reason: `Water level reached ${Math.round(water)} cm (Threshold ${maxWater} cm)`,
    };
  }

  if (seismic >= maxSeismic) {
    return {
      status: "critical",
      disasterType: "seismic",
      recommendedRadius: 1100,
      title: "⛰️ Landslide / Seismic Hazard Detected",
      reason: `Seismic vibration reached ${seismic.toFixed(2)} g (Threshold ${maxSeismic} g)`,
    };
  }

  // Warning state at >= 75% of critical thresholds
  if (
    temp >= maxTemp * 0.75 ||
    smoke >= maxSmoke * 0.75 ||
    water >= maxWater * 0.75 ||
    seismic >= maxSeismic * 0.75
  ) {
    return {
      status: "warning",
      disasterType: "none",
      recommendedRadius: 500,
      title: "⚠️ Elevated Environmental Telemetry",
      reason: "Sensor reading approaching critical threshold.",
    };
  }

  return {
    status: "normal",
    disasterType: "none",
    recommendedRadius: 500,
    title: "Normal Ambient Telemetry",
    reason: "",
  };
}

/**
 * Resolve an actor User ObjectId for Zone.createdBy
 */
async function resolveSystemActorId(preferredId = null) {
  if (preferredId) return preferredId;
  const admin = await User.findOne({ role: "admin" }).select("_id").lean();
  if (admin?._id) return admin._id;
  const anyUser = await User.findOne().select("_id").lean();
  return anyUser?._id || null;
}

const CAMPUS_SENSOR_NODES = [
  {
    nodeId: "IOT-CAMPUS-MAIN",
    name: "Main Building",
    sector: "College Campus",
    location: { latitude: 15.814982, longitude: 74.487191, address: "College Main Building" },
    hazardRadiusMeters: 20,
  },
  {
    nodeId: "IOT-CAMPUS-PLAYGROUND",
    name: "Playground Area",
    sector: "College Campus",
    location: { latitude: 15.815186, longitude: 74.486553, address: "College Playground Area" },
    hazardRadiusMeters: 20,
  },
  {
    nodeId: "IOT-CAMPUS-TEMPLE",
    name: "Ganapathi Temple",
    sector: "College Campus",
    location: { latitude: 15.814604, longitude: 74.487192, address: "Ganapathi Temple, College Campus" },
    hazardRadiusMeters: 20,
  },
  {
    nodeId: "IOT-CAMPUS-FRONTGATE",
    name: "Front Gate",
    sector: "College Campus",
    location: { latitude: 15.814540, longitude: 74.487862, address: "College Front Gate" },
    hazardRadiusMeters: 20,
  },
  {
    nodeId: "IOT-CAMPUS-BOYSHOSTEL",
    name: "Boys Hostel",
    sector: "College Campus",
    location: { latitude: 15.815694, longitude: 74.488828, address: "Boys Hostel, College Campus" },
    hazardRadiusMeters: 20,
  },
  {
    nodeId: "IOT-CAMPUS-BACKGATE",
    name: "Back Gate",
    sector: "College Campus",
    location: { latitude: 15.816606, longitude: 74.488624, address: "College Back Gate" },
    hazardRadiusMeters: 20,
  },
  {
    nodeId: "IOT-CAMPUS-CANTEEN",
    name: "College Canteen",
    sector: "College Campus",
    location: { latitude: 15.816088, longitude: 74.488396, address: "College Canteen" },
    hazardRadiusMeters: 20,
  },
  {
    nodeId: "IOT-CAMPUS-LIBRARY",
    name: "Library",
    sector: "College Campus",
    location: { latitude: 15.815118, longitude: 74.488439, address: "College Library" },
    hazardRadiusMeters: 20,
  },
  {
    nodeId: "IOT-CAMPUS-ITBLOCK",
    name: "IT Block",
    sector: "College Campus",
    location: { latitude: 15.814680, longitude: 74.488142, address: "IT Block, College Campus" },
    hazardRadiusMeters: 20,
  },
];

const CAMPUS_NODE_IDS = new Set(CAMPUS_SENSOR_NODES.map((n) => n.nodeId));

/**
 * Ensure initial virtual IoT field sensors and college campus nodes exist
 */
async function ensureDefaultSensors() {
  // Always ensure all 9 College Campus IoT nodes exist with exact 20m radius
  for (const campusNode of CAMPUS_SENSOR_NODES) {
    await IotSensor.findOneAndUpdate(
      { nodeId: campusNode.nodeId },
      {
        $set: {
          name: campusNode.name,
          sector: campusNode.sector,
          location: campusNode.location,
          hazardRadiusMeters: 20,
        },
        $setOnInsert: {
          nodeId: campusNode.nodeId,
          readings: { temperatureC: 28, smokePpm: 22, waterLevelCm: 8, seismicG: 0.2 },
        },
      },
      { upsert: true, new: true }
    ).catch(() => {});
  }

  const nonCampusCount = await IotSensor.countDocuments({
    nodeId: { $nin: Array.from(CAMPUS_NODE_IDS) },
  });
  if (nonCampusCount > 0) return;

  // Attempt to anchor first sensor near an active tourist's location if present
  const liveTourist = await User.findOne({
    role: "user",
    "currentLocation.coordinates.0": { $exists: true },
  })
    .select("_id name currentLocation")
    .lean();

  const tLat = liveTourist?.currentLocation?.coordinates?.[1];
  const tLng = liveTourist?.currentLocation?.coordinates?.[0];
  const hasTouristCoords = Number.isFinite(tLat) && Number.isFinite(tLng);

  const defaults = [
    {
      nodeId: "IOT-ROUTE-01",
      name: liveTourist ? `${liveTourist.name.split(" ")[0]}'s Live Route Sensor` : "Belagavi Highway Corridor Node",
      sector: "Active Tourist Route",
      location: {
        latitude: hasTouristCoords ? tLat : 15.8497,
        longitude: hasTouristCoords ? tLng : 74.4977,
        address: liveTourist?.currentLocation?.address || "Belagavi - Goa Corridor, Karnataka",
      },
      linkedTouristId: liveTourist?._id || null,
      linkedTouristName: liveTourist?.name || "",
      readings: { temperatureC: 29, smokePpm: 22, waterLevelCm: 6, seismicG: 0.2 },
      hazardRadiusMeters: 650,
    },
    {
      nodeId: "IOT-RIVER-02",
      name: "Ghataprabha Bridge Flood Sensor",
      sector: "Belagavi - Jamkhandi Highway",
      location: {
        latitude: 16.2564,
        longitude: 74.8285,
        address: "Ghataprabha River Crossing, SH-31",
      },
      readings: { temperatureC: 27, smokePpm: 18, waterLevelCm: 34, seismicG: 0.1 },
      hazardRadiusMeters: 950,
    },
    {
      nodeId: "IOT-FOREST-03",
      name: "Bhimgad Ghat Fire & Tremor Node",
      sector: "Chorla Ghat Forest Trail",
      location: {
        latitude: 15.6542,
        longitude: 74.1658,
        address: "Chorla Ghat Wildlife Reserve",
      },
      readings: { temperatureC: 31, smokePpm: 28, waterLevelCm: 5, seismicG: 0.3 },
      hazardRadiusMeters: 800,
    },
  ];

  for (const item of defaults) {
    await IotSensor.findOneAndUpdate(
      { nodeId: item.nodeId },
      { $setOnInsert: item },
      { upsert: true, new: true }
    ).catch(() => {});
  }
}

/**
 * Deactivate auto-created hazard zone & resolve IoT alerts when sensor normalizes
 */
async function clearSensorHazard(sensor, io = null, actorUserId = null) {
  let clearedZone = null;
  const clearedZones = [];

  if (sensor.activeZoneId) {
    clearedZone = await Zone.findByIdAndUpdate(
      sensor.activeZoneId,
      { $set: { is_active: false } },
      { new: true }
    );
    if (clearedZone) clearedZones.push(clearedZone);
    await Alert.updateMany(
      { geofenceZone: sensor.activeZoneId, is_resolved: false },
      { $set: { is_resolved: true } }
    ).catch(() => {});
  }

  // Also deactivate any orphaned active auto-zones linked to this nodeId
  const extraZones = await Zone.find({
    is_active: true,
    description: { $regex: `Source Node: ${sensor.nodeId}\\b`, $options: "i" },
  });
  for (const ez of extraZones) {
    await Zone.findByIdAndUpdate(ez._id, { $set: { is_active: false } });
    clearedZones.push(ez);
    if (!clearedZone) clearedZone = ez;
    await Alert.updateMany(
      { geofenceZone: ez._id, is_resolved: false },
      { $set: { is_resolved: true } }
    ).catch(() => {});
  }

  if (io && clearedZones.length > 0) {
    for (const cz of clearedZones) {
      const targetUserId = cz.targetUser ? String(cz.targetUser) : null;
      if (targetUserId) {
        io.to(`user:${targetUserId}`).emit("geofence:deactivated", cz);
        io.to(`user:${targetUserId}`).emit("geofence:deleted", cz);
        io.to(`user:${targetUserId}`).emit("zone:deleted", cz);
        io.to("admins").emit("geofence:deactivated", cz);
        io.to("admins").emit("geofence:deleted", cz);
        io.to("admins").emit("zone:deleted", cz);
        io.to("police").emit("geofence:deactivated", cz);
        io.to("police").emit("geofence:deleted", cz);
        io.to("police").emit("zone:deleted", cz);
      } else {
        io.emit("geofence:deactivated", cz);
        io.emit("geofence:deleted", cz);
        io.emit("zone:deleted", cz);
      }
    }
  }

  if (Array.isArray(sensor.activeAlertIds) && sensor.activeAlertIds.length > 0) {
    await Alert.updateMany(
      { _id: { $in: sensor.activeAlertIds } },
      { $set: { is_resolved: true } }
    ).catch(() => {});
  }

  sensor.activeZoneId = null;
  sensor.activeAlertIds = [];
  sensor.activeDisasterType = "none";
  sensor.lastTriggerReason = "";
  await sensor.save();

  if (actorUserId && clearedZone) {
    await AuditLog.create({
      actor: actorUserId,
      action: "iot.hazard_cleared",
      targetType: "zone",
      targetId: String(clearedZone._id),
      details: { nodeId: sensor.nodeId, name: clearedZone.name },
    }).catch(() => {});
  }

  const clearedZoneIds = clearedZones.map((z) => String(z._id));
  const resolvedTargetUsers = [
    ...new Set(clearedZones.map((z) => (z.targetUser ? String(z.targetUser) : null)).filter(Boolean)),
  ];

  if (io) {
    const resolvedPayload = {
      nodeId: sensor.nodeId,
      clearedZoneId: clearedZone ? String(clearedZone._id) : null,
      clearedZoneIds,
      sensor: sensor.toObject(),
    };

    if (resolvedTargetUsers.length > 0) {
      resolvedTargetUsers.forEach((uid) => {
        io.to(`user:${uid}`).emit("alert:updated");
        io.to(`user:${uid}`).emit("iot:resolved", resolvedPayload);
      });
      io.to("admins").emit("alert:updated");
      io.to("admins").emit("iot:resolved", resolvedPayload);
      io.to("police").emit("alert:updated");
      io.to("police").emit("iot:resolved", resolvedPayload);
    } else {
      io.emit("alert:updated");
      io.to("admins").emit("alert:updated");
      io.emit("iot:resolved", resolvedPayload);
    }
    io.emit("iot:telemetry", { sensor: sensor.toObject() });
  }

  return clearedZone;
}

/**
 * Core processor: evaluates sensor telemetry, auto-creates/updates hazard Zone,
 * pushes real-time phone Alerts, and explicitly leaves Police SOS & Contact SMS disabled (Phase 1).
 */
async function processTelemetry({
  nodeId,
  name,
  sector,
  latitude,
  longitude,
  address,
  readings = {},
  hazardRadiusMeters,
  linkedTouristId,
  linkedTouristName,
  targetTouristId = null,
  io = null,
  actorUserId = null,
}) {
  if (!nodeId) {
    throw new Error("nodeId is required");
  }

  let sensor = await IotSensor.findOne({ nodeId: String(nodeId).trim() });
  if (!sensor) {
    const lat = Number(latitude);
    const lng = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new Error("latitude and longitude are required when registering a new IoT node");
    }
    sensor = new IotSensor({
      nodeId: String(nodeId).trim(),
      name: String(name || `IoT Node ${nodeId}`).trim(),
      sector: String(sector || "Tourist Route Corridor").trim(),
      location: { latitude: lat, longitude: lng, address: String(address || "") },
      hazardRadiusMeters: Number(hazardRadiusMeters) || 650,
    });
  }

  // Optional position / metadata updates
  if (name) sensor.name = String(name).trim();
  if (sector) sensor.sector = String(sector).trim();
  if (Number.isFinite(Number(latitude)) && Number.isFinite(Number(longitude))) {
    sensor.location = {
      latitude: Number(latitude),
      longitude: Number(longitude),
      address: address !== undefined ? String(address) : sensor.location?.address || "",
    };
  }
  const isCampusNode = CAMPUS_NODE_IDS.has(sensor.nodeId);
  if (isCampusNode) {
    // Strictly preserve 20m campus zone radius for campus landmarks
    sensor.hazardRadiusMeters = 20;
  } else if (Number.isFinite(Number(hazardRadiusMeters)) && Number(hazardRadiusMeters) >= 10) {
    sensor.hazardRadiusMeters = Number(hazardRadiusMeters);
  }
  if (linkedTouristId !== undefined) {
    sensor.linkedTouristId = linkedTouristId || null;
  }
  if (linkedTouristName !== undefined) {
    sensor.linkedTouristName = String(linkedTouristName || "");
  }

  // Merge incoming readings cleanly
  sensor.readings = {
    temperatureC: Number(readings.temperatureC ?? sensor.readings.temperatureC ?? 28),
    smokePpm: Number(readings.smokePpm ?? sensor.readings.smokePpm ?? 24),
    waterLevelCm: Number(readings.waterLevelCm ?? sensor.readings.waterLevelCm ?? 8),
    seismicG: Number(readings.seismicG ?? sensor.readings.seismicG ?? 0.2),
  };

  const assessment = evaluateTelemetry(sensor.readings, sensor.thresholds);
  const previousDisasterType = sensor.activeDisasterType;
  sensor.status = assessment.status;

  let createdZone = null;
  let createdAlerts = [];
  let affectedTourists = [];

  if (assessment.status === "critical") {
    const lat = sensor.location.latitude;
    const lng = sensor.location.longitude;
    const radius = Number(sensor.hazardRadiusMeters || assessment.recommendedRadius || 650);

    sensor.activeDisasterType = assessment.disasterType;
    sensor.lastTriggerReason = assessment.reason;
    sensor.lastTriggeredAt = new Date();

    // Check if an active zone already exists for this active trigger (or if disaster type escalated/changed)
    let existingZone = sensor.activeZoneId
      ? await Zone.findOne({ _id: sensor.activeZoneId, is_active: true })
      : null;

    const shouldCreateNewZone =
      !existingZone || previousDisasterType !== assessment.disasterType;

    if (existingZone && previousDisasterType !== assessment.disasterType) {
      await Zone.findByIdAndUpdate(existingZone._id, { $set: { is_active: false } });
      io?.emit("geofence:deactivated", existingZone);
      io?.emit("geofence:deleted", existingZone);
    }

    if (shouldCreateNewZone) {
      // Determine whether this disaster event targets a single specific user
      const scopedTargetUserId = targetTouristId || sensor.linkedTouristId || null;

      // Identify tourists to notify
      const tourists = await User.find({ role: "user", accountStatus: "active" })
        .select("_id name digitalId currentLocation")
        .lean();

      const targetIds = new Set();
      if (scopedTargetUserId) {
        // Strictly target ONLY the specified user
        const matched = tourists.find((t) => String(t._id) === String(scopedTargetUserId));
        targetIds.add(String(scopedTargetUserId));
        affectedTourists.push({
          _id: scopedTargetUserId,
          name: matched?.name || sensor.linkedTouristName || "Target Tourist",
          digitalId: matched?.digitalId || "",
          distanceMeters: 0,
        });
      } else {
        // Unscoped sensor: only alert tourists genuinely within physical impact radius (+250m buffer)
        const tIds = tourists.map((t) => t._id);
        const latestLocs = tIds.length
          ? await Location.aggregate([
              { $match: { user: { $in: tIds } } },
              { $sort: { recordedAt: -1 } },
              { $group: { _id: "$user", point: { $first: "$$ROOT" } } },
            ])
          : [];
        const locMap = new Map(latestLocs.map((row) => [String(row._id), row.point]));
        const notifyRadiusMeters = Math.max(radius + 250, 300);

        for (const t of tourists) {
          const latestPt = locMap.get(String(t._id));
          const tLng = latestPt?.longitude ?? t?.currentLocation?.coordinates?.[0];
          const tLat = latestPt?.latitude ?? t?.currentLocation?.coordinates?.[1];
          const dist = haversineMeters(lat, lng, tLat, tLng);
          if (dist <= notifyRadiusMeters) {
            targetIds.add(String(t._id));
            affectedTourists.push({
              _id: t._id,
              name: t.name,
              digitalId: t.digitalId,
              distanceMeters: Number.isFinite(dist) ? Math.round(dist) : null,
            });
          }
        }
      }

      const actorId = await resolveSystemActorId(actorUserId);
      if (actorId) {
        const prefix =
          assessment.disasterType === "fire"
            ? "🔥 Auto-Fire Zone"
            : assessment.disasterType === "flood"
            ? "🌊 Auto-Flood Zone"
            : "⛰️ Auto-Seismic Zone";

        const targetSuffix =
          scopedTargetUserId && affectedTourists[0]?.name
            ? ` Target: ${affectedTourists[0].name}.`
            : "";

        createdZone = await Zone.create({
          name: `${prefix}: ${sensor.name}`,
          description: `[AUTO-IOT-SENSOR] ${assessment.reason}. Impact Radius: ${radius}m. Source Node: ${sensor.nodeId}.${targetSuffix}`,
          zone_type: "restricted",
          geometry: buildCircleGeoJsonPolygon(lat, lng, radius, 24),
          is_active: true,
          targetUser: scopedTargetUserId || null,
          createdBy: actorId,
        });

        sensor.activeZoneId = createdZone._id;

        if (io) {
          if (scopedTargetUserId) {
            io.to(`user:${scopedTargetUserId}`).emit("geofence:created", createdZone);
            io.to(`user:${scopedTargetUserId}`).emit("zone:created", createdZone);
            io.to("admins").emit("geofence:created", createdZone);
            io.to("admins").emit("zone:created", createdZone);
            io.to("police").emit("geofence:created", createdZone);
            io.to("police").emit("zone:created", createdZone);
          } else {
            io.emit("geofence:created", createdZone);
            io.emit("zone:created", createdZone);
          }
        }

        await AuditLog.create({
          actor: actorId,
          action: "iot.zone_auto_created",
          targetType: "zone",
          targetId: String(createdZone._id),
          details: {
            nodeId: sensor.nodeId,
            disasterType: assessment.disasterType,
            reason: assessment.reason,
            radiusMeters: radius,
            targetUser: scopedTargetUserId ? String(scopedTargetUserId) : "all",
          },
        }).catch(() => {});
      }

      const alertMessage = `${assessment.title} near ${sensor.location.address || sensor.name}! ${assessment.reason}. An automated Restricted Risk Zone (${radius}m) has been placed on your Safety Map. Avoid this corridor.`;

      for (const uid of targetIds) {
        const alertDoc = await Alert.create({
          user: uid,
          geofenceZone: createdZone?._id || null,
          type: "iot_disaster",
          severity: "high",
          message: alertMessage,
          geoLocation: {
            type: "Point",
            coordinates: [lng, lat],
          },
          is_resolved: false,
        }).catch(() => null);

        if (alertDoc) {
          createdAlerts.push(alertDoc);
          sensor.activeAlertIds.push(alertDoc._id);
        }
      }

      await sensor.save();

      // Broadcast real-time disaster notification ONLY to targeted user(s) + Admin/Police
      // NOTE: Deliberately NO Incident (Police SOS) and NO SMS (Emergency Contact) per user requirement
      const disasterPayload = {
        nodeId: sensor.nodeId,
        targetUserId: scopedTargetUserId ? String(scopedTargetUserId) : null,
        disasterType: assessment.disasterType,
        title: assessment.title,
        message: alertMessage,
        reason: assessment.reason,
        severity: "high",
        radiusMeters: radius,
        location: sensor.location,
        zone: createdZone ? createdZone.toObject() : null,
        sensor: sensor.toObject(),
        affectedTourists,
        autoSosDispatched: false,
        emergencyContactSmsSent: false,
        autoSosStatus: "Standby — Automatic Police SOS & Emergency Contact SMS disabled for this stage",
        timestamp: new Date().toISOString(),
      };

      const alertEmitPayload = {
        alert: {
          ...(createdAlerts[0]?.toObject ? createdAlerts[0].toObject() : {}),
          type: "iot_disaster",
          severity: "high",
          message: alertMessage,
          disasterType: assessment.disasterType,
          title: assessment.title,
          latitude: lat,
          longitude: lng,
          targetUserId: scopedTargetUserId ? String(scopedTargetUserId) : null,
        },
      };

      if (io) {
        for (const uid of targetIds) {
          io.to(`user:${uid}`).emit("iot:disaster", disasterPayload);
          io.to(`user:${uid}`).emit("alert:new", alertEmitPayload);
        }
        io.to("admins").emit("iot:disaster", disasterPayload);
        io.to("admins").emit("alert:new", alertEmitPayload);
        io.to("police").emit("iot:disaster", disasterPayload);
        io.to("police").emit("alert:new", alertEmitPayload);
      }

      sendPushToUsers(Array.from(targetIds), {
        title: assessment.title || "🚨 IoT Disaster Alert",
        body: alertMessage,
        data: { screen: "Map", nodeId: sensor.nodeId },
        isEmergency: true,
      }).catch(() => {});
    } else {
      await sensor.save();
    }
  } else {
    // Readings dropped below critical thresholds: if a hazard zone was active, automatically clear it
    if (sensor.activeZoneId || previousDisasterType !== "none") {
      await clearSensorHazard(sensor, io, actorUserId);
    } else {
      await sensor.save();
    }
  }

  if (io) {
    io.emit("iot:telemetry", { sensor: sensor.toObject() });
  }

  return {
    sensor,
    assessment,
    zoneCreated: createdZone,
    alertsCreatedCount: createdAlerts.length,
    affectedTourists,
    autoSosDispatched: false,
    emergencyContactSmsSent: false,
  };
}

module.exports = {
  haversineMeters,
  buildCircleGeoJsonPolygon,
  evaluateTelemetry,
  ensureDefaultSensors,
  clearSensorHazard,
  processTelemetry,
};

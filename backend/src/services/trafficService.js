const RoadIncident = require("../models/RoadIncident");
const { contains } = require("../utils/polygon");

// Rolling in-memory speed buffer keyed by userId for zero-key smart speed-drop crowd telemetry
const userSpeedState = new Map();

function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function pointToSegmentDistMeters(pt, a, b) {
  // pt, a, b are [lng, lat]
  const scaleLng = Math.cos(((a[1] + b[1]) / 2) * (Math.PI / 180)) * 111320;
  const scaleLat = 111320;
  const px = pt[0] * scaleLng;
  const py = pt[1] * scaleLat;
  const ax = a[0] * scaleLng;
  const ay = a[1] * scaleLat;
  const bx = b[0] * scaleLng;
  const by = b[1] * scaleLat;
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

async function getActiveRoadIncidents() {
  const now = new Date();
  await RoadIncident.updateMany(
    { active: true, expiresAt: { $lte: now } },
    { $set: { active: false, clearedAt: now } }
  ).catch(() => {});

  return RoadIncident.find({ active: true }).sort({ createdAt: -1 }).limit(80).lean();
}

function incidentToHazardPolygon(inc) {
  const radius = Math.max(150, Number(inc.radiusMeters) || 280);
  const dLat = radius / 111320;
  const dLng = radius / (111320 * Math.cos((inc.latitude * Math.PI) / 180));
  const ring = [];
  for (let i = 0; i <= 10; i++) {
    const angle = (i / 10) * Math.PI * 2;
    ring.push([
      Number((inc.longitude + dLng * Math.cos(angle)).toFixed(6)),
      Number((inc.latitude + dLat * Math.sin(angle)).toFixed(6)),
    ]);
  }
  ring[ring.length - 1] = ring[0];
  return {
    _id: inc._id,
    name: inc.title,
    zone_type: inc.severity === "amber" ? "risky" : "restricted",
    isTrafficIncident: true,
    geometry: { type: "Polygon", coordinates: [ring] },
  };
}

function routeTouchesRoadIncident(routeCoords, inc) {
  if (!Array.isArray(routeCoords) || routeCoords.length < 2) return false;
  const pt = [inc.longitude, inc.latitude];
  const radius = Math.max(150, Number(inc.radiusMeters) || 280);
  for (let i = 0; i < routeCoords.length - 1; i++) {
    if (pointToSegmentDistMeters(pt, routeCoords[i], routeCoords[i + 1]) <= radius) {
      return true;
    }
  }
  return false;
}

/**
 * Compute Google Maps–style per-segment colors ('green' | 'amber' | 'red') along a road route.
 */
function colorRouteSegments(routeCoords, activeZones = [], activeRoadIncidents = []) {
  if (!Array.isArray(routeCoords) || routeCoords.length < 2) return [];
  const severities = [];

  for (let i = 0; i < routeCoords.length - 1; i++) {
    const a = routeCoords[i];
    const b = routeCoords[i + 1];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    let level = "green";

    // Check active road incidents first (red > amber)
    for (const inc of activeRoadIncidents) {
      const dist = pointToSegmentDistMeters([inc.longitude, inc.latitude], a, b);
      const radius = Math.max(150, Number(inc.radiusMeters) || 280);
      if (dist <= radius * 1.15) {
        if (inc.severity === "red") {
          level = "red";
          break;
        }
        level = "amber";
      }
    }

    // Also check active geofence zones (restricted -> red, risky -> amber)
    if (level !== "red" && Array.isArray(activeZones)) {
      for (const z of activeZones) {
        if (!z?.geometry) continue;
        if (contains(a, z.geometry) || contains(mid, z.geometry) || contains(b, z.geometry)) {
          if (z.zone_type === "restricted") {
            level = "red";
            break;
          }
          if (z.zone_type === "risky") {
            level = "amber";
          }
        }
      }
    }

    severities.push(level);
  }
  return severities;
}

/**
 * Smart Speed-Drop Crowd Telemetry (100% Free):
 * - If a moving traveler (>28 km/h) drops suddenly (<5 km/h) for 2 consecutive fixes -> Red Traffic Jam
 * - When traffic speeds recover (>= 20 km/h) near a crowd_speed jam -> auto-clear & notify map
 */
async function evaluateCrowdSpeedDrop({ userId, userName, latitude, longitude, speedMps, io }) {
  if (!userId || !Number.isFinite(Number(latitude)) || !Number.isFinite(Number(longitude))) return;
  if (!Number.isFinite(Number(speedMps)) || Number(speedMps) < 0) return;

  const speedKmh = Number(speedMps) * 3.6;
  const now = Date.now();
  const key = String(userId);
  const prev = userSpeedState.get(key) || { wasFast: false, slowStreak: 0, lastTs: 0 };

  if (speedKmh >= 28) {
    // Moving smoothly on road -> auto-clear any crowd_speed traffic jam near this coordinate
    const nearbyCrowdJams = await RoadIncident.find({
      active: true,
      source: "crowd_speed",
    }).lean();

    for (const jam of nearbyCrowdJams) {
      if (haversineMeters(latitude, longitude, jam.latitude, jam.longitude) <= 450) {
        await RoadIncident.updateOne(
          { _id: jam._id },
          { $set: { active: false, clearedAt: new Date() } }
        );
        io?.emit("hazard:cleared", { id: String(jam._id), type: jam.type, reason: "traffic_cleared" });
      }
    }
    userSpeedState.set(key, { wasFast: true, slowStreak: 0, lastTs: now });
    return;
  }

  if (prev.wasFast && speedKmh < 5 && now - prev.lastTs < 120000) {
    const nextStreak = prev.slowStreak + 1;
    userSpeedState.set(key, { wasFast: nextStreak < 2, slowStreak: nextStreak, lastTs: now });

    if (nextStreak >= 2) {
      const existing = await RoadIncident.findOne({ active: true, type: "traffic_jam" }).lean();
      if (!existing || haversineMeters(latitude, longitude, existing.latitude, existing.longitude) > 400) {
        const inc = await RoadIncident.create({
          type: "traffic_jam",
          severity: "red",
          title: "Heavy Traffic Jam (Crowd Speed Drop)",
          description: `Live speed telemetry dropped below 5 km/h along this corridor.`,
          latitude: Number(latitude),
          longitude: Number(longitude),
          radiusMeters: 280,
          source: "crowd_speed",
          reportedBy: userId,
          reportedByName: userName || "Crowd Telemetry",
          expiresAt: new Date(Date.now() + 15 * 60 * 1000),
        });
        io?.emit("traffic:update", { incident: inc.toObject(), reason: "crowd_speed" });
      }
    }
  } else {
    userSpeedState.set(key, { ...prev, lastTs: now });
  }
}

module.exports = {
  getActiveRoadIncidents,
  incidentToHazardPolygon,
  routeTouchesRoadIncident,
  colorRouteSegments,
  evaluateCrowdSpeedDrop,
  haversineMeters,
};

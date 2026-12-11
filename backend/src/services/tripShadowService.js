const crypto = require("crypto");
const https = require("https");
const Trip = require("../models/Trip");
const Location = require("../models/Location");
const Zone = require("../models/Zone");
const Alert = require("../models/Alert");
const { contains } = require("../utils/polygon");
const { getActiveRoadIncidents, colorRouteSegments, routeTouchesRoadIncident } = require("./trafficService");

const LOCAL_PLACE_CACHE = {
  belagavi: { latitude: 15.8497, longitude: 74.4977, name: "Belagavi, Karnataka" },
  belgaum: { latitude: 15.8497, longitude: 74.4977, name: "Belagavi, Karnataka" },
  goa: { latitude: 15.2993, longitude: 74.124, name: "Goa, India" },
  panaji: { latitude: 15.4909, longitude: 73.8278, name: "Panaji, Goa" },
  madgaon: { latitude: 15.2832, longitude: 73.9862, name: "Margao, Goa" },
  margao: { latitude: 15.2832, longitude: 73.9862, name: "Margao, Goa" },
  jamkhandi: { latitude: 16.5046, longitude: 75.2917, name: "Jamkhandi, Karnataka" },
  bengaluru: { latitude: 12.9716, longitude: 77.5946, name: "Bengaluru, Karnataka" },
  bangalore: { latitude: 12.9716, longitude: 77.5946, name: "Bengaluru, Karnataka" },
  pune: { latitude: 18.5204, longitude: 73.8567, name: "Pune, Maharashtra" },
  mumbai: { latitude: 19.076, longitude: 72.8777, name: "Mumbai, Maharashtra" },
  kolhapur: { latitude: 16.705, longitude: 74.2433, name: "Kolhapur, Maharashtra" },
  hubballi: { latitude: 15.3647, longitude: 75.124, name: "Hubballi, Karnataka" },
  hubli: { latitude: 15.3647, longitude: 75.124, name: "Hubballi, Karnataka" },
  dharwad: { latitude: 15.4589, longitude: 75.0078, name: "Dharwad, Karnataka" },
  gokarna: { latitude: 14.5479, longitude: 74.3188, name: "Gokarna, Karnataka" },
  karwar: { latitude: 14.8136, longitude: 74.1297, name: "Karwar, Karnataka" },
};

// In-memory OSRM route cache keyed by tripId (prevents excessive external requests on 4s live polling)
const routeCache = new Map();

function getAesKey() {
  return crypto
    .createHash("sha256")
    .update(String(process.env.JWT_SECRET || "rakshasetu-shadow-secret"))
    .digest();
}

function encryptShadowPayload(payloadObj) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getAesKey(), iv);
  const plaintext = JSON.stringify(payloadObj);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

function decryptShadowPayload(tokenStr) {
  try {
    const parts = String(tokenStr || "").split(".");
    if (parts.length !== 3) return null;
    const [ivB64, tagB64, dataB64] = parts;
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      getAesKey(),
      Buffer.from(ivB64, "base64url")
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]);
    return JSON.parse(decrypted.toString("utf8"));
  } catch {
    return null;
  }
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function httpGetJson(url, timeoutMs = 4500) {
  return new Promise((resolve) => {
    const req = https.get(
      url,
      { headers: { "User-Agent": "RakshaSetuGuardianAngel/1.0" }, timeout: timeoutMs },
      (res) => {
        let body = "";
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function resolvePlaceCoords(query) {
  const clean = String(query || "").trim();
  if (!clean) return null;
  const firstWord = clean.split(",")[0].trim().toLowerCase();
  if (LOCAL_PLACE_CACHE[clean.toLowerCase()]) {
    return LOCAL_PLACE_CACHE[clean.toLowerCase()];
  }
  if (LOCAL_PLACE_CACHE[firstWord]) {
    return LOCAL_PLACE_CACHE[firstWord];
  }

  const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(clean)}&limit=1&countrycodes=in`;
  const data = await httpGetJson(url, 4000);
  if (Array.isArray(data) && data[0]) {
    const lat = Number(data[0].lat);
    const lng = Number(data[0].lon);
    if (Number.isFinite(lat) && Number.isFinite(lng)) {
      return { latitude: lat, longitude: lng, name: clean };
    }
  }
  return null;
}

function formatDuration(minutes) {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m} min`;
  const hrs = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${hrs} hr ${rem} min` : `${hrs} hr`;
}

function formatArrivalClock(minutesFromNow) {
  const etaDate = new Date(Date.now() + Math.max(1, Math.round(minutesFromNow)) * 60000);
  return etaDate.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "Asia/Kolkata",
  });
}

async function computeRouteAndEta(trip, currentLoc, destCoords) {
  if (!currentLoc || !destCoords) return null;
  const tripId = String(trip._id);
  const now = Date.now();
  const cached = routeCache.get(tripId);

  let routePoints = cached?.routePoints || null;
  let osrmDistKm = null;
  let osrmMinutes = null;

  const movedEnough =
    !cached ||
    haversineKm(cached.originLat, cached.originLng, currentLoc.latitude, currentLoc.longitude) > 0.35 ||
    now - cached.fetchedAt > 40000;

  if (movedEnough) {
    const profile = trip.modeOfTravel === "trekking" ? "walking" : "driving";
    const url = `https://router.project-osrm.org/route/v1/${profile}/${currentLoc.longitude},${currentLoc.latitude};${destCoords.longitude},${destCoords.latitude}?overview=simplified&geometries=geojson`;
    const json = await httpGetJson(url, 4500);
    if (json?.code === "Ok" && json.routes?.[0]) {
      const r = json.routes[0];
      osrmDistKm = Number((r.distance / 1000).toFixed(1));
      osrmMinutes = Math.max(1, Math.round(r.duration / 60));
      if (Array.isArray(r.geometry?.coordinates)) {
        // Convert [lng, lat] -> [lat, lng] for Leaflet polyline
        routePoints = r.geometry.coordinates.map((c) => [c[1], c[0]]);
      }
      routeCache.set(tripId, {
        originLat: currentLoc.latitude,
        originLng: currentLoc.longitude,
        osrmDistKm,
        osrmMinutes,
        routePoints,
        fetchedAt: now,
      });
    }
  } else if (cached) {
    osrmDistKm = cached.osrmDistKm;
    osrmMinutes = cached.osrmMinutes;
  }

  const straightKm = haversineKm(
    currentLoc.latitude,
    currentLoc.longitude,
    destCoords.latitude,
    destCoords.longitude
  );
  const distanceKm = osrmDistKm != null ? osrmDistKm : Number((straightKm * 1.25).toFixed(1));

  if (distanceKm <= 0.3) {
    return {
      arrived: true,
      distanceRemainingKm: 0,
      etaMinutes: 0,
      etaLabel: "Arrived at destination",
      arrivalTimeLabel: "Reached",
      routePoints: routePoints || [],
    };
  }

  const defaultSpeedKmh =
    trip.modeOfTravel === "flight"
      ? 550
      : trip.modeOfTravel === "train"
      ? 62
      : trip.modeOfTravel === "bus"
      ? 42
      : trip.modeOfTravel === "trekking"
      ? 4.5
      : 48;

  const liveSpeedKmh =
    Number.isFinite(Number(currentLoc.speed)) && Number(currentLoc.speed) > 2.5
      ? Number(currentLoc.speed) * 3.6
      : null;

  let etaMinutes = osrmMinutes;
  if (etaMinutes == null) {
    const speedUsed = liveSpeedKmh ? (liveSpeedKmh + defaultSpeedKmh) / 2 : defaultSpeedKmh;
    etaMinutes = Math.max(1, Math.round((distanceKm / speedUsed) * 60));
  }

  return {
    arrived: false,
    distanceRemainingKm: distanceKm,
    etaMinutes,
    etaLabel: formatDuration(etaMinutes),
    arrivalTimeLabel: formatArrivalClock(etaMinutes),
    routePoints:
      routePoints || [
        [currentLoc.latitude, currentLoc.longitude],
        [destCoords.latitude, destCoords.longitude],
      ],
  };
}

async function evaluateSafetyCorridor(lat, lng, userId) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return {
      status: "safe",
      label: "Green / Verified Safe Corridor",
      zoneName: "Active Route Corridor",
      color: "#10b981",
      details: "Monitoring live route corridor",
    };
  }

  const zones = await Zone.find({
    is_active: true,
    $or: [{ targetUser: null }, { targetUser: userId }],
  })
    .select("name zone_type geometry")
    .lean();

  const pt = [lng, lat];
  const inside = zones.filter((z) => contains(pt, z.geometry));
  const restricted = inside.find((z) => z.zone_type === "restricted");
  if (restricted) {
    return {
      status: "restricted",
      label: `Red / Danger Zone (${restricted.name})`,
      zoneName: restricted.name,
      color: "#ef4444",
      details: `Tourist entered restricted zone: ${restricted.name}`,
    };
  }

  const risky = inside.find((z) => z.zone_type === "risky");
  if (risky) {
    return {
      status: "caution",
      label: `Amber / Caution Zone (${risky.name})`,
      zoneName: risky.name,
      color: "#f59e0b",
      details: `Caution advisory active near ${risky.name}`,
    };
  }

  const safe = inside.find((z) => z.zone_type === "safe");
  return {
    status: "safe",
    label: safe ? `Green / Safe Corridor (${safe.name})` : "Green / Safe Corridor",
    zoneName: safe?.name || "Verified Travel Route",
    color: "#10b981",
    details: "No active hazards on current road segment",
  };
}

async function getShadowState(token) {
  const cleanToken = String(token || "").trim();
  if (!cleanToken) {
    return { valid: false, statusCode: 404, error: "Invalid tracking link." };
  }

  const trip = await Trip.findOne({ shadowToken: cleanToken }).populate(
    "user",
    "name digitalId currentLocation lastBattery"
  );

  if (!trip) {
    return { valid: false, statusCode: 404, error: "This Guardian Angel live link was not found." };
  }

  if (trip.status === "completed") {
    return {
      valid: false,
      statusCode: 410,
      completed: true,
      error: "This trip has been marked completed safely. The temporary live link has expired.",
    };
  }

  if (!trip.shadowActive || (trip.shadowExpiresAt && new Date(trip.shadowExpiresAt) < new Date())) {
    return {
      valid: false,
      statusCode: 410,
      expired: true,
      error: "This temporary Guardian Angel link has expired or was turned off by the traveler.",
    };
  }

  const verified = decryptShadowPayload(trip.shadowEncryptedPayload);
  if (
    !verified ||
    String(verified.tripId) !== String(trip._id) ||
    String(verified.userId) !== String(trip.user?._id)
  ) {
    return { valid: false, statusCode: 403, error: "Encrypted link signature verification failed." };
  }

  const tourist = trip.user;
  const [recentPoints, recentEmergencyAlerts] = await Promise.all([
    Location.find({ user: tourist._id })
      .sort({ recordedAt: -1 })
      .limit(25)
      .select("latitude longitude accuracy speed recordedAt")
      .lean(),
    Alert.find({
      user: tourist._id,
      is_resolved: false,
      type: { $in: ["sos", "low_battery", "iot_disaster"] },
      createdAt: { $gte: new Date(Date.now() - 2 * 60 * 60 * 1000) },
    })
      .sort({ createdAt: -1 })
      .limit(3)
      .select("type severity message createdAt")
      .lean(),
  ]);

  let currentLocation = null;
  if (recentPoints[0]) {
    currentLocation = {
      latitude: recentPoints[0].latitude,
      longitude: recentPoints[0].longitude,
      accuracy: recentPoints[0].accuracy,
      speed: recentPoints[0].speed,
      recordedAt: recentPoints[0].recordedAt,
    };
  } else if (
    Array.isArray(tourist.currentLocation?.coordinates) &&
    tourist.currentLocation.coordinates.length >= 2 &&
    (tourist.currentLocation.coordinates[0] !== 0 || tourist.currentLocation.coordinates[1] !== 0)
  ) {
    currentLocation = {
      latitude: tourist.currentLocation.coordinates[1],
      longitude: tourist.currentLocation.coordinates[0],
      accuracy: null,
      speed: null,
      recordedAt: tourist.currentLocation.timestamp || new Date(),
    };
  }

  // Lazy-resolve & persist destination / start coordinates on Trip once so future polls stay fast
  let destCoords =
    Number.isFinite(trip.destCoords?.latitude) && Number.isFinite(trip.destCoords?.longitude)
      ? trip.destCoords
      : null;
  if (!destCoords && trip.destination) {
    const resolvedDest = await resolvePlaceCoords(trip.destination);
    if (resolvedDest) {
      destCoords = { latitude: resolvedDest.latitude, longitude: resolvedDest.longitude };
      Trip.updateOne({ _id: trip._id }, { $set: { destCoords } }).catch(() => {});
    }
  }

  let startCoords =
    Number.isFinite(trip.startCoords?.latitude) && Number.isFinite(trip.startCoords?.longitude)
      ? trip.startCoords
      : null;
  if (!startCoords && trip.startPoint && !trip.startPoint.toLowerCase().includes("current")) {
    const resolvedStart = await resolvePlaceCoords(trip.startPoint);
    if (resolvedStart) {
      startCoords = { latitude: resolvedStart.latitude, longitude: resolvedStart.longitude };
      Trip.updateOne({ _id: trip._id }, { $set: { startCoords } }).catch(() => {});
    }
  }

  const [safetyCorridor, eta, activeRoadIncidents, activeZones] = await Promise.all([
    evaluateSafetyCorridor(currentLocation?.latitude, currentLocation?.longitude, tourist._id),
    computeRouteAndEta(trip, currentLocation, destCoords),
    getActiveRoadIncidents(),
    Zone.find({ is_active: true, zone_type: { $in: ["restricted", "risky"] } }).select("name zone_type geometry").lean(),
  ]);

  let segmentSeverities = [];
  if (eta?.routePoints?.length > 1) {
    const geoCoords = eta.routePoints.map((pt) => [pt[1], pt[0]]);
    segmentSeverities = colorRouteSegments(geoCoords, activeZones, activeRoadIncidents);
    const hasIncidentOnRoute = activeRoadIncidents.some((inc) => inc.severity === "red" && routeTouchesRoadIncident(geoCoords, inc));
    if (hasIncidentOnRoute && !eta.arrived) {
      // Reflect live traffic delay in family ETA
      eta.etaMinutes = Math.round((eta.etaMinutes || 5) * 1.18);
      eta.etaLabel = formatDuration(eta.etaMinutes);
      eta.arrivalTimeLabel = formatArrivalClock(eta.etaMinutes);
      eta.trafficDelayed = true;
    }
  }

  const speedKmh =
    currentLocation && Number.isFinite(Number(currentLocation.speed))
      ? Math.max(0, Math.round(Number(currentLocation.speed) * 3.6))
      : 0;

  return {
    valid: true,
    encrypted: true,
    token: cleanToken,
    expiresAt: trip.shadowExpiresAt,
    tourist: {
      name: tourist.name || "Traveler",
      digitalId: tourist.digitalId || "",
    },
    trip: {
      id: trip._id,
      startPoint: trip.startPoint || "Current Location",
      destination: trip.destination,
      modeOfTravel: trip.modeOfTravel || "car",
      status: trip.status,
      startCoords,
      destCoords,
      startDate: trip.startDate,
    },
    currentLocation,
    speedKmh,
    trail: recentPoints
      .slice()
      .reverse()
      .map((p) => [p.latitude, p.longitude]),
    battery: {
      percent: tourist.lastBattery?.percent ?? null,
      isCharging: Boolean(tourist.lastBattery?.isCharging),
      updatedAt: tourist.lastBattery?.updatedAt || null,
    },
    safetyCorridor,
    eta,
    segmentSeverities,
    roadIncidents: activeRoadIncidents,
    activeAlerts: recentEmergencyAlerts,
    lastUpdated: new Date().toISOString(),
  };
}

function renderPublicShadowHtml(token) {
  const safeToken = String(token || "").replace(/[^a-zA-Z0-9_-]/g, "");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RakshaSetu Guardian Angel • Live Trip Shadow</title>
  <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
  <style>
    :root {
      --bg: #070d19;
      --card: rgba(15, 23, 42, 0.92);
      --border: rgba(148, 163, 184, 0.18);
      --text: #f8fafc;
      --muted: #94a3b8;
      --green: #10b981;
      --amber: #f59e0b;
      --red: #ef4444;
      --blue: #38bdf8;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    body { background: var(--bg); color: var(--text); min-height: 100vh; display: flex; flex-direction: column; }
    .topbar { padding: 14px 18px; background: rgba(10, 17, 32, 0.96); border-bottom: 1px solid var(--border); display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand-badge { width: 36px; height: 36px; border-radius: 10px; background: linear-gradient(135deg, #0284c7, #10b981); display: grid; place-items: center; font-size: 18px; }
    .brand h1 { font-size: 1rem; font-weight: 800; letter-spacing: 0.2px; }
    .brand p { font-size: 0.76rem; color: var(--muted); }
    .enc-pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; background: rgba(16, 185, 129, 0.14); border: 1px solid rgba(16, 185, 129, 0.35); color: #6ee7b7; font-size: 0.75rem; font-weight: 700; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #10b981; animation: pulse 1.6s infinite; }
    @keyframes pulse { 0%,100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.45; transform: scale(1.25); } }
    .main { width: 100%; max-width: 1120px; margin: 0 auto; padding: 16px; display: grid; gap: 14px; flex: 1; }
    .alert-strip { display: none; padding: 12px 16px; border-radius: 12px; background: rgba(239, 68, 68, 0.16); border: 1px solid rgba(239, 68, 68, 0.45); color: #fecaca; font-weight: 700; font-size: 0.88rem; }
    .stats-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 14px; padding: 14px 16px; box-shadow: 0 10px 25px rgba(0, 0, 0, 0.25); }
    .label { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.7px; color: var(--muted); font-weight: 700; margin-bottom: 6px; }
    .val { font-size: 1.15rem; font-weight: 800; color: var(--text); }
    .sub { font-size: 0.78rem; color: var(--muted); margin-top: 4px; }
    .corridor-pill { display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 999px; font-size: 0.84rem; font-weight: 800; margin-top: 2px; }
    .map-wrap { background: var(--card); border: 1px solid var(--border); border-radius: 16px; overflow: hidden; display: flex; flex-direction: column; }
    .map-head { padding: 12px 16px; border-bottom: 1px solid var(--border); display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
    #map { width: 100%; height: 420px; min-height: 340px; z-index: 1; }
    .footer-note { text-align: center; font-size: 0.75rem; color: var(--muted); padding: 8px 16px 18px; }
    .error-box { max-width: 480px; margin: 70px auto; text-align: center; padding: 28px; background: var(--card); border: 1px solid var(--border); border-radius: 18px; }
    .vehicle-marker { display: grid; place-items: center; width: 42px; height: 42px; border-radius: 50%; background: #0284c7; border: 3px solid #ffffff; box-shadow: 0 0 18px rgba(56, 189, 248, 0.85); font-size: 20px; }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="brand">
      <div class="brand-badge">🛡️</div>
      <div>
        <h1>Guardian Angel • Live Trip Shadow</h1>
        <p id="routeTitle">Connecting to encrypted traveler stream…</p>
      </div>
    </div>
    <div class="enc-pill"><span class="dot"></span> 🔒 Encrypted No-App Family View</div>
  </header>

  <main class="main" id="dashboardView">
    <div class="alert-strip" id="emergencyBanner"></div>

    <section class="stats-grid">
      <div class="card">
        <div class="label">Traveler & Route</div>
        <div class="val" id="travelerName">Loading…</div>
        <div class="sub" id="tripMeta">Verifying itinerary…</div>
      </div>

      <div class="card">
        <div class="label">Safety Corridor Status</div>
        <div id="corridorPill" class="corridor-pill" style="background: rgba(16,185,129,0.16); color: #34d399; border: 1px solid rgba(16,185,129,0.4);">
          Checking…
        </div>
        <div class="sub" id="corridorDetails">Evaluating live zone boundaries</div>
      </div>

      <div class="card">
        <div class="label">Live Phone Battery</div>
        <div class="val" id="batteryVal">--%</div>
        <div class="sub" id="batterySub">Telemetry active</div>
      </div>

      <div class="card">
        <div class="label">Estimated Arrival (ETA)</div>
        <div class="val" id="etaVal">Calculating…</div>
        <div class="sub" id="etaSub">Distance & road speed</div>
      </div>
    </section>

    <section class="map-wrap">
      <div class="map-head">
        <div>
          <strong id="mapRoadTitle">Live Road Position</strong>
          <div class="sub" id="lastSyncText">Syncing GPS coordinates…</div>
        </div>
        <span class="sub" id="coordsBadge">--</span>
      </div>
      <div id="map"></div>
    </section>
  </main>

  <div class="error-box" id="errorView" style="display:none;">
    <div style="font-size: 2.5rem; margin-bottom: 10px;">🔒</div>
    <h2 style="margin-bottom: 8px;">Live Tracking Link Unavailable</h2>
    <p id="errorMsg" style="color: #94a3b8; line-height: 1.5;"></p>
  </div>

  <p class="footer-note">Powered by RakshaSetu Guardian Angel • Zero-install encrypted live journey monitoring</p>

  <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
  <script src="/socket.io/socket.io.js"></script>
  <script>
    const TOKEN = ${JSON.stringify(safeToken)};
    let map = null;
    let vehicleMarker = null;
    let destMarker = null;
    let startMarker = null;
    let routeLine = null;
    let trailLine = null;
    let routeSegGroup = null;
    let incidentGroup = null;
    let fittedOnce = false;

    function vehicleEmoji(mode) {
      const m = String(mode || "").toLowerCase();
      if (m === "bus") return "🚌";
      if (m === "train") return "🚆";
      if (m === "flight") return "✈️";
      if (m === "trekking") return "🚶";
      return "🚗";
    }

    function initMap(lat, lng) {
      if (map) return;
      map = L.map("map").setView([lat || 15.8497, lng || 74.4977], 13);
      L.tileLayer("https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}", {
        maxZoom: 21,
        subdomains: ["0", "1", "2", "3"],
        attribution: "&copy; Google Maps"
      }).addTo(map);
    }

    function applyState(d) {
      if (!d || !d.valid) {
        document.getElementById("dashboardView").style.display = "none";
        document.getElementById("errorView").style.display = "block";
        document.getElementById("errorMsg").textContent = d?.error || "Link expired or invalid.";
        return;
      }

      document.getElementById("dashboardView").style.display = "grid";
      document.getElementById("errorView").style.display = "none";

      const mode = d.trip?.modeOfTravel || "car";
      const emoji = vehicleEmoji(mode);
      document.getElementById("routeTitle").textContent =
        d.trip.startPoint + " ➔ " + d.trip.destination;
      document.getElementById("travelerName").textContent =
        emoji + " " + (d.tourist?.name || "Traveler");
      document.getElementById("tripMeta").textContent =
        "Mode: " + mode.toUpperCase() + " • Status: " + String(d.trip?.status || "active").toUpperCase();

      // Safety Corridor
      const sc = d.safetyCorridor || {};
      const pill = document.getElementById("corridorPill");
      pill.textContent = "🛡️ " + (sc.label || "Green / Safe Corridor");
      const bg = sc.status === "restricted" ? "rgba(239,68,68,0.18)" : sc.status === "caution" ? "rgba(245,158,11,0.18)" : "rgba(16,185,129,0.18)";
      const fg = sc.status === "restricted" ? "#fca5a5" : sc.status === "caution" ? "#fcd34d" : "#6ee7b7";
      const bd = sc.status === "restricted" ? "rgba(239,68,68,0.45)" : sc.status === "caution" ? "rgba(245,158,11,0.45)" : "rgba(16,185,129,0.45)";
      pill.style.background = bg;
      pill.style.color = fg;
      pill.style.border = "1px solid " + bd;
      document.getElementById("corridorDetails").textContent = sc.details || "Live corridor checked";

      // Battery
      const bat = d.battery || {};
      const bVal = document.getElementById("batteryVal");
      if (bat.percent != null) {
        bVal.textContent = (bat.percent <= 15 ? "🪫 " : "🔋 ") + bat.percent + "%" + (bat.isCharging ? " ⚡" : "");
        bVal.style.color = bat.percent <= 10 ? "#f87171" : bat.percent <= 25 ? "#fbbf24" : "#34d399";
        document.getElementById("batterySub").textContent = bat.isCharging
          ? "Phone is charging"
          : bat.percent <= 5
          ? "Critical battery — Final beacon armed"
          : "Phone power healthy";
      } else {
        bVal.textContent = "Syncing…";
        document.getElementById("batterySub").textContent = "Waiting for next phone heartbeat";
      }

      // ETA
      const eta = d.eta;
      if (eta) {
        document.getElementById("etaVal").textContent = eta.arrived
          ? "🏁 Arrived"
          : "~" + eta.etaLabel + " (" + eta.arrivalTimeLabel + ")";
        document.getElementById("etaSub").textContent = eta.arrived
          ? "Reached " + d.trip.destination
          : eta.distanceRemainingKm + " km remaining • Speed " + (d.speedKmh || 0) + " km/h";
      } else {
        document.getElementById("etaVal").textContent = "Awaiting GPS";
        document.getElementById("etaSub").textContent = "Destination: " + d.trip.destination;
      }

      // Emergency Strip
      const banner = document.getElementById("emergencyBanner");
      if (Array.isArray(d.activeAlerts) && d.activeAlerts.length > 0) {
        banner.style.display = "block";
        banner.textContent = "⚠️ Recent Traveler Alert: " + d.activeAlerts[0].message;
      } else {
        banner.style.display = "none";
      }

      // Map updates
      const cur = d.currentLocation;
      const dest = d.trip?.destCoords;
      const start = d.trip?.startCoords;
      const initLat = cur?.latitude || dest?.latitude || start?.latitude || 15.8497;
      const initLng = cur?.longitude || dest?.longitude || start?.longitude || 74.4977;
      initMap(initLat, initLng);

      if (cur) {
        document.getElementById("coordsBadge").textContent =
          cur.latitude.toFixed(5) + ", " + cur.longitude.toFixed(5);
        document.getElementById("lastSyncText").textContent =
          "Last updated: " + new Date(cur.recordedAt || d.lastUpdated).toLocaleTimeString();

        const icon = L.divIcon({
          className: "",
          html: '<div class="vehicle-marker">' + emoji + "</div>",
          iconSize: [42, 42],
          iconAnchor: [21, 21]
        });
        if (!vehicleMarker) {
          vehicleMarker = L.marker([cur.latitude, cur.longitude], { icon }).addTo(map);
        } else {
          vehicleMarker.setLatLng([cur.latitude, cur.longitude]);
          vehicleMarker.setIcon(icon);
        }
        vehicleMarker.bindPopup(
          "<b>" + (d.tourist?.name || "Traveler") + "</b><br/>" +
          (sc.label || "Safe Corridor") + "<br/>Speed: " + (d.speedKmh || 0) + " km/h"
        );
      }

      if (dest) {
        if (!destMarker) {
          destMarker = L.marker([dest.latitude, dest.longitude]).addTo(map)
            .bindPopup("🏁 Destination: " + d.trip.destination);
        }
      }
      if (start) {
        if (!startMarker) {
          startMarker = L.circleMarker([start.latitude, start.longitude], {
            radius: 7, color: "#a855f7", fillColor: "#a855f7", fillOpacity: 0.9
          }).addTo(map).bindPopup("Origin: " + d.trip.startPoint);
        }
      }

      if (eta?.routePoints?.length > 1) {
        if (routeSegGroup) { map.removeLayer(routeSegGroup); }
        routeSegGroup = L.layerGroup().addTo(map);
        const sevs = Array.isArray(d.segmentSeverities) ? d.segmentSeverities : [];
        for (let i = 0; i < eta.routePoints.length - 1; i++) {
          const sLevel = sevs[i] || "green";
          const sColor = sLevel === "red" ? "#ef4444" : sLevel === "amber" ? "#f59e0b" : "#10b981";
          L.polyline([eta.routePoints[i], eta.routePoints[i + 1]], {
            color: sColor, weight: sLevel === "red" ? 6 : 5, opacity: 0.9
          }).addTo(routeSegGroup);
        }
      }

      if (incidentGroup) { map.removeLayer(incidentGroup); }
      incidentGroup = L.layerGroup().addTo(map);
      if (Array.isArray(d.roadIncidents)) {
        d.roadIncidents.forEach((inc) => {
          const icEmoji = inc.type === "accident" ? "💥" : inc.type === "waterlogging" ? "🌊" : inc.type === "road_closed" ? "🚧" : inc.type === "poor_lighting" ? "🌑" : "🚦";
          const col = inc.severity === "amber" ? "#f59e0b" : "#ef4444";
          L.circle([inc.latitude, inc.longitude], {
            radius: inc.radiusMeters || 250, color: col, fillColor: col, fillOpacity: 0.2, weight: 1.5
          }).addTo(incidentGroup);
          L.marker([inc.latitude, inc.longitude], {
            icon: L.divIcon({
              className: "",
              html: '<div style="background:' + col + ';color:#fff;width:26px;height:26px;border-radius:13px;display:grid;place-items:center;border:2px solid #fff;font-size:13px;">' + icEmoji + '</div>',
              iconSize: [26, 26], iconAnchor: [13, 13]
            })
          }).addTo(incidentGroup).bindPopup("<b>" + icEmoji + " " + (inc.title || "Road Incident") + "</b>");
        });
      }

      if (Array.isArray(d.trail) && d.trail.length > 1) {
        if (!trailLine) {
          trailLine = L.polyline(d.trail, { color: "#10b981", weight: 4, opacity: 0.9 }).addTo(map);
        } else {
          trailLine.setLatLngs(d.trail);
        }
      }

      if (!fittedOnce) {
        const boundsPts = [];
        if (cur) boundsPts.push([cur.latitude, cur.longitude]);
        if (dest) boundsPts.push([dest.latitude, dest.longitude]);
        if (boundsPts.length >= 2) {
          map.fitBounds(boundsPts, { padding: [50, 50] });
          fittedOnce = true;
        } else if (cur) {
          map.setView([cur.latitude, cur.longitude], 14);
          fittedOnce = true;
        }
      }
    }

    async function fetchState() {
      try {
        const res = await fetch("/trips/shadow/" + encodeURIComponent(TOKEN) + "?_t=" + Date.now());
        const data = await res.json();
        applyState(data);
      } catch (err) {
        console.warn("Shadow poll warning:", err);
      }
    }

    fetchState();
    setInterval(fetchState, 4000);

    try {
      const socket = io();
      socket.emit("join:shadow", { token: TOKEN });
      socket.on("shadow:update", () => fetchState());
    } catch (_) {}
  </script>
</body>
</html>`;
}

module.exports = {
  encryptShadowPayload,
  decryptShadowPayload,
  getShadowState,
  renderPublicShadowHtml,
  resolvePlaceCoords,
};

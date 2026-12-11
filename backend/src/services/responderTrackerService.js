const { haversineMeters } = require("./trafficService");

// Active live patrol unit positions keyed by incidentId
const responderPositions = new Map();

const KNOWN_STATION_COORDS = {
  udyambag: { latitude: 15.81498, longitude: 74.49122 },
  tilakwadi: { latitude: 15.835939, longitude: 74.501521 },
  rural: { latitude: 15.832656, longitude: 74.512293 },
  shahpur: { latitude: 15.838159, longitude: 74.517876 },
  camp: { latitude: 15.854834, longitude: 74.504201 },
  market: { latitude: 15.86243, longitude: 74.51973 },
};

function guessInitialPatrolCoords(stationName = "", touristLoc = null) {
  const sLower = String(stationName || "").toLowerCase();
  for (const [k, c] of Object.entries(KNOWN_STATION_COORDS)) {
    if (sLower.includes(k)) return { ...c };
  }
  const tLat = Number(touristLoc?.latitude);
  const tLng = Number(touristLoc?.longitude);
  if (Number.isFinite(tLat) && Number.isFinite(tLng)) {
    // ~900m offset so patrol approach & ETA countdown are clearly trackable until live GPS arrives
    return { latitude: tLat + 0.0062, longitude: tLng + 0.0054 };
  }
  return { latitude: 15.81498, longitude: 74.49122 };
}

function buildTrackerPayload(incident, pos) {
  const touristId = String(incident.tourist?._id || incident.tourist);
  const tLat = Number(incident.location?.latitude);
  const tLng = Number(incident.location?.longitude);
  const oLat = Number(pos.latitude);
  const oLng = Number(pos.longitude);

  let distanceMeters = 650;
  if (Number.isFinite(tLat) && Number.isFinite(tLng) && Number.isFinite(oLat) && Number.isFinite(oLng)) {
    distanceMeters = Math.round(haversineMeters(oLat, oLng, tLat, tLng));
  }

  // ~35 km/h patrol response speed (~9.7 m/s)
  const arrived = distanceMeters <= 60 || pos.arrived === true;
  const etaMinutes = arrived ? 0 : Math.max(1, Math.round(distanceMeters / 580));

  return {
    active: true,
    incidentId: String(incident._id),
    incidentRef: incident.incidentRef,
    touristId,
    status: arrived ? "arrived" : incident.status || "assigned",
    arrived,
    officer: {
      id: pos.officerId || null,
      name: pos.officerName || incident.assignedName || "Police Patrol",
      badge: pos.badge || "PCR-112",
      station: pos.station || "Nearest Police Station",
      phone: pos.phone || "112",
    },
    responderLocation: {
      latitude: oLat,
      longitude: oLng,
    },
    touristLocation:
      Number.isFinite(tLat) && Number.isFinite(tLng) ? { latitude: tLat, longitude: tLng } : null,
    distanceMeters,
    etaMinutes,
    updatedAt: new Date().toISOString(),
  };
}

function initDispatchForIncident(io, incident, officerDoc = null) {
  if (!incident) return null;
  const firstAssigned = Array.isArray(incident.assignedPolice) ? incident.assignedPolice[0] : null;
  const station = officerDoc?.policeStation || firstAssigned?.station || "Udyambag Police Station";
  const initialCoords = guessInitialPatrolCoords(station, incident.location);

  const state = {
    officerId: String(officerDoc?._id || firstAssigned?.officer || incident.assignedTo || ""),
    officerName: officerDoc?.name || firstAssigned?.name || incident.assignedName || "Patrol Unit",
    badge: officerDoc?.policeBadge || firstAssigned?.badge || "PCR",
    station,
    phone: officerDoc?.phone || firstAssigned?.phone || "112",
    latitude: initialCoords.latitude,
    longitude: initialCoords.longitude,
    arrived: firstAssigned?.status === "arrived",
  };
  responderPositions.set(String(incident._id), state);

  const payload = buildTrackerPayload(incident, state);
  if (io) {
    io.to(`user:${payload.touristId}`).emit("responder:location", payload);
    io.to("admins").emit("responder:location", payload);
  }
  return payload;
}

function updateOfficerPosition(io, incident, lat, lng, officerMeta = {}) {
  if (!incident || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return null;
  const existing = responderPositions.get(String(incident._id)) || {};
  const state = {
    officerId: officerMeta.officerId || existing.officerId || "",
    officerName: officerMeta.officerName || existing.officerName || incident.assignedName || "Patrol Unit",
    badge: officerMeta.badge || existing.badge || "PCR",
    station: officerMeta.station || existing.station || "Police Station",
    phone: officerMeta.phone || existing.phone || "112",
    latitude: Number(lat),
    longitude: Number(lng),
    arrived: Boolean(officerMeta.arrived),
  };
  responderPositions.set(String(incident._id), state);

  const payload = buildTrackerPayload(incident, state);
  if (io) {
    io.to(`user:${payload.touristId}`).emit("responder:location", payload);
    io.to("admins").emit("responder:location", payload);
  }
  return payload;
}

function stepApproachTowardTourist(io, incident) {
  if (!incident) return null;
  const id = String(incident._id);
  let state = responderPositions.get(id);
  if (!state) {
    const first = Array.isArray(incident.assignedPolice) ? incident.assignedPolice[0] : null;
    const init = guessInitialPatrolCoords(first?.station || "", incident.location);
    state = {
      officerId: String(first?.officer || incident.assignedTo || ""),
      officerName: first?.name || incident.assignedName || "Patrol Unit",
      badge: first?.badge || "PCR",
      station: first?.station || "Police Station",
      phone: first?.phone || "112",
      latitude: init.latitude,
      longitude: init.longitude,
      arrived: false,
    };
  }

  const tLat = Number(incident.location?.latitude);
  const tLng = Number(incident.location?.longitude);
  if (Number.isFinite(tLat) && Number.isFinite(tLng)) {
    const dist = haversineMeters(state.latitude, state.longitude, tLat, tLng);
    if (dist <= 90) {
      state.latitude = tLat + 0.00025;
      state.longitude = tLng + 0.00025;
      state.arrived = true;
    } else {
      // Advance 38% closer per step along road corridor
      state.latitude = state.latitude + (tLat - state.latitude) * 0.38;
      state.longitude = state.longitude + (tLng - state.longitude) * 0.38;
      state.arrived = haversineMeters(state.latitude, state.longitude, tLat, tLng) <= 70;
    }
  }
  responderPositions.set(id, state);
  const payload = buildTrackerPayload(incident, state);
  if (io) {
    io.to(`user:${payload.touristId}`).emit("responder:location", payload);
    io.to("admins").emit("responder:location", payload);
  }
  return payload;
}

function getTrackerForIncident(incident) {
  if (!incident) return null;
  let state = responderPositions.get(String(incident._id));
  if (!state) {
    const first = Array.isArray(incident.assignedPolice) ? incident.assignedPolice[0] : null;
    if (!first && !incident.assignedTo) return null;
    const init = guessInitialPatrolCoords(first?.station || "", incident.location);
    state = {
      officerId: String(first?.officer || incident.assignedTo || ""),
      officerName: first?.name || incident.assignedName || "Patrol Unit",
      badge: first?.badge || "PCR",
      station: first?.station || "Police Station",
      phone: first?.phone || "112",
      latitude: init.latitude,
      longitude: init.longitude,
      arrived: first?.status === "arrived",
    };
    responderPositions.set(String(incident._id), state);
  }
  return buildTrackerPayload(incident, state);
}

function clearTracker(incidentId) {
  responderPositions.delete(String(incidentId));
}

module.exports = {
  initDispatchForIncident,
  updateOfficerPosition,
  stepApproachTowardTourist,
  getTrackerForIncident,
  clearTracker,
};

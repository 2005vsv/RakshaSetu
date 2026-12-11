import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import { MapContainer, TileLayer, Marker, Popup, Polyline, CircleMarker, useMap } from "react-leaflet";
import L from "leaflet";
import { io } from "socket.io-client";
import { getBackendBaseUrl, nodeApi } from "../services/api";
import markerIconPng from "../marker-icon.png";

const destIcon = new L.Icon({
  iconUrl: markerIconPng,
  iconSize: [28, 28],
  iconAnchor: [14, 28],
  popupAnchor: [0, -24],
});

function vehicleEmoji(mode) {
  const m = String(mode || "").toLowerCase();
  if (m === "bus") return "🚌";
  if (m === "train") return "🚆";
  if (m === "flight") return "✈️";
  if (m === "trekking") return "🚶";
  return "🚗";
}

function createVehicleIcon(mode) {
  const emoji = vehicleEmoji(mode);
  return L.divIcon({
    className: "guardian-vehicle-icon",
    html: `<div style="width:42px;height:42px;border-radius:50%;background:#0284c7;border:3px solid #fff;box-shadow:0 0 18px rgba(56,189,248,0.85);display:flex;align-items:center;justify-content:center;font-size:20px;">${emoji}</div>`,
    iconSize: [42, 42],
    iconAnchor: [21, 21],
  });
}

function AutoFitBounds({ currentLocation, destCoords }) {
  const map = useMap();
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (done) return;
    if (currentLocation && destCoords) {
      map.fitBounds(
        [
          [currentLocation.latitude, currentLocation.longitude],
          [destCoords.latitude, destCoords.longitude],
        ],
        { padding: [50, 50] }
      );
      setDone(true);
    } else if (currentLocation) {
      map.setView([currentLocation.latitude, currentLocation.longitude], 14);
      setDone(true);
    }
  }, [map, currentLocation, destCoords, done]);

  return null;
}

export default function GuardianShadowPage() {
  const { token } = useParams();
  const [state, setState] = useState(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const loadShadow = useCallback(async () => {
    if (!token) return;
    try {
      const res = await nodeApi.get(`/trips/shadow/${encodeURIComponent(token)}?_t=${Date.now()}`);
      setState(res.data);
      setError("");
    } catch (err) {
      const msg = err.response?.data?.error || "This Guardian Angel live link is unavailable or expired.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    loadShadow();
    const timer = setInterval(loadShadow, 4000);
    const socket = io(getBackendBaseUrl(), { transports: ["websocket", "polling"] });
    socket.on("connect", () => {
      socket.emit("join:shadow", { token });
    });
    socket.on("shadow:update", () => loadShadow());
    return () => {
      clearInterval(timer);
      socket.disconnect();
    };
  }, [loadShadow, token]);

  const mode = state?.trip?.modeOfTravel || "car";
  const vehicleIcon = useMemo(() => createVehicleIcon(mode), [mode]);

  if (loading && !state && !error) {
    return (
      <div style={{ minHeight: "100vh", background: "#070d19", color: "#f8fafc", display: "grid", placeItems: "center" }}>
        <p>Connecting to Guardian Angel encrypted stream…</p>
      </div>
    );
  }

  if (error || !state?.valid) {
    return (
      <div style={{ minHeight: "100vh", background: "#070d19", color: "#f8fafc", display: "grid", placeItems: "center", padding: 20 }}>
        <div style={{ maxWidth: 460, textAlign: "center", background: "#0f172a", padding: 28, borderRadius: 16, border: "1px solid rgba(148,163,184,0.2)" }}>
          <div style={{ fontSize: 40, marginBottom: 8 }}>🔒</div>
          <h2 style={{ marginBottom: 8 }}>Live Tracking Link Unavailable</h2>
          <p style={{ color: "#94a3b8", lineHeight: 1.5 }}>{error || "Link expired or invalid."}</p>
        </div>
      </div>
    );
  }

  const cur = state.currentLocation;
  const dest = state.trip?.destCoords;
  const start = state.trip?.startCoords;
  const sc = state.safetyCorridor || {};
  const bat = state.battery || {};
  const eta = state.eta;
  const center = cur
    ? [cur.latitude, cur.longitude]
    : dest
    ? [dest.latitude, dest.longitude]
    : [15.8497, 74.4977];

  return (
    <div style={{ minHeight: "100vh", background: "#070d19", color: "#f8fafc", display: "flex", flexDirection: "column" }}>
      <header style={{ padding: "14px 18px", background: "#0a1120", borderBottom: "1px solid rgba(148,163,184,0.18)", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h1 style={{ fontSize: "1.05rem", fontWeight: 800, margin: 0 }}>🛡️ Guardian Angel • Live Trip Shadow</h1>
          <p style={{ fontSize: "0.8rem", color: "#94a3b8", margin: "2px 0 0" }}>
            {state.trip.startPoint} ➔ {state.trip.destination}
          </p>
        </div>
        <span style={{ padding: "6px 12px", borderRadius: 999, background: "rgba(16,185,129,0.14)", border: "1px solid rgba(16,185,129,0.35)", color: "#6ee7b7", fontSize: "0.76rem", fontWeight: 700 }}>
          🔒 Encrypted No-App Family View
        </span>
      </header>

      <main style={{ width: "100%", maxWidth: 1120, margin: "0 auto", padding: 16, display: "grid", gap: 14 }}>
        {Array.isArray(state.activeAlerts) && state.activeAlerts.length > 0 && (
          <div style={{ padding: "12px 16px", borderRadius: 12, background: "rgba(239,68,68,0.16)", border: "1px solid rgba(239,68,68,0.45)", color: "#fecaca", fontWeight: 700 }}>
            ⚠️ Recent Traveler Alert: {state.activeAlerts[0].message}
          </div>
        )}

        <section style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 12 }}>
          <div style={{ background: "#0f172a", border: "1px solid rgba(148,163,184,0.18)", borderRadius: 14, padding: 14 }}>
            <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 700, textTransform: "uppercase" }}>Traveler & Vehicle</div>
            <div style={{ fontSize: "1.15rem", fontWeight: 800, marginTop: 4 }}>{vehicleEmoji(mode)} {state.tourist?.name}</div>
            <div style={{ fontSize: "0.78rem", color: "#94a3b8", marginTop: 4 }}>Mode: {String(mode).toUpperCase()} • {String(state.trip.status).toUpperCase()}</div>
          </div>

          <div style={{ background: "#0f172a", border: "1px solid rgba(148,163,184,0.18)", borderRadius: 14, padding: 14 }}>
            <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 700, textTransform: "uppercase" }}>Safety Corridor Status</div>
            <div style={{ fontSize: "0.92rem", fontWeight: 800, marginTop: 6, color: sc.color || "#10b981" }}>🛡️ {sc.label || "Green / Safe Corridor"}</div>
            <div style={{ fontSize: "0.78rem", color: "#94a3b8", marginTop: 4 }}>{sc.details}</div>
          </div>

          <div style={{ background: "#0f172a", border: "1px solid rgba(148,163,184,0.18)", borderRadius: 14, padding: 14 }}>
            <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 700, textTransform: "uppercase" }}>Live Phone Battery</div>
            <div style={{ fontSize: "1.15rem", fontWeight: 800, marginTop: 4, color: bat.percent != null && bat.percent <= 10 ? "#f87171" : "#34d399" }}>
              {bat.percent != null ? `${bat.percent <= 15 ? "🪫" : "🔋"} ${bat.percent}%${bat.isCharging ? " ⚡" : ""}` : "Syncing…"}
            </div>
            <div style={{ fontSize: "0.78rem", color: "#94a3b8", marginTop: 4 }}>
              {bat.isCharging ? "Charging" : "Live device battery telemetry"}
            </div>
          </div>

          <div style={{ background: "#0f172a", border: "1px solid rgba(148,163,184,0.18)", borderRadius: 14, padding: 14 }}>
            <div style={{ fontSize: 11, color: "#94a3b8", fontWeight: 700, textTransform: "uppercase" }}>Estimated Arrival (ETA)</div>
            <div style={{ fontSize: "1.1rem", fontWeight: 800, marginTop: 4 }}>
              {eta ? (eta.arrived ? "🏁 Arrived" : `~${eta.etaLabel} (${eta.arrivalTimeLabel})`) : "Awaiting GPS"}
            </div>
            <div style={{ fontSize: "0.78rem", color: "#94a3b8", marginTop: 4 }}>
              {eta ? `${eta.distanceRemainingKm} km remaining • ${state.speedKmh || 0} km/h` : `To ${state.trip.destination}`}
            </div>
          </div>
        </section>

        <section style={{ background: "#0f172a", border: "1px solid rgba(148,163,184,0.18)", borderRadius: 16, overflow: "hidden" }}>
          <div style={{ height: 430 }}>
            <MapContainer center={center} zoom={13} style={{ width: "100%", height: "100%" }}>
              <TileLayer
                url="https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}"
                subdomains={["0", "1", "2", "3"]}
                maxZoom={21}
                attribution="&copy; Google Maps"
              />
              <AutoFitBounds currentLocation={cur} destCoords={dest} />
              {cur && (
                <Marker position={[cur.latitude, cur.longitude]} icon={vehicleIcon}>
                  <Popup>
                    <b>{state.tourist?.name}</b>
                    <br />
                    {sc.label}
                    <br />
                    Speed: {state.speedKmh || 0} km/h
                  </Popup>
                </Marker>
              )}
              {dest && (
                <Marker position={[dest.latitude, dest.longitude]} icon={destIcon}>
                  <Popup>🏁 Destination: {state.trip.destination}</Popup>
                </Marker>
              )}
              {start && (
                <CircleMarker center={[start.latitude, start.longitude]} radius={7} pathOptions={{ color: "#a855f7", fillColor: "#a855f7", fillOpacity: 0.9 }}>
                  <Popup>Origin: {state.trip.startPoint}</Popup>
                </CircleMarker>
              )}
              {eta?.routePoints?.length > 1 && (
                <Polyline positions={eta.routePoints} pathOptions={{ color: "#38bdf8", weight: 4, opacity: 0.72, dashArray: "8 6" }} />
              )}
              {Array.isArray(state.trail) && state.trail.length > 1 && (
                <Polyline positions={state.trail} pathOptions={{ color: "#10b981", weight: 4, opacity: 0.9 }} />
              )}
            </MapContainer>
          </div>
        </section>
      </main>
    </div>
  );
}

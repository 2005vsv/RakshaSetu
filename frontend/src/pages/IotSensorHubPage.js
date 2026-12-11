import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AdminLayout from "../components/AdminLayout";
import {
  MapContainer,
  TileLayer,
  LayersControl,
  Polygon,
  CircleMarker,
  Marker,
  Popup,
  useMap,
  useMapEvents,
} from "react-leaflet";
import "leaflet/dist/leaflet.css";
import L from "leaflet";
import markerIconPng from "../marker-icon.png";
import { nodeApi } from "../services/api";
import { connectRealtime } from "../services/realtime";

const touristPinIcon = new L.Icon({
  iconUrl: markerIconPng,
  iconSize: [32, 32],
  iconAnchor: [16, 32],
  popupAnchor: [0, -28],
});

const METRICS_CONFIG = [
  {
    key: "temperatureC",
    label: "Temperature",
    unit: "°C",
    min: 15,
    max: 110,
    step: 0.5,
    defaultThreshold: 58,
    color: "#ea580c",
    icon: "🌡️",
    disasterHint: "Fire Hazard >= 58°C",
  },
  {
    key: "smokePpm",
    label: "Smoke Density",
    unit: "PPM",
    min: 0,
    max: 800,
    step: 5,
    defaultThreshold: 300,
    color: "#b91c1c",
    icon: "💨",
    disasterHint: "Fire / Toxic Smoke >= 300 PPM",
  },
  {
    key: "waterLevelCm",
    label: "Water Level",
    unit: "cm",
    min: 0,
    max: 300,
    step: 2,
    defaultThreshold: 120,
    color: "#0284c7",
    icon: "🌊",
    disasterHint: "Flash Flood >= 120 cm",
  },
  {
    key: "seismicG",
    label: "Seismic Vibration",
    unit: "g",
    min: 0,
    max: 10,
    step: 0.1,
    defaultThreshold: 4.5,
    color: "#7c3aed",
    icon: "⛰️",
    disasterHint: "Landslide / Tremor >= 4.5 g",
  },
];

function extractPolygonRings(geometry) {
  if (!geometry) return [];
  const geo =
    typeof geometry === "string"
      ? (() => {
          try {
            return JSON.parse(geometry);
          } catch {
            return null;
          }
        })()
      : geometry;
  if (!geo || !geo.coordinates) return [];
  if (geo.type === "Polygon") {
    return geo.coordinates.map((ring) => ring.map(([lng, lat]) => [lat, lng]));
  }
  if (geo.type === "MultiPolygon") {
    return geo.coordinates.flatMap((poly) =>
      poly.map((ring) => ring.map(([lng, lat]) => [lat, lng]))
    );
  }
  return [];
}

function MapClickHandler({ enabled, onPickLocation }) {
  useMapEvents({
    click(e) {
      if (enabled && onPickLocation) {
        onPickLocation(e.latlng.lat, e.latlng.lng);
      }
    },
  });
  return null;
}

function MapViewUpdater({ center, zoom }) {
  const map = useMap();
  useEffect(() => {
    if (center && Number.isFinite(center[0]) && Number.isFinite(center[1])) {
      map.setView(center, zoom, { animate: true });
    }
  }, [map, center[0], center[1], zoom]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export default function IotSensorHubPage() {
  const [sensors, setSensors] = useState([]);
  const [tourists, setTourists] = useState([]);
  const [zones, setZones] = useState([]);
  const [selectedNodeId, setSelectedNodeId] = useState("");
  const [selectedTouristId, setSelectedTouristId] = useState("");
  const [draftReadings, setDraftReadings] = useState({
    temperatureC: 28.5,
    smokePpm: 22,
    waterLevelCm: 8,
    seismicG: 0.2,
  });
  const [radiusMeters, setRadiusMeters] = useState(650);
  const [mapClickPlacement, setMapClickPlacement] = useState(true);
  const [targetedUserOnly, setTargetedUserOnly] = useState(true);
  const [autoStreaming, setAutoStreaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState(null);
  const [eventLog, setEventLog] = useState([]);

  const streamTimerRef = useRef(null);

  const pushLog = useCallback((text, tone = "info") => {
    setEventLog((prev) => [
      { id: `${Date.now()}-${Math.random()}`, time: new Date().toLocaleTimeString(), text, tone },
      ...prev.slice(0, 24),
    ]);
  }, []);

  const loadHubData = useCallback(async () => {
    try {
      const [iotRes, zonesRes] = await Promise.all([
        nodeApi.get("/iot/nodes"),
        nodeApi.get("/zones", { params: { only_active: true } }),
      ]);

      const fetchedSensors = Array.isArray(iotRes.data?.sensors) ? iotRes.data.sensors : [];
      const fetchedTourists = Array.isArray(iotRes.data?.tourists) ? iotRes.data.tourists : [];
      const fetchedZones = Array.isArray(zonesRes.data?.zones) ? zonesRes.data.zones : [];

      setSensors(fetchedSensors);
      setTourists(fetchedTourists);
      setZones(fetchedZones);

      if (fetchedSensors.length > 0) {
        setSelectedNodeId((prev) => {
          const found = fetchedSensors.find((s) => s.nodeId === prev);
          return found ? prev : fetchedSensors[0].nodeId;
        });
      }
      if (fetchedTourists.length > 0) {
        setSelectedTouristId((prev) => prev || fetchedTourists[0]._id);
      }
    } catch (err) {
      setBanner({ type: "error", text: "Failed to load IoT Sensor Hub data." });
    }
  }, []);

  const selectedSensor = useMemo(
    () => sensors.find((s) => s.nodeId === selectedNodeId) || sensors[0] || null,
    [sensors, selectedNodeId]
  );

  // Sync slider drafts when switching sensor nodes
  useEffect(() => {
    if (selectedSensor?.readings) {
      setDraftReadings({
        temperatureC: Number(selectedSensor.readings.temperatureC ?? 28),
        smokePpm: Number(selectedSensor.readings.smokePpm ?? 22),
        waterLevelCm: Number(selectedSensor.readings.waterLevelCm ?? 8),
        seismicG: Number(selectedSensor.readings.seismicG ?? 0.2),
      });
      setRadiusMeters(Number(selectedSensor.hazardRadiusMeters ?? 650));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSensor?.nodeId]);

  useEffect(() => {
    loadHubData();
    const socket = connectRealtime();

    socket.on("iot:telemetry", ({ sensor }) => {
      if (!sensor) return;
      setSensors((prev) =>
        prev.map((item) => (item.nodeId === sensor.nodeId ? { ...item, ...sensor } : item))
      );
    });

    socket.on("iot:disaster", (payload) => {
      if (!payload) return;
      pushLog(
        `${payload.title} at ${payload.nodeId}. Auto Risk Zone created (${payload.radiusMeters}m). Alert pushed to Tourist Mobile App. [Police SOS & Emergency SMS: Standby]`,
        "danger"
      );
      loadHubData();
    });

    socket.on("iot:resolved", ({ nodeId }) => {
      pushLog(`Sensor ${nodeId} normalized. Auto Risk Zone cleared.`, "success");
      loadHubData();
    });

    socket.on("geofence:created", loadHubData);
    socket.on("geofence:deactivated", loadHubData);
    socket.on("location:update", loadHubData);

    return () => socket.disconnect();
  }, [loadHubData, pushLog]);

  // Ambient live stream heartbeat generator
  useEffect(() => {
    if (!autoStreaming || !selectedSensor) {
      if (streamTimerRef.current) clearInterval(streamTimerRef.current);
      return;
    }

    streamTimerRef.current = setInterval(async () => {
      // Gently jitter ambient telemetry unless sensor is in critical simulation
      if (selectedSensor.status === "critical") return;
      const jittered = {
        temperatureC: Number((27.5 + Math.random() * 2.4).toFixed(1)),
        smokePpm: Math.round(18 + Math.random() * 14),
        waterLevelCm: Math.round(7 + Math.random() * 6),
        seismicG: Number((0.1 + Math.random() * 0.25).toFixed(2)),
      };
      setDraftReadings(jittered);
      try {
        await nodeApi.post("/iot/telemetry", {
          nodeId: selectedSensor.nodeId,
          readings: jittered,
        });
      } catch (_) {}
    }, 2800);

    return () => {
      if (streamTimerRef.current) clearInterval(streamTimerRef.current);
    };
  }, [autoStreaming, selectedSensor]);

  const sendLiveTelemetry = async (customReadings = draftReadings) => {
    if (!selectedSensor) return;
    setBusy(true);
    setBanner(null);
    try {
      const { data } = await nodeApi.post("/iot/telemetry", {
        nodeId: selectedSensor.nodeId,
        readings: customReadings,
        hazardRadiusMeters: radiusMeters,
        targetTouristId: targetedUserOnly ? selectedTouristId || null : null,
      });

      if (data.assessment?.status === "critical") {
        setBanner({
          type: "error",
          text: `${data.assessment.title} triggered! Auto Risk Zone polygon & mobile phone alert dispatched. (Police SOS & Contact SMS kept off as requested)`,
        });
      } else {
        setBanner({
          type: "success",
          text: `Telemetry synced for ${selectedSensor.nodeId} (${data.assessment?.status?.toUpperCase()}).`,
        });
      }
      await loadHubData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err.response?.data?.error || "Failed to send telemetry stream.",
      });
    } finally {
      setBusy(false);
    }
  };

  const triggerScenario = async (scenario) => {
    if (!selectedSensor) return;
    setBusy(true);
    setBanner(null);
    try {
      const targetRadius = String(selectedSensor.nodeId || "").startsWith("IOT-CAMPUS-")
        ? 20
        : radiusMeters;
      const { data } = await nodeApi.post(
        `/iot/nodes/${encodeURIComponent(selectedSensor.nodeId)}/simulate`,
        {
          scenario,
          hazardRadiusMeters: targetRadius,
          targetTouristId: targetedUserOnly ? selectedTouristId || null : null,
        }
      );
      if (data.sensor?.readings) {
        setDraftReadings(data.sensor.readings);
      }
      if (scenario === "normal") {
        // Also ensure node reset endpoint cleans up completely
        await nodeApi.post(`/iot/nodes/${encodeURIComponent(selectedSensor.nodeId)}/reset`).catch(() => {});
        setBanner({
          type: "success",
          text: `${selectedSensor.name} (${selectedSensor.nodeId}) returned to safe levels and auto risk zone cleared.`,
        });
      } else {
        setBanner({
          type: "error",
          text: `${data.assessment?.title || scenario.toUpperCase()} active at ${selectedSensor.name}! Risk Zone polygon created and pushed live to mobile app. (Police SOS & Emergency SMS skipped)`,
        });
      }
      await loadHubData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err.response?.data?.error || "Simulation failed.",
      });
    } finally {
      setBusy(false);
    }
  };

  const placeSensorOnTourist = async () => {
    if (!selectedSensor || !selectedTouristId) return;
    setBusy(true);
    setBanner(null);
    try {
      const { data } = await nodeApi.post(
        `/iot/nodes/${encodeURIComponent(selectedSensor.nodeId)}/sync-tourist`,
        { touristId: selectedTouristId }
      );
      const loc = data.sensor?.location;
      setBanner({
        type: "success",
        text: `Anchored ${selectedSensor.nodeId} directly on ${data.sensor?.linkedTouristName}'s live GPS (${loc?.latitude?.toFixed(4)}, ${loc?.longitude?.toFixed(4)}).`,
      });
      pushLog(
        `Positioned ${selectedSensor.nodeId} on ${data.sensor?.linkedTouristName}'s live location.`,
        "info"
      );
      await loadHubData();
    } catch (err) {
      setBanner({
        type: "error",
        text: err.response?.data?.error || "Could not anchor sensor on tourist GPS.",
      });
    } finally {
      setBusy(false);
    }
  };

  const moveSensorToMapPoint = async (lat, lng) => {
    if (!selectedSensor) return;
    try {
      await nodeApi.post(
        `/iot/nodes/${encodeURIComponent(selectedSensor.nodeId)}/sync-tourist`,
        {
          latitude: lat,
          longitude: lng,
          address: `Route Coordinate (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
        }
      );
      setBanner({
        type: "success",
        text: `Moved ${selectedSensor.nodeId} to (${lat.toFixed(4)}, ${lng.toFixed(4)}). Trigger a threshold breach to place a Risk Zone here!`,
      });
      await loadHubData();
    } catch (_) {}
  };

  const resetAllSensors = async () => {
    setBusy(true);
    try {
      await nodeApi.post("/iot/reset-all");
      setBanner({
        type: "success",
        text: "All IoT nodes restored to ambient baseline and all automated disaster risk zones cleared.",
      });
      await loadHubData();
    } catch (err) {
      setBanner({ type: "error", text: "Failed to reset sensors." });
    } finally {
      setBusy(false);
    }
  };

  const criticalCount = sensors.filter((s) => s.status === "critical").length;
  const activeAutoZones = zones.filter((z) =>
    String(z.description || "").includes("[AUTO-IOT-SENSOR]")
  ).length;
  const mapCenter = selectedSensor?.location
    ? [selectedSensor.location.latitude, selectedSensor.location.longitude]
    : [15.8497, 74.4977];

  return (
    <AdminLayout>
      <main className="ops-page">
        <header className="ops-heading">
          <div>
            <p className="ops-kicker">VIRTUAL IOT TELEMETRY HUB & DISASTER SIMULATOR</p>
            <h1>Real-Time IoT Sensor Hub</h1>
            <p>
              Stream Temperature, Smoke PPM, Water Level, and Seismic Vibration at any tourist’s
              live route location. Threshold breaches automatically generate Risk Zones and alert
              mobile phones without manual polygons.
            </p>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button
              className={`ops-button ${autoStreaming ? "" : "subtle"}`}
              onClick={() => setAutoStreaming((v) => !v)}
            >
              {autoStreaming ? "🟢 Live Stream: ON" : "▶ Start Ambient Live Stream"}
            </button>
            <button className="ops-button subtle" onClick={resetAllSensors} disabled={busy}>
              💧 Reset All to Safe
            </button>
          </div>
        </header>

        <div
          className="ops-banner"
          style={{
            background: "#fffbeb",
            color: "#92400e",
            border: "1px solid #fde68a",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 8,
          }}
        >
          <span>
            <b>⏸️ Phase 1 Safety Policy Active:</b> Threshold breaches automatically generate GeoJSON
            Risk Zones and push alerts directly to Tourist Mobile Apps.{" "}
            <b>Automatic Police SOS & Emergency Contact SMS are paused/disabled</b> for now as
            requested.
          </span>
          <span className="ops-pill medium">SOS & SMS: Standby</span>
        </div>

        {banner && (
          <div className={`ops-banner ${banner.type === "error" ? "error" : "success"}`}>
            {banner.text}
          </div>
        )}

        {criticalCount > 0 && (
          <div
            className="ops-card"
            style={{
              padding: "12px 16px",
              borderColor: "#fecaca",
              background: "#fef2f2",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <b style={{ color: "#991b1b", fontSize: 12 }}>🚨 Currently Triggered Sensors:</b>
              {sensors
                .filter((s) => s.status === "critical")
                .map((s) => (
                  <button
                    key={s.nodeId}
                    className="ops-button"
                    style={{
                      background: s.nodeId === selectedSensor?.nodeId ? "#dc2626" : "#b91c1c",
                      padding: "5px 10px",
                      fontSize: 11,
                    }}
                    onClick={() => setSelectedNodeId(s.nodeId)}
                  >
                    {s.name} ({s.activeDisasterType?.toUpperCase()})
                  </button>
                ))}
            </div>
            <button
              className="ops-button subtle"
              onClick={resetAllSensors}
              disabled={busy}
              style={{ fontSize: 11 }}
            >
              💧 Clear All Active Disasters
            </button>
          </div>
        )}

        <section className="ops-stats">
          <article>
            <span>Deployed IoT Sensor Nodes</span>
            <b>{sensors.length}</b>
          </article>
          <article>
            <span>Active Disaster Breaches</span>
            <b style={{ color: criticalCount > 0 ? "#dc2626" : "#173d36" }}>{criticalCount}</b>
          </article>
          <article>
            <span>Auto-Created Risk Zones</span>
            <b>{activeAutoZones}</b>
          </article>
        </section>

        {/* Node Selector + Tourist Route Targeting */}
        <section className="ops-card" style={{ padding: 20 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              gap: 16,
              alignItems: "end",
            }}
          >
            <label style={{ display: "grid", gap: 6, fontSize: 12, fontWeight: 700 }}>
              Active IoT Sensor Node
              <select
                value={selectedSensor?.nodeId || ""}
                onChange={(e) => setSelectedNodeId(e.target.value)}
                style={{
                  border: "1px solid #d6e1dc",
                  borderRadius: 8,
                  padding: "10px 12px",
                  fontSize: 13,
                }}
              >
                {sensors.map((s) => (
                  <option key={s.nodeId} value={s.nodeId}>
                    {s.status === "critical" ? "🔴" : s.status === "warning" ? "🟡" : "🟢"}{" "}
                    {s.nodeId} — {s.name}
                  </option>
                ))}
              </select>
            </label>

            <label style={{ display: "grid", gap: 6, fontSize: 12, fontWeight: 700 }}>
              Target Live Tourist / Route
              <select
                value={selectedTouristId}
                onChange={(e) => setSelectedTouristId(e.target.value)}
                style={{
                  border: "1px solid #d6e1dc",
                  borderRadius: 8,
                  padding: "10px 12px",
                  fontSize: 13,
                }}
              >
                {tourists.map((t) => (
                  <option key={t._id} value={t._id}>
                    {t.name} ({t.digitalId}){" "}
                    {t.activeTrip ? `— Trip: ${t.activeTrip.destination}` : ""}{" "}
                    {t.latitude ? "📍 GPS Live" : "(No GPS yet)"}
                  </option>
                ))}
                {!tourists.length && <option value="">No registered tourists found</option>}
              </select>
            </label>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <button
                className="ops-button"
                onClick={placeSensorOnTourist}
                disabled={busy || !selectedTouristId}
              >
                📍 Snap Sensor to Tourist GPS
              </button>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12,
                  fontWeight: 700,
                  color: targetedUserOnly ? "#0f766e" : "#405b56",
                  background: targetedUserOnly ? "#ecfdf5" : "#f8fafc",
                  padding: "6px 10px",
                  borderRadius: 8,
                  border: `1px solid ${targetedUserOnly ? "#6ee7b7" : "#cbd5e1"}`,
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  checked={targetedUserOnly}
                  onChange={(e) => setTargetedUserOnly(e.target.checked)}
                />
                🎯 Targeted User Only
              </label>
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  fontSize: 12,
                  color: "#405b56",
                }}
              >
                Zone Radius:
                {String(selectedSensor?.nodeId || "").startsWith("IOT-CAMPUS-") ? (
                  <span className="ops-pill resolved" style={{ padding: "7px 10px", fontSize: 12 }}>
                    20m (Fixed Campus Radius)
                  </span>
                ) : (
                  <select
                    value={radiusMeters}
                    onChange={(e) => setRadiusMeters(Number(e.target.value))}
                    style={{
                      border: "1px solid #d6e1dc",
                      borderRadius: 8,
                      padding: "8px 10px",
                      fontSize: 12,
                    }}
                  >
                    <option value={20}>20m</option>
                    <option value={350}>350m</option>
                    <option value={650}>650m</option>
                    <option value={950}>950m</option>
                    <option value={1500}>1.5 km</option>
                  </select>
                )}
              </label>
            </div>
          </div>

          {selectedSensor && (
            <div
              style={{
                marginTop: 14,
                padding: "10px 14px",
                borderRadius: 8,
                background: "#f8faf9",
                border: "1px solid #e2ece8",
                fontSize: 12,
                color: "#3f5751",
                display: "flex",
                justifyContent: "space-between",
                flexWrap: "wrap",
                gap: 8,
              }}
            >
              <span>
                <b>Location:</b> {selectedSensor.location?.address || "Custom Coordinate"} (
                {selectedSensor.location?.latitude?.toFixed(5)},{" "}
                {selectedSensor.location?.longitude?.toFixed(5)})
                {selectedSensor.linkedTouristName
                  ? ` · Linked to: ${selectedSensor.linkedTouristName}`
                  : ""}
              </span>
              <span>
                <b>Current Node State:</b>{" "}
                <span
                  className={`ops-pill ${
                    selectedSensor.status === "critical"
                      ? "high"
                      : selectedSensor.status === "warning"
                      ? "medium"
                      : "resolved"
                  }`}
                >
                  {selectedSensor.status}
                  {selectedSensor.activeDisasterType !== "none"
                    ? ` (${selectedSensor.activeDisasterType})`
                    : ""}
                </span>
              </span>
            </div>
          )}
        </section>

        {/* Live Telemetry Gauges & Sliders + 1-Click Professor Demo Controls */}
        <section
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))",
            gap: 16,
          }}
        >
          {/* Sliders & Live Gauges */}
          <div className="ops-card" style={{ padding: 20 }}>
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 14 }}>
              <div>
                <h2 style={{ margin: "0 0 4px", fontSize: 16 }}>Live Sensor Stream Channels</h2>
                <p style={{ margin: 0, fontSize: 12, color: "#71827c" }}>
                  Drag any slider past the red threshold line or push live telemetry manually.
                </p>
              </div>
              <button
                className="ops-button"
                disabled={busy || !selectedSensor}
                onClick={() => sendLiveTelemetry(draftReadings)}
              >
                Transmit Stream
              </button>
            </div>

            <div style={{ display: "grid", gap: 16 }}>
              {METRICS_CONFIG.map((metric) => {
                const value = Number(draftReadings[metric.key] ?? 0);
                const threshold = Number(
                  selectedSensor?.thresholds?.[metric.key] ?? metric.defaultThreshold
                );
                const pct = Math.min(100, Math.max(0, (value / metric.max) * 100));
                const threshPct = Math.min(100, (threshold / metric.max) * 100);
                const breached = value >= threshold;

                return (
                  <div
                    key={metric.key}
                    style={{
                      padding: 12,
                      borderRadius: 10,
                      border: `1px solid ${breached ? "#fca5a5" : "#e5ece9"}`,
                      background: breached ? "#fef2f2" : "#ffffff",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        alignItems: "center",
                        marginBottom: 6,
                      }}
                    >
                      <span style={{ fontWeight: 700, fontSize: 13 }}>
                        {metric.icon} {metric.label}{" "}
                        <small style={{ color: "#64748b", fontWeight: 500 }}>
                          ({metric.disasterHint})
                        </small>
                      </span>
                      <span
                        style={{
                          fontWeight: 800,
                          fontSize: 14,
                          color: breached ? "#dc2626" : "#0f172a",
                        }}
                      >
                        {value} {metric.unit}
                      </span>
                    </div>

                    {/* Visual Progress Bar with Threshold Notch */}
                    <div
                      style={{
                        position: "relative",
                        height: 8,
                        background: "#e2e8f0",
                        borderRadius: 99,
                        marginBottom: 8,
                        overflow: "hidden",
                      }}
                    >
                      <div
                        style={{
                          width: `${pct}%`,
                          height: "100%",
                          background: breached ? "#dc2626" : metric.color,
                          transition: "width 0.25s ease",
                        }}
                      />
                      <div
                        title={`Threshold: ${threshold} ${metric.unit}`}
                        style={{
                          position: "absolute",
                          left: `${threshPct}%`,
                          top: 0,
                          bottom: 0,
                          width: 2,
                          background: "#0f172a",
                        }}
                      />
                    </div>

                    <input
                      type="range"
                      min={metric.min}
                      max={metric.max}
                      step={metric.step}
                      value={value}
                      onChange={(e) => {
                        const nextVal = Number(e.target.value);
                        setDraftReadings((prev) => ({ ...prev, [metric.key]: nextVal }));
                      }}
                      onMouseUp={() => sendLiveTelemetry(draftReadings)}
                      onTouchEnd={() => sendLiveTelemetry(draftReadings)}
                      style={{ width: "100%", accentColor: breached ? "#dc2626" : metric.color }}
                    />
                  </div>
                );
              })}
            </div>
          </div>

          {/* 1-Click Scenario Simulator + Live Event Pipeline */}
          <div style={{ display: "grid", gap: 16, alignContent: "start" }}>
            <div className="ops-card" style={{ padding: 20 }}>
              <h2 style={{ margin: "0 0 6px", fontSize: 16 }}>
                1-Click Disaster Simulation (Classroom Demo)
              </h2>
              <p style={{ margin: "0 0 14px", fontSize: 12, color: "#71827c" }}>
                Instantly spikes sensor telemetry past critical danger thresholds to demonstrate
                automated risk zone creation and tourist mobile phone alerts live.
              </p>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <button
                  className="ops-button"
                  style={{ background: "#dc2626", padding: "12px 14px" }}
                  disabled={busy || !selectedSensor}
                  onClick={() => triggerScenario("fire")}
                >
                  🔥 Simulate Sudden Fire Spike
                </button>
                <button
                  className="ops-button"
                  style={{ background: "#0284c7", padding: "12px 14px" }}
                  disabled={busy || !selectedSensor}
                  onClick={() => triggerScenario("flood")}
                >
                  🌊 Simulate Flash Flood Surge
                </button>
                <button
                  className="ops-button"
                  style={{ background: "#7c3aed", padding: "12px 14px" }}
                  disabled={busy || !selectedSensor}
                  onClick={() => triggerScenario("seismic")}
                >
                  ⛰️ Simulate Landslide / Tremor
                </button>
                <button
                  className="ops-button"
                  style={{ background: "#15803d", padding: "12px 14px" }}
                  disabled={busy || !selectedSensor}
                  onClick={() => triggerScenario("normal")}
                >
                  💧 Clear Disaster & Normalize
                </button>
              </div>
            </div>

            {/* Automated Pipeline Execution Feed */}
            <div className="ops-card" style={{ padding: 20 }}>
              <h2 style={{ margin: "0 0 6px", fontSize: 16 }}>Autonomous Response Pipeline Log</h2>
              <p style={{ margin: "0 0 10px", fontSize: 12, color: "#71827c" }}>
                Real-time trace of IoT threshold evaluation → Risk Zone creation → Mobile alert push.
              </p>
              <div
                style={{
                  maxHeight: 230,
                  overflowY: "auto",
                  display: "grid",
                  gap: 8,
                }}
              >
                {eventLog.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      padding: "8px 10px",
                      borderRadius: 8,
                      fontSize: 12,
                      background:
                        item.tone === "danger"
                          ? "#fef2f2"
                          : item.tone === "success"
                          ? "#ecfdf5"
                          : "#f8fafc",
                      border: `1px solid ${
                        item.tone === "danger"
                          ? "#fecaca"
                          : item.tone === "success"
                          ? "#a7f3d0"
                          : "#e2e8f0"
                      }`,
                    }}
                  >
                    <b style={{ color: "#0f172a" }}>[{item.time}]</b> {item.text}
                  </div>
                ))}
                {!eventLog.length && (
                  <div style={{ fontSize: 12, color: "#85938e", padding: "14px 4px" }}>
                    No telemetry events logged yet in this session. Trigger a simulation or slide a
                    sensor above threshold to watch the automated pipeline run.
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Interactive Live Map */}
        <section className="ops-card">
          <div className="ops-card-head">
            <div>
              <h2>Live IoT Sensor & Auto-Generated Risk Zone Map</h2>
              <p>
                Click anywhere on the map to relocate{" "}
                <b>{selectedSensor?.nodeId || "the selected sensor"}</b> onto any road or tourist
                corridor. Red circles indicate auto-generated restricted risk zones.
              </p>
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12 }}>
              <input
                type="checkbox"
                checked={mapClickPlacement}
                onChange={(e) => setMapClickPlacement(e.target.checked)}
              />
              Click map to move active IoT sensor
            </label>
          </div>
          <MapContainer
            center={mapCenter}
            zoom={String(selectedSensor?.nodeId || "").startsWith("IOT-CAMPUS-") ? 18 : 9}
            style={{ height: 460, width: "100%" }}
          >
            <LayersControl position="topright">
              <LayersControl.BaseLayer checked name="Google Street Map">
                <TileLayer
                  attribution="&copy; Google Maps"
                  url="https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}"
                  subdomains={["0", "1", "2", "3"]}
                  maxZoom={21}
                />
              </LayersControl.BaseLayer>
              <LayersControl.BaseLayer name="Google Hybrid Satellite">
                <TileLayer
                  attribution="&copy; Google Maps"
                  url="https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}"
                  subdomains={["0", "1", "2", "3"]}
                  maxZoom={21}
                />
              </LayersControl.BaseLayer>
            </LayersControl>
            <MapViewUpdater
              center={mapCenter}
              zoom={String(selectedSensor?.nodeId || "").startsWith("IOT-CAMPUS-") ? 18 : 11}
            />
            <MapClickHandler enabled={mapClickPlacement} onPickLocation={moveSensorToMapPoint} />

            {/* Auto-generated Risk Zones */}
            {zones.flatMap((zone) =>
              extractPolygonRings(zone.geometry).map((ring, idx) => {
                const color =
                  zone.zone_type === "restricted"
                    ? "#dc2626"
                    : zone.zone_type === "risky"
                    ? "#d97706"
                    : "#16a34a";
                return (
                  <Polygon
                    key={`${zone._id}-${idx}`}
                    positions={ring}
                    pathOptions={{ color, fillColor: color, fillOpacity: 0.28 }}
                  >
                    <Popup>
                      <b>{zone.name}</b>
                      <br />
                      {zone.description}
                    </Popup>
                  </Polygon>
                );
              })
            )}

            {/* IoT Sensor Nodes */}
            {sensors.map((s) => {
              const fillColor =
                s.status === "critical"
                  ? "#dc2626"
                  : s.status === "warning"
                  ? "#f59e0b"
                  : "#10b981";
              return (
                <CircleMarker
                  key={s.nodeId}
                  center={[s.location.latitude, s.location.longitude]}
                  radius={s.nodeId === selectedSensor?.nodeId ? 12 : 9}
                  pathOptions={{
                    color: s.nodeId === selectedSensor?.nodeId ? "#0f172a" : "#ffffff",
                    weight: 2,
                    fillColor,
                    fillOpacity: 0.95,
                  }}
                >
                  <Popup>
                    <b>
                      📡 {s.nodeId}: {s.name}
                    </b>
                    <br />
                    Status: {s.status.toUpperCase()}
                    <br />
                    Temp: {s.readings?.temperatureC}°C | Smoke: {s.readings?.smokePpm} PPM
                    <br />
                    Water: {s.readings?.waterLevelCm} cm | Seismic: {s.readings?.seismicG} g
                  </Popup>
                </CircleMarker>
              );
            })}

            {/* Live Tourist Positions */}
            {tourists
              .filter((t) => Number.isFinite(t.latitude) && Number.isFinite(t.longitude))
              .map((t) => (
                <Marker
                  key={t._id}
                  position={[t.latitude, t.longitude]}
                  icon={touristPinIcon}
                >
                  <Popup>
                    <b>🧳 {t.name}</b> ({t.digitalId})<br />
                    {t.activeTrip ? `Active Trip: ${t.activeTrip.destination}` : "Live GPS Active"}
                  </Popup>
                </Marker>
              ))}
          </MapContainer>
        </section>
      </main>
    </AdminLayout>
  );
}

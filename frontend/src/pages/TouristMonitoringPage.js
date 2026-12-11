import React, { useCallback, useEffect, useMemo, useState } from "react";
import AdminLayout from "../components/AdminLayout";
import MapView from "../components/MapView";
import { nodeApi } from "../services/api";
import { connectRealtime } from "../services/realtime";

export default function TouristMonitoringPage() {
  const [rows, setRows] = useState([]);
  const [query, setQuery] = useState("");
  const [freshness, setFreshness] = useState("all");
  const [tripFilter, setTripFilter] = useState("all");
  const [incidentFilter, setIncidentFilter] = useState("all");
  const [trackedTouristId, setTrackedTouristId] = useState("");
  const [autoFollowCamera, setAutoFollowCamera] = useState(true);
  const [trailPoints, setTrailPoints] = useState([]);
  const [focusTick, setFocusTick] = useState(0);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(
    () =>
      nodeApi
        .get(`/incidents/admin/locations?_t=${Date.now()}`)
        .then(({ data }) => {
          setRows(Array.isArray(data) ? data : []);
          setError("");
        })
        .catch((err) => setError(err.response?.data?.error || "Consented locations could not be loaded.")),
    []
  );

  const loadTrail = useCallback(async (userId) => {
    if (!userId) {
      setTrailPoints([]);
      return;
    }
    try {
      const { data } = await nodeApi.get(`/incidents/admin/locations/${userId}/trail`);
      if (data?.success && Array.isArray(data.points)) {
        setTrailPoints(
          data.points
            .map((p) => [Number(p.latitude), Number(p.longitude)])
            .filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng))
        );
      }
    } catch (_) {
      setTrailPoints([]);
    }
  }, []);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
      if (trackedTouristId) {
        await loadTrail(trackedTouristId);
      }
    } finally {
      setTimeout(() => setRefreshing(false), 400);
    }
  };

  useEffect(() => {
    load();
    const socket = connectRealtime();

    const handleLiveLocation = (payload) => {
      if (!payload?.userId || !Number.isFinite(Number(payload.latitude)) || !Number.isFinite(Number(payload.longitude))) {
        load();
        return;
      }

      const uid = String(payload.userId);
      const lat = Number(payload.latitude);
      const lng = Number(payload.longitude);
      const acc = payload.accuracy ?? null;
      const spd = payload.speed ?? null;
      const recAt = payload.recordedAt || new Date().toISOString();

      // Update live coordinates immediately in state without waiting for full refetch
      setRows((prev) => {
        const exists = prev.some((r) => String(r.tourist?._id) === uid);
        if (!exists) {
          load();
          return prev;
        }
        return prev.map((r) =>
          String(r.tourist?._id) !== uid
            ? r
            : {
              ...r,
              freshness: "recent",
              location: {
                ...(r.location || {}),
                latitude: lat,
                longitude: lng,
                accuracy: acc,
                speed: spd,
                recordedAt: recAt,
              },
            }
        );
      });

      if (trackedTouristId && uid === String(trackedTouristId)) {
        setTrailPoints((prev) => {
          const last = prev[prev.length - 1];
          if (
            last &&
            Math.abs(last[0] - lat) < 0.00007 &&
            Math.abs(last[1] - lng) < 0.00007
          ) {
            return prev;
          }
          return [...prev.slice(-49), [lat, lng]];
        });
        if (autoFollowCamera) {
          setFocusTick((t) => t + 1);
        }
      }
    };

    socket.on("location:update", handleLiveLocation);
    socket.on("location:sharing-stopped", load);
    socket.on("trip:updated", load);
    socket.on("incident:new", load);
    socket.on("incident:updated", load);
    socket.on("alert:new", load);

    // Periodic 5s sync fallback so Admin always mirrors latest phone coordinates even after brief reconnects
    const pollTimer = setInterval(() => {
      load();
    }, 5000);

    return () => {
      clearInterval(pollTimer);
      socket.disconnect();
    };
  }, [load, trackedTouristId, autoFollowCamera]);

  const handleSelectTrackedTourist = (userId) => {
    setTrackedTouristId(userId);
    if (userId) {
      setAutoFollowCamera(true);
      setFocusTick((t) => t + 1);
      loadTrail(userId);
    } else {
      setTrailPoints([]);
    }
  };

  const trackedRow = useMemo(
    () => rows.find((r) => String(r.tourist?._id) === String(trackedTouristId)) || null,
    [rows, trackedTouristId]
  );

  const visible = useMemo(
    () =>
      rows.filter(
        (row) =>
          (!trackedTouristId || String(row.tourist?._id) === String(trackedTouristId)) &&
          (freshness === "all" || row.freshness === freshness) &&
          (tripFilter === "all" || Boolean(row.activeTrip) === (tripFilter === "active")) &&
          (incidentFilter === "all" || Boolean(row.incidents?.length) === (incidentFilter === "open")) &&
          `${row.tourist.name} ${row.tourist.digitalId}`.toLowerCase().includes(query.toLowerCase())
      ),
    [rows, trackedTouristId, freshness, tripFilter, incidentFilter, query]
  );

  const markers = visible.flatMap((row) =>
    [
      row.location
        ? {
          _id: row.tourist._id,
          markerKind: "tourist",
          initial: String(row.tourist.name || "T").trim().slice(0, 1).toUpperCase(),
          isTracked: String(row.tourist._id) === String(trackedTouristId),
          isRecent: row.freshness === "recent",
          latitude: row.location.latitude,
          longitude: row.location.longitude,
          accuracy: row.location.accuracy,
          speed: row.location.speed,
          type: row.tourist.name,
          message: `${row.tourist.digitalId} · ${row.freshness === "recent" ? "🟢 Live GPS" : row.freshness} · Updated ${new Date(row.location.recordedAt).toLocaleTimeString()}`,
        }
        : null,
      ...(row.incidents || [])
        .filter((incident) => incident.location?.latitude != null)
        .map((incident) => ({
          _id: incident._id,
          latitude: incident.location.latitude,
          longitude: incident.location.longitude,
          type: `SOS · ${incident.incidentRef}`,
          severity: incident.severity || "high",
          message: `${row.tourist.name} · ${incident.status} · ${new Date(incident.createdAt).toLocaleString()}`,
          link: "/sos",
        })),
    ].filter(Boolean)
  );

  const focusTarget = useMemo(() => {
    if (!trackedRow?.location) return null;
    if (!autoFollowCamera && focusTick === 0) return null;
    return {
      targetId: String(trackedRow.tourist?._id || ""),
      latitude: trackedRow.location.latitude,
      longitude: trackedRow.location.longitude,
      zoom: 18,
      tick: focusTick,
    };
  }, [trackedRow, autoFollowCamera, focusTick]);

  return (
    <AdminLayout>
      <main className="ops-page">
        <div className="ops-heading">
          <div>
            <p className="ops-kicker">CONSENTED LIVE LOCATION TRACKING</p>
            <h1>Live Tourist Map</h1>
            <p>
              Select any tourist to lock onto their live GPS pin, accuracy radius, speed, and
              walking breadcrumb path in real time just like on their mobile screen.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            {trackedTouristId && (
              <button
                className="ops-button"
                onClick={() => handleSelectTrackedTourist("")}
              >
                Show All Tourists
              </button>
            )}
            <button className="ops-button subtle" onClick={handleRefresh} disabled={refreshing}>
              {refreshing ? "↻ Refreshing…" : "↻ Refresh"}
            </button>
          </div>
        </div>

        {error ? <div className="ops-banner error">{error}</div> : null}

        {/* Live Tracking Spotlight Controls */}
        <section className="ops-card" style={{ padding: 16 }}>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: 12,
              alignItems: "center",
            }}
          >
            <label style={{ display: "grid", gap: 4, fontSize: 12, fontWeight: 700 }}>
              🎯 Track Specific Tourist Live
              <select
                value={trackedTouristId}
                onChange={(e) => handleSelectTrackedTourist(e.target.value)}
                style={{
                  border: "1px solid #d6e1dc",
                  borderRadius: 8,
                  padding: "9px 11px",
                  fontSize: 13,
                }}
              >
                <option value="">All Consented Tourists (Overview)</option>
                {rows.map((r) => (
                  <option key={r.tourist._id} value={r.tourist._id}>
                    {r.freshness === "recent" ? "🟢" : r.location ? "🟡" : "⚪"} {r.tourist.name} (
                    {r.tourist.digitalId})
                  </option>
                ))}
              </select>
            </label>

            <input
              aria-label="Search tourist"
              placeholder="Search name or Tourist ID"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              style={{ border: "1px solid #d6e1dc", borderRadius: 8, padding: "9px 11px", fontSize: 12 }}
            />

            <select
              value={freshness}
              onChange={(event) => setFreshness(event.target.value)}
              style={{ border: "1px solid #d6e1dc", borderRadius: 8, padding: "9px 11px", fontSize: 12 }}
            >
              <option value="all">All location states</option>
              <option value="recent">Updated within 5 minutes (Live)</option>
              <option value="stale">Stale</option>
              <option value="unavailable">No location yet</option>
            </select>

            <select
              value={tripFilter}
              onChange={(event) => setTripFilter(event.target.value)}
              style={{ border: "1px solid #d6e1dc", borderRadius: 8, padding: "9px 11px", fontSize: 12 }}
            >
              <option value="all">All trip statuses</option>
              <option value="active">Active trip</option>
              <option value="none">No active trip</option>
            </select>

            <select
              value={incidentFilter}
              onChange={(event) => setIncidentFilter(event.target.value)}
              style={{ border: "1px solid #d6e1dc", borderRadius: 8, padding: "9px 11px", fontSize: 12 }}
            >
              <option value="all">All incident statuses</option>
              <option value="open">Open incident</option>
              <option value="none">No open incident</option>
            </select>
          </div>

          {trackedRow && (
            <div
              style={{
                marginTop: 12,
                padding: "10px 14px",
                borderRadius: 10,
                background: "#eff6ff",
                border: "1px solid #bfdbfe",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: 10,
                fontSize: 12,
                color: "#1e3a8a",
              }}
            >
              <div>
                <b>🎯 Live Tracking: {trackedRow.tourist.name}</b> ({trackedRow.tourist.digitalId})
                {trackedRow.location ? (
                  <>
                    {" · "}
                    <b>
                      {Number(trackedRow.location.latitude).toFixed(6)}° N,{" "}
                      {Number(trackedRow.location.longitude).toFixed(6)}° E
                    </b>
                    {" · "}Accuracy:{" "}
                    <b>±{Math.round(Number(trackedRow.location.accuracy) || 15)}m</b>
                    {Number.isFinite(Number(trackedRow.location.speed))
                      ? ` · Speed: ${(Number(trackedRow.location.speed) * 3.6).toFixed(1)} km/h`
                      : ""}
                    {" · "}Updated: {new Date(trackedRow.location.recordedAt).toLocaleTimeString()}
                  </>
                ) : (
                  " · Waiting for GPS signal..."
                )}
              </div>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 700, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={autoFollowCamera}
                  onChange={(e) => setAutoFollowCamera(e.target.checked)}
                />
                Auto-Follow Camera
              </label>
            </div>
          )}
        </section>

        <section className="ops-card">
          <div className="ops-card-body">
            <MapView
              center={[15.815, 74.4878]}
              markers={markers}
              focusTarget={focusTarget}
              trailPoints={trackedTouristId ? trailPoints : []}
            />
          </div>
        </section>

        <section className="ops-card">
          <div className="ops-card-head">
            <div>
              <h2>Consented Live Tourists ({visible.length})</h2>
              <p>Click “Track Live” on any tourist to follow their pulsing location icon & path in real time.</p>
            </div>
          </div>
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Tourist</th>
                  <th>Status</th>
                  <th>Coordinates</th>
                  <th>Active Trip</th>
                  <th>Last Update</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((row) => {
                  const isTrackingThis = String(row.tourist._id) === String(trackedTouristId);
                  return (
                    <tr key={row.tourist._id}>
                      <td>
                        <b>{row.tourist.name}</b>
                        <small>{row.tourist.email} · {row.tourist.digitalId}</small>
                      </td>
                      <td>
                        <span
                          className={`ops-pill ${row.freshness === "recent"
                              ? "resolved"
                              : row.freshness === "stale"
                                ? "medium"
                                : "low"
                            }`}
                        >
                          {row.freshness === "recent" ? "🟢 LIVE" : row.freshness}
                        </span>
                      </td>
                      <td>
                        {row.location ? (
                          <span>
                            {Number(row.location.latitude).toFixed(5)}° N,{" "}
                            {Number(row.location.longitude).toFixed(5)}° E
                            <small>
                              ±{Math.round(Number(row.location.accuracy) || 15)}m
                              {Number.isFinite(Number(row.location.speed))
                                ? ` · ${(Number(row.location.speed) * 3.6).toFixed(1)} km/h`
                                : ""}
                            </small>
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>{row.activeTrip ? row.activeTrip.destination : "No active trip"}</td>
                      <td>
                        {row.location
                          ? new Date(row.location.recordedAt).toLocaleString()
                          : "Waiting for GPS"}
                      </td>
                      <td>
                        {row.location ? (
                          <button
                            className={`ops-button ${isTrackingThis ? "subtle" : ""}`}
                            onClick={() =>
                              handleSelectTrackedTourist(isTrackingThis ? "" : row.tourist._id)
                            }
                          >
                            {isTrackingThis ? "Stop Tracking" : "📍 Track Live"}
                          </button>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      </main>
    </AdminLayout>
  );
}

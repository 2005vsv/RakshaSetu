import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import AdminLayout from "../components/AdminLayout";
import { MapContainer, TileLayer, LayersControl, Polygon, Popup } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { nodeApi } from "../services/api";
import { connectRealtime } from "../services/realtime";

const geoObject = (geometry) => {
  if (!geometry) return null;
  if (typeof geometry === "object") return geometry;
  try {
    return JSON.parse(geometry);
  } catch {
    return null;
  }
};

const ringsFor = (zone) => {
  const geo = geoObject(zone.geometry || zone.geojson);
  if (!geo) return [];
  if (geo.type === "Polygon") {
    return geo.coordinates.map((ring) => ring.map(([lng, lat]) => [lat, lng]));
  }
  if (geo.type === "MultiPolygon") {
    return geo.coordinates.flatMap((polygon) =>
      polygon.map((ring) => ring.map(([lng, lat]) => [lat, lng]))
    );
  }
  return [];
};

export default function GeoPage() {
  const navigate = useNavigate();
  const center = useMemo(() => [15.8497, 74.4977], []);
  const [zones, setZones] = useState([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState({
    name: "",
    description: "",
    zone_type: "restricted",
    wkt_polygon: "",
  });

  const load = useCallback(async () => {
    setError("");
    try {
      const { data } = await nodeApi.get("/zones", { params: { only_active: false } });
      setZones(Array.isArray(data?.zones) ? data.zones : []);
    } catch (e) {
      setError(e.response?.data?.error || "Could not load geofences from MongoDB.");
    }
  }, []);

  useEffect(() => {
    load();
    const socket = connectRealtime();
    socket.on("geofence:created", load);
    socket.on("zone:created", load);
    socket.on("geofence:deactivated", load);
    socket.on("geofence:deleted", load);
    socket.on("zone:deleted", load);
    return () => socket.disconnect();
  }, [load]);

  const points = zones.filter((z) => z.is_active !== false).flatMap(ringsFor).flat();
  const mapCenter = points.length ? points[0] : center;

  const create = async (event) => {
    event.preventDefault();
    setSaving(true);
    setNotice("");
    setError("");
    try {
      await nodeApi.post("/zones", { ...draft, is_active: true });
      setNotice("Zone saved in MongoDB and broadcast to live tourist maps.");
      setDraft({ name: "", description: "", zone_type: "restricted", wkt_polygon: "" });
      await load();
    } catch (e) {
      setError(
        e.response?.data?.error ||
          "Could not save geofence. Check that the WKT polygon is closed and uses longitude latitude pairs."
      );
    } finally {
      setSaving(false);
    }
  };

  const deactivate = async (zone) => {
    setError("");
    try {
      await nodeApi.delete(`/zones/${zone._id || zone.id}`);
      setNotice(`${zone.name} deactivated.`);
      await load();
    } catch (e) {
      setError(e.response?.data?.error || "Could not deactivate this zone.");
    }
  };

  return (
    <AdminLayout>
      <main className="ops-page">
        <header className="ops-heading">
          <div>
            <p className="ops-kicker">AUTOMATED GEOSPATIAL SAFETY</p>
            <h1>Dynamic Geofence Monitor</h1>
            <p>
              Risk zones are generated automatically from real-time IoT disaster sensors (Fire,
              Flood, Seismic) or created manually below using polygon coordinates.
            </p>
          </div>
          <div style={{ display: "flex", gap: 10 }}>
            <button className="ops-button" onClick={() => navigate("/iot")}>
              Open IoT Sensor Hub
            </button>
            <button className="ops-button subtle" onClick={load}>
              Refresh zones
            </button>
          </div>
        </header>

        {error && <div className="ops-banner error">{error}</div>}
        {notice && <div className="ops-banner success">{notice}</div>}

        <section className="ops-stats">
          <article>
            <span>Active boundaries</span>
            <b>{zones.filter((z) => z.is_active !== false).length}</b>
          </article>
          <article>
            <span>Restricted (Disaster / High Risk)</span>
            <b>{zones.filter((z) => z.zone_type === "restricted" && z.is_active !== false).length}</b>
          </article>
          <article>
            <span>IoT Auto-Generated</span>
            <b>
              {
                zones.filter(
                  (z) =>
                    z.is_active !== false &&
                    String(z.description || "").includes("[AUTO-IOT-SENSOR]")
                ).length
              }
            </b>
          </article>
        </section>

        <section className="ops-card">
          <div className="ops-card-head">
            <div>
              <h2>Live Automated Boundary Map</h2>
              <p>
                Restricted disaster areas appear in red, cautionary areas amber, and safe corridors
                green. Updates instantly via Socket.IO.
              </p>
            </div>
          </div>
          <MapContainer center={mapCenter} zoom={7} style={{ height: 480, width: "100%" }}>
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
            {zones
              .filter((zone) => zone.is_active !== false)
              .flatMap((zone) =>
                ringsFor(zone).map((ring, index) => {
                  const color =
                    zone.zone_type === "restricted"
                      ? "#dc3545"
                      : zone.zone_type === "risky"
                      ? "#df8a18"
                      : "#15805d";
                  return (
                    <Polygon
                      key={`${zone._id || zone.id}-${index}`}
                      positions={ring}
                      pathOptions={{ color, fillColor: color, fillOpacity: 0.25 }}
                    >
                      <Popup>
                        <b>{zone.name}</b>
                        <br />
                        Type: {zone.zone_type}
                        <br />
                        {zone.description}
                      </Popup>
                    </Polygon>
                  );
                })
              )}
          </MapContainer>
        </section>

        <section className="ops-card">
          <div className="ops-card-head">
            <div>
              <h2>Monitored Hazard & Safety Boundaries</h2>
              <p>
                Deactivation clears the active hazard polygon from tourist maps once a disaster
                subsides while preserving historical logs.
              </p>
            </div>
          </div>
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th>Zone Name</th>
                  <th>Risk Class</th>
                  <th>Source / Details</th>
                  <th>State</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {zones.map((zone) => (
                  <tr key={zone._id || zone.id}>
                    <td>
                      <b>{zone.name}</b>
                    </td>
                    <td>
                      <span
                        className={`ops-pill ${
                          zone.zone_type === "restricted"
                            ? "high"
                            : zone.zone_type === "risky"
                            ? "medium"
                            : "resolved"
                        }`}
                      >
                        {zone.zone_type}
                      </span>
                    </td>
                    <td>{zone.description || "—"}</td>
                    <td>{zone.is_active === false ? "Cleared" : "Active"}</td>
                    <td>
                      {zone.is_active === false ? (
                        "—"
                      ) : (
                        <button
                          className="ops-button subtle"
                          onClick={() => deactivate(zone)}
                        >
                          Clear / Deactivate
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {!zones.length && (
                  <tr>
                    <td colSpan="5" className="ops-empty">
                      {error
                        ? "MongoDB zone records unavailable"
                        : "No active risk zones right now. Trigger a disaster in the Virtual IoT Sensor Hub to test automatic zone creation."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>

        <section className="ops-card">
          <div className="ops-card-head">
            <div>
              <h2>Create a boundary</h2>
              <p>Enter a closed WKT polygon. Coordinates use longitude then latitude.</p>
            </div>
          </div>
          <form className="ops-form" onSubmit={create}>
            <label>
              Name
              <input
                required
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              Risk class
              <select
                value={draft.zone_type}
                onChange={(e) => setDraft({ ...draft, zone_type: e.target.value })}
              >
                <option value="safe">Safe</option>
                <option value="risky">Risky</option>
                <option value="restricted">Restricted</option>
              </select>
            </label>
            <label className="wide">
              Description
              <input
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </label>
            <label className="wide">
              WKT polygon
              <textarea
                required
                rows="4"
                placeholder="POLYGON((longitude latitude, ..., first-point))"
                value={draft.wkt_polygon}
                onChange={(e) => setDraft({ ...draft, wkt_polygon: e.target.value })}
              />
            </label>
            <button className="ops-button" disabled={saving}>
              {saving ? "Saving zone…" : "Create boundary"}
            </button>
          </form>
        </section>

        <section className="ops-card" style={{ padding: 20 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
            <div>
              <h2 style={{ margin: "0 0 6px", fontSize: 16, color: "#142b29" }}>
                Autonomous IoT Risk Zone Generation Enabled
              </h2>
              <p style={{ margin: 0, fontSize: 13, color: "#52645e" }}>
                Alongside manual polygon boundaries above, automated IoT sensors generate restricted
                risk zones and mobile alerts whenever temperature, smoke, water level, or seismic
                vibration crosses danger thresholds.
              </p>
            </div>
            <button className="ops-button" onClick={() => navigate("/iot")}>
              Launch Virtual IoT Sensor Hub →
            </button>
          </div>
        </section>
      </main>
    </AdminLayout>
  );
}

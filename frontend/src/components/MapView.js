import React, { useEffect, useState } from "react";
import { MapContainer, TileLayer, LayersControl, Marker, Popup, Polygon, Circle, Polyline, Tooltip, useMap } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import L from "leaflet";
import markerIconPng from "../marker-icon.png";
import { nodeApi } from "../services/api";
import { connectRealtime } from "../services/realtime";

const sosIcon = new L.Icon({
  iconUrl: markerIconPng,
  iconSize: [32, 32],
  iconAnchor: [16, 32],
  popupAnchor: [0, -28],
});

function createTouristLiveIcon(initial = "T", isTracked = false, isRecent = true) {
  const safeInit = String(initial || "T").replace(/[<>"'&]/g, "").slice(0, 1).toUpperCase() || "T";
  const bg = isTracked
    ? "linear-gradient(135deg, #0284c7, #0f172a)"
    : isRecent
      ? "linear-gradient(135deg, #0ea5e9, #1e293b)"
      : "linear-gradient(135deg, #64748b, #334155)";
  const size = isTracked ? 40 : 34;
  const haloHtml = isTracked || isRecent ? '<div class="tourist-pulse-halo"></div>' : "";

  return L.divIcon({
    className: "tourist-live-div-icon",
    html:
      `<div style="position:relative;width:${size + 10}px;height:${size + 14}px;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;">` +
      haloHtml +
      `<div style="position:relative;width:${size}px;height:${size}px;background:${bg};border:2.5px solid #ffffff;border-radius:50%;box-shadow:0 4px 12px rgba(2,132,199,0.55);display:flex;align-items:center;justify-content:center;color:#ffffff;font-weight:800;font-size:${isTracked ? 13 : 11}px;z-index:2;">` +
      `👤 ${safeInit}` +
      `</div>` +
      `<div style="width:0;height:0;border-left:6px solid transparent;border-right:6px solid transparent;border-top:8px solid #0f172a;margin-top:-2px;z-index:2;"></div>` +
      `</div>`,
    iconSize: [size + 10, size + 6],
    iconAnchor: [(size + 10) / 2, size + 6],
    popupAnchor: [0, -(size + 6)],
  });
}

function createHazardCenterIcon(zone) {
  const name = String(zone?.name || "");
  const emoji = name.includes("Fire")
    ? "🔥"
    : name.includes("Flood")
      ? "🌊"
      : name.includes("Seismic")
        ? "⛰️"
        : "🚨";
  return L.divIcon({
    className: "iot-hazard-center-icon",
    html: `<div style="background:#dc2626;color:#fff;width:28px;height:28px;border-radius:14px;display:flex;align-items:center;justify-content:center;font-size:14px;border:2.5px solid #fff;box-shadow:0 3px 10px rgba(220,38,38,0.7);">${emoji}</div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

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
  const geo = geoObject(zone?.geometry || zone?.geojson);
  if (!geo) return [];
  if (geo.type === "Polygon" && Array.isArray(geo.coordinates)) {
    return geo.coordinates.map((ring) => ring.map(([lng, lat]) => [lat, lng]));
  }
  if (geo.type === "MultiPolygon" && Array.isArray(geo.coordinates)) {
    return geo.coordinates.flatMap((polygon) => polygon.map((ring) => ring.map(([lng, lat]) => [lat, lng])));
  }
  return [];
};

const ringCenter = (ring) => {
  if (!Array.isArray(ring) || ring.length === 0) return null;
  let lat = 0;
  let lng = 0;
  ring.forEach((pt) => {
    lat += pt[0];
    lng += pt[1];
  });
  return [lat / ring.length, lng / ring.length];
};

function MapCameraController({ focusTarget }) {
  const map = useMap();
  const lastFocusedRef = React.useRef({ lat: null, lng: null, targetId: null });

  useEffect(() => {
    const lat = Number(focusTarget?.latitude);
    const lng = Number(focusTarget?.longitude);
    const targetId = focusTarget?.targetId || null;

    if (!focusTarget || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      lastFocusedRef.current = { lat: null, lng: null, targetId: null };
      return;
    }

    const prev = lastFocusedRef.current;
    const isSameTarget = prev.targetId === targetId;
    const movedEnough =
      prev.lat === null ||
      Math.abs(lat - prev.lat) > 0.00007 ||
      Math.abs(lng - prev.lng) > 0.00007;

    if (!isSameTarget || movedEnough) {
      lastFocusedRef.current = { lat, lng, targetId };
      map.flyTo([lat, lng], focusTarget.zoom || 18, { animate: true, duration: 0.7 });
    }
  }, [map, focusTarget]);
  return null;
}

export default function MapView({
  center = [28.6139, 77.209],
  markers = [],
  showZones = true,
  focusTarget = null,
  trailPoints = [],
}) {
  const [zones, setZones] = useState([]);

  useEffect(() => {
    if (!showZones) return;

    const loadZones = () => {
      nodeApi
        .get("/zones", { params: { only_active: true } })
        .then(({ data }) => {
          const raw = Array.isArray(data?.zones) ? data.zones : [];
          setZones(raw.filter((z) => z && z.is_active !== false));
        })
        .catch(() => { });
    };

    loadZones();

    // Subscribe to realtime geofence changes so map polygons and icons update instantly
    const socket = connectRealtime();

    const handleDeactivate = (removedZone) => {
      const removedId = String(removedZone?._id || removedZone?.id || "");
      if (!removedId) return;
      setZones((prev) => (prev || []).filter((z) => String(z?._id || z?.id) !== removedId));
    };

    socket.on("geofence:deactivated", handleDeactivate);
    socket.on("geofence:deleted", handleDeactivate);
    socket.on("zone:deleted", handleDeactivate);
    socket.on("geofence:created", loadZones);
    socket.on("zone:created", loadZones);
    socket.on("geofence:updated", loadZones);

    return () => socket.disconnect();
  }, [showZones]);

  return (
    <MapContainer center={center} zoom={11} style={{ height: "520px", width: "100%" }}>
      <LayersControl position="topright">
        <LayersControl.BaseLayer checked name="Google Street Map">
          <TileLayer
            url="https://mt{s}.google.com/vt/lyrs=m&x={x}&y={y}&z={z}"
            subdomains={["0", "1", "2", "3"]}
            maxZoom={21}
            attribution="&copy; Google Maps"
          />
        </LayersControl.BaseLayer>
        <LayersControl.BaseLayer name="Google Hybrid Satellite">
          <TileLayer
            url="https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}"
            subdomains={["0", "1", "2", "3"]}
            maxZoom={21}
            attribution="&copy; Google Maps"
          />
        </LayersControl.BaseLayer>
      </LayersControl>
      <MapCameraController focusTarget={focusTarget} />

      {/* Live Breadcrumb Walking Trail for tracked tourist */}
      {Array.isArray(trailPoints) && trailPoints.length >= 2 && (
        <>
          <Polyline
            positions={trailPoints}
            pathOptions={{ color: "#38bdf8", weight: 7, opacity: 0.35 }}
          />
          <Polyline
            positions={trailPoints}
            pathOptions={{ color: "#0284c7", weight: 3.5, opacity: 0.9, dashArray: "6, 6" }}
          />
        </>
      )}

      {showZones &&
        zones.flatMap((zone) => {
          const color = zone.zone_type === "restricted" ? "#dc2626" : zone.zone_type === "risky" ? "#ea580c" : "#16a34a";
          const isAutoIot = String(zone.description || "").includes("[AUTO-IOT-SENSOR]");
          return ringsFor(zone).map((ring, index) => {
            const ctr = isAutoIot ? ringCenter(ring) : null;
            return (
              <React.Fragment key={`${zone._id || zone.id}-${index}`}>
                <Polygon
                  positions={ring}
                  pathOptions={{
                    color,
                    fillColor: color,
                    fillOpacity: 0.25,
                    weight: 3,
                    dashArray: zone.zone_type === "restricted" ? "6, 6" : undefined,
                  }}
                >
                  <Popup>
                    <b>{zone.name}</b>
                    <br />
                    <span style={{ color, fontWeight: "bold", textTransform: "capitalize" }}>{zone.zone_type} Zone</span>
                    <br />
                    {zone.description}
                  </Popup>
                </Polygon>
                {ctr && (
                  <Marker position={ctr} icon={createHazardCenterIcon(zone)}>
                    <Popup>
                      <b>{zone.name}</b>
                      <br />
                      {zone.description}
                    </Popup>
                  </Marker>
                )}
              </React.Fragment>
            );
          });
        })}

      {markers.map((m) => {
        if (m.is_resolved === true || m.status === "resolved") return null;

        if (m.geofenceZone) {
          const zoneId = String(m.geofenceZone?._id || m.geofenceZone);
          const isZoneActive = zones.some((z) => String(z?._id || z?.id) === zoneId);
          if (!isZoneActive) return null;
        }

        let lat = null;
        let lng = null;

        if (m.location?.latitude != null && m.location?.longitude != null) {
          lat = Number(m.location.latitude);
          lng = Number(m.location.longitude);
        } else if (m.latitude != null && m.longitude != null) {
          lat = Number(m.latitude);
          lng = Number(m.longitude);
        } else if (
          Array.isArray(m.geoLocation?.coordinates) &&
          m.geoLocation.coordinates.length >= 2 &&
          (m.geoLocation.coordinates[0] !== 0 || m.geoLocation.coordinates[1] !== 0)
        ) {
          lng = Number(m.geoLocation.coordinates[0]);
          lat = Number(m.geoLocation.coordinates[1]);
        } else if (m.geoLocation?.lat != null && m.geoLocation?.lng != null) {
          lat = Number(m.geoLocation.lat);
          lng = Number(m.geoLocation.lng);
        }

        if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
          return null;
        }

        const isTouristPin = m.markerKind === "tourist";
        const markerIcon = isTouristPin
          ? createTouristLiveIcon(m.initial || m.type?.slice(0, 1), m.isTracked, m.isRecent)
          : sosIcon;

        return (
          <React.Fragment key={m._id || m.id || `${lat}-${lng}-${m.type}`}>
            {isTouristPin && m.isTracked && (
              <Circle
                center={[lat, lng]}
                radius={Math.max(4, Number(m.accuracy) || 15)}
                pathOptions={{
                  color: "#0284c7",
                  fillColor: "#0284c7",
                  fillOpacity: 0.14,
                  weight: 1.5,
                  dashArray: "4, 4",
                }}
              />
            )}
            <Marker
              position={[lat, lng]}
              icon={markerIcon}
              zIndexOffset={isTouristPin ? 100 : 600}
            >
              {isTouristPin && (
                <Tooltip direction="top" offset={[0, -38]} permanent={Boolean(m.isTracked)}>
                  <span style={{ fontWeight: 700, fontSize: 11 }}>{m.type}</span>
                </Tooltip>
              )}
              <Popup>
                <div>
                  <strong style={{ color: isTouristPin ? "#0284c7" : (m.severity === "high" || m.type === "sos" ? "#dc2626" : "#0f766e") }}>
                    {isTouristPin ? `👤 ${m.type}` : (m.type ? m.type.toUpperCase() : "ALERT")}
                  </strong>
                  <br />
                  {m.message || m.description || "No description"}
                  <br />
                  <span style={{ color: "#0f766e", fontWeight: "bold" }}>
                    📍 {lat.toFixed(6)}° N, {lng.toFixed(6)}° E
                  </span>
                  {isTouristPin ? (
                    <>
                      <br />
                      <small>
                        Accuracy: ±{Math.round(Number(m.accuracy) || 15)}m
                        {Number.isFinite(Number(m.speed)) ? ` · Speed: ${(Number(m.speed) * 3.6).toFixed(1)} km/h` : ""}
                      </small>
                    </>
                  ) : (
                    <>
                      <br />
                      <small>Severity: {m.severity || "Unknown"}</small>
                    </>
                  )}
                  {m.link ? (
                    <>
                      <br />
                      <a href={m.link}>Open related incident</a>
                    </>
                  ) : null}
                </div>
              </Popup>
            </Marker>
          </React.Fragment>
        );
      })}
    </MapContainer>
  );
}

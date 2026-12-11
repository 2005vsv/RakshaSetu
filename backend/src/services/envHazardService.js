const https = require("https");

// 5-minute spatial cache keyed by ~5km grid cell to protect free external APIs
const hazardCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

function fetchJson(url, timeoutMs = 5500) {
  return new Promise((resolve) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent": "RakshaSetuEnvMonitor/1.0 (tourist-safety)",
          Accept: "application/json",
        },
        timeout: timeoutMs,
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          try {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(JSON.parse(data));
              return;
            }
          } catch (_) {}
          resolve(null);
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

function fetchText(url, timeoutMs = 5500) {
  return new Promise((resolve) => {
    const req = https.get(
      url,
      { headers: { "User-Agent": "RakshaSetuEnvMonitor/1.0" }, timeout: timeoutMs },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => {
          if (res.statusCode >= 200 && res.statusCode < 300) resolve(data);
          else resolve(null);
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

function describeWmoCode(code) {
  const c = Number(code);
  if ([95, 96, 99].includes(c)) return "Thunderstorm & Lightning";
  if ([65, 67, 82].includes(c)) return "Heavy Rain / Downpour";
  if ([61, 63, 80, 81].includes(c)) return "Moderate Rain";
  if ([51, 53, 55, 56, 57].includes(c)) return "Drizzle";
  if ([45, 48].includes(c)) return "Dense Fog";
  if ([1, 2, 3].includes(c)) return "Partly Cloudy / Overcast";
  if (c === 0) return "Clear Sky";
  return "Live Monitored Weather";
}

async function queryOpenMeteoWeather(lat, lng) {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}` +
    `&current=temperature_2m,relative_humidity_2m,precipitation,rain,weather_code,wind_gusts_10m,visibility` +
    `&hourly=precipitation,soil_moisture_0_to_7cm&past_hours=24&forecast_hours=2&timezone=auto`;
  return fetchJson(url, 8500);
}

async function queryOpenMeteoFlood(lat, lng) {
  const url =
    `https://flood-api.open-meteo.com/v1/flood?latitude=${lat}&longitude=${lng}` +
    `&daily=river_discharge,river_discharge_mean&forecast_days=2`;
  return fetchJson(url, 8000);
}

async function queryUsgsEarthquakes(lat, lng) {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const url =
    `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson` +
    `&starttime=${encodeURIComponent(since)}&minmagnitude=3.5` +
    `&latitude=${lat}&longitude=${lng}&maxradiuskm=300&limit=5`;
  return fetchJson(url, 8000);
}

async function queryGdacsDisasters() {
  const url =
    `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ,FL,TC,WF&alertlevel=Orange;Red`;
  return fetchJson(url, 8500);
}

async function queryNasaFirmsWildfires(lat, lng) {
  const key = String(process.env.NASA_FIRMS_KEY || "").trim();
  if (!key) return { enabled: false, hotspots: [] };

  // ~0.35 deg (~38km) bounding box around traveler
  const west = (lng - 0.35).toFixed(3);
  const south = (lat - 0.35).toFixed(3);
  const east = (lng + 0.35).toFixed(3);
  const north = (lat + 0.35).toFixed(3);
  const url = `https://firms.modaps.eosdis.nasa.gov/api/area/csv/${encodeURIComponent(key)}/VIIRS_SNPP_NRT/${west},${south},${east},${north}/1`;
  const csv = await fetchText(url, 5500);
  if (!csv) return { enabled: true, hotspots: [] };

  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) return { enabled: true, hotspots: [] };
  const headers = lines[0].split(",");
  const latIdx = headers.indexOf("latitude");
  const lngIdx = headers.indexOf("longitude");
  const confIdx = headers.indexOf("confidence");
  const frpIdx = headers.indexOf("frp");

  const hotspots = [];
  for (let i = 1; i < Math.min(lines.length, 15); i++) {
    const cols = lines[i].split(",");
    const hLat = Number(cols[latIdx]);
    const hLng = Number(cols[lngIdx]);
    if (Number.isFinite(hLat) && Number.isFinite(hLng)) {
      hotspots.push({
        latitude: hLat,
        longitude: hLng,
        confidence: cols[confIdx] || "nominal",
        frp: Number(cols[frpIdx] || 0),
        distanceKm: Number(haversineKm(lat, lng, hLat, hLng).toFixed(1)),
      });
    }
  }
  return { enabled: true, hotspots };
}

function buildScenarioDemoHazards(lat, lng, scenario) {
  const s = String(scenario || "").toLowerCase();
  if (s === "ghat_storm") {
    return [
      {
        id: "demo-weather-storm",
        category: "weather",
        severity: "high",
        emoji: "⛈️",
        title: "Thunderstorm & Dense Fog Ahead",
        message: "Severe thunderstorm (18 mm/hr rain), 62 km/h wind gusts & 350m visibility detected on road corridor.",
        latitude: lat + 0.004,
        longitude: lng + 0.004,
        radiusMeters: 900,
        color: "#f59e0b",
        source: "Open-Meteo Weather (Simulated)",
      },
      {
        id: "demo-landslide-ghat",
        category: "landslide",
        severity: "critical",
        emoji: "⛰️",
        title: "High Ghat Landslide Risk",
        message: "High 24h rainfall (72 mm) + saturated mountain soil at 780m elevation. Caution on steep slopes.",
        latitude: lat + 0.006,
        longitude: lng - 0.003,
        radiusMeters: 800,
        color: "#ef4444",
        source: "Open-Meteo Soil & Elevation (Simulated)",
      },
    ];
  }
  if (s === "wildfire") {
    return [
      {
        id: "demo-fire-firms",
        category: "fire",
        severity: "critical",
        emoji: "🔥",
        title: "Wildfire Thermal Hotspot Nearby",
        message: "Active vegetation fire / extreme heat plume detected ~1.2 km ahead (42°C, 18% humidity).",
        latitude: lat + 0.005,
        longitude: lng + 0.005,
        radiusMeters: 750,
        color: "#ef4444",
        source: "NASA FIRMS / Open-Meteo (Simulated)",
      },
    ];
  }
  if (s === "earthquake") {
    return [
      {
        id: "demo-quake-usgs",
        category: "earthquake",
        severity: "critical",
        emoji: "🌋",
        title: "Seismic Activity M4.8 Detected",
        message: "Earthquake magnitude 4.8 recorded within regional seismic radius. Watch for aftershocks & falling debris.",
        latitude: lat - 0.003,
        longitude: lng + 0.004,
        radiusMeters: 1200,
        color: "#ef4444",
        source: "USGS Earthquake Feed (Simulated)",
      },
    ];
  }
  if (s === "flood") {
    return [
      {
        id: "demo-flood-gdacs",
        category: "flood",
        severity: "high",
        emoji: "🌊",
        title: "Flash Flood / River Surge Advisory",
        message: "River discharge rose 3.1x above seasonal mean. Low-lying bridges and coastal culverts may flood.",
        latitude: lat - 0.004,
        longitude: lng - 0.004,
        radiusMeters: 950,
        color: "#ef4444",
        source: "Open-Meteo Flood & GDACS (Simulated)",
      },
    ];
  }
  return [];
}

async function scanLiveEnvironmentalHazards({ lat, lng, destLat = null, destLng = null, scenario = "" }) {
  const numLat = Number(lat);
  const numLng = Number(lng);
  if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) {
    throw new Error("Valid latitude and longitude are required.");
  }

  const cacheKey = `${numLat.toFixed(2)}_${numLng.toFixed(2)}_${destLat ? Number(destLat).toFixed(2) : "x"}_${destLng ? Number(destLng).toFixed(2) : "x"}`;
  let baseResult = null;
  const cached = hazardCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS && !scenario) {
    baseResult = cached.data;
  }

  if (!baseResult) {
    const hasDest = Number.isFinite(Number(destLat)) && Number.isFinite(Number(destLng));
    const checkLat = hasDest ? (numLat + Number(destLat)) / 2 : numLat;
    const checkLng = hasDest ? (numLng + Number(destLng)) / 2 : numLng;

    const [weatherJson, routeWeatherJson, floodJson, usgsJson, gdacsJson, firmsData] = await Promise.all([
      queryOpenMeteoWeather(numLat, numLng),
      hasDest ? queryOpenMeteoWeather(checkLat, checkLng) : Promise.resolve(null),
      queryOpenMeteoFlood(numLat, numLng),
      queryUsgsEarthquakes(numLat, numLng),
      queryGdacsDisasters(),
      queryNasaFirmsWildfires(numLat, numLng),
    ]);

    const cur = weatherJson?.current || {};
    const hourlyPrecip = Array.isArray(weatherJson?.hourly?.precipitation) ? weatherJson.hourly.precipitation : [];
    const hourlySoil = Array.isArray(weatherJson?.hourly?.soil_moisture_0_to_7cm)
      ? weatherJson.hourly.soil_moisture_0_to_7cm
      : [];
    const rain24h = Number(
      hourlyPrecip.slice(0, 24).reduce((sum, v) => sum + (Number(v) || 0), 0).toFixed(1)
    );
    const soilValues = hourlySoil.filter((v) => Number.isFinite(Number(v)));
    const latestSoil = soilValues.length ? Number(soilValues[soilValues.length - 1]) : null;
    const elevationM = Number.isFinite(Number(weatherJson?.elevation)) ? Math.round(weatherJson.elevation) : null;

    const weatherSummary = {
      tempC: cur.temperature_2m != null ? Math.round(cur.temperature_2m) : null,
      humidity: cur.relative_humidity_2m != null ? Math.round(cur.relative_humidity_2m) : null,
      rainMm: cur.rain != null ? Number(cur.rain) : Number(cur.precipitation || 0),
      rain24hMm: rain24h,
      windGustsKmh: cur.wind_gusts_10m != null ? Math.round(cur.wind_gusts_10m) : null,
      visibilityM: cur.visibility != null ? Math.round(cur.visibility) : null,
      soilMoisture: latestSoil != null ? Number(latestSoil.toFixed(2)) : null,
      elevationM,
      weatherCode: cur.weather_code ?? null,
      condition: describeWmoCode(cur.weather_code),
    };

    const hazards = [];

    const evalPointWeather = (wJson, pLat, pLng, scopeLabel) => {
      const c = wJson?.current;
      if (!c) return;
      const wCode = Number(c.weather_code);
      const rainNow = Number(c.rain ?? c.precipitation ?? 0);
      const gusts = Number(c.wind_gusts_10m ?? 0);
      const vis = c.visibility != null ? Number(c.visibility) : null;
      const elev = Number(wJson?.elevation || 0);
      const hPrec = Array.isArray(wJson?.hourly?.precipitation) ? wJson.hourly.precipitation : [];
      const hRain24 = hPrec.slice(0, 24).reduce((s, v) => s + (Number(v) || 0), 0);
      const hSoilArr = Array.isArray(wJson?.hourly?.soil_moisture_0_to_7cm)
        ? wJson.hourly.soil_moisture_0_to_7cm.filter((x) => Number.isFinite(Number(x)))
        : [];
      const soilNow = hSoilArr.length ? Number(hSoilArr[hSoilArr.length - 1]) : 0;

      // 1. Storm / Lightning / Heavy Rain
      if ([95, 96, 99].includes(wCode) || rainNow >= 7.5 || gusts >= 50) {
        hazards.push({
          id: `wx-storm-${scopeLabel}`,
          category: "weather",
          severity: [96, 99].includes(wCode) || rainNow >= 15 ? "critical" : "high",
          emoji: "⛈️",
          title: `Severe Storm / Lightning (${scopeLabel})`,
          message: `${describeWmoCode(wCode)} detected (${rainNow.toFixed(1)} mm/hr rain, ${Math.round(gusts)} km/h gusts). Avoid exposed open spots.`,
          latitude: pLat,
          longitude: pLng,
          radiusMeters: 1200,
          color: "#f59e0b",
          source: "Open-Meteo Weather API",
        });
      }

      // 2. Dense Fog / Low Visibility
      if ((vis !== null && vis < 1000) || [45, 48].includes(wCode)) {
        hazards.push({
          id: `wx-fog-${scopeLabel}`,
          category: "weather",
          severity: vis !== null && vis < 350 ? "high" : "medium",
          emoji: "🌫️",
          title: `Dense Fog / Low Visibility (${scopeLabel})`,
          message: `Visibility dropped to ${vis != null ? `${vis}m` : "very low"}. Drive slowly with fog lights on.`,
          latitude: pLat,
          longitude: pLng,
          radiusMeters: 900,
          color: "#f59e0b",
          source: "Open-Meteo Visibility API",
        });
      }

      // 3. Landslide & Mudslide Risk (Ghat / Elevated terrain + heavy rain / saturated soil)
      if (elev >= 250 && (hRain24 >= 35 || (soilNow >= 0.36 && hRain24 >= 18))) {
        hazards.push({
          id: `ghat-landslide-${scopeLabel}`,
          category: "landslide",
          severity: hRain24 >= 60 ? "critical" : "high",
          emoji: "⛰️",
          title: `High Ghat Landslide Risk (${scopeLabel})`,
          message: `Elevated terrain (${Math.round(elev)}m) with ${hRain24.toFixed(1)}mm 24h rain & soil moisture ${soilNow.toFixed(2)}. Watch for rockfalls.`,
          latitude: pLat,
          longitude: pLng,
          radiusMeters: 1100,
          color: "#ef4444",
          source: "Open-Meteo Soil & Elevation",
        });
      }

      // 4. Extreme Heat / Fire Weather Risk
      if (Number(c.temperature_2m) >= 40 && Number(c.relative_humidity_2m) <= 25 && gusts >= 20) {
        hazards.push({
          id: `wx-fire-${scopeLabel}`,
          category: "fire",
          severity: "high",
          emoji: "🔥",
          title: `Extreme Fire-Weather Risk (${scopeLabel})`,
          message: `Hot dry winds (${Math.round(c.temperature_2m)}°C, ${Math.round(c.relative_humidity_2m)}% RH). High brushfire risk.`,
          latitude: pLat,
          longitude: pLng,
          radiusMeters: 1000,
          color: "#f59e0b",
          source: "Open-Meteo Fire-Weather",
        });
      }
    };

    evalPointWeather(weatherJson, numLat, numLng, "Current Area");
    if (routeWeatherJson) {
      evalPointWeather(routeWeatherJson, checkLat, checkLng, "Route Corridor");
    }

    // 5. Open-Meteo River Flood Surge
    const disch = floodJson?.daily?.river_discharge?.[0];
    const dischMean = floodJson?.daily?.river_discharge_mean?.[0];
    let floodStatus = "Normal";
    if (Number.isFinite(Number(disch)) && Number.isFinite(Number(dischMean)) && Number(dischMean) > 5) {
      const ratio = Number(disch) / Number(dischMean);
      if (ratio >= 2.5 && Number(disch) > 40) {
        floodStatus = `Surge (${ratio.toFixed(1)}x normal)`;
        hazards.push({
          id: "om-river-flood",
          category: "flood",
          severity: ratio >= 4 ? "critical" : "high",
          emoji: "🌊",
          title: "River Flood Surge Warning",
          message: `Regional river discharge is ${ratio.toFixed(1)}x above historical mean (${Math.round(disch)} m³/s). Avoid low bridges.`,
          latitude: numLat,
          longitude: numLng,
          radiusMeters: 1200,
          color: "#ef4444",
          source: "Open-Meteo Flood API",
        });
      }
    }

    // 6. USGS Real-Time Earthquakes (M >= 3.5 within 300 km)
    const quakeFeatures = Array.isArray(usgsJson?.features) ? usgsJson.features : [];
    for (const feat of quakeFeatures.slice(0, 3)) {
      const qCoords = feat?.geometry?.coordinates || [];
      const qLng = Number(qCoords[0]);
      const qLat = Number(qCoords[1]);
      const mag = Number(feat?.properties?.mag || 0);
      if (Number.isFinite(qLat) && Number.isFinite(qLng)) {
        const distKm = Math.round(haversineKm(numLat, numLng, qLat, qLng));
        hazards.push({
          id: `usgs-${feat.id || mag}`,
          category: "earthquake",
          severity: mag >= 5.0 ? "critical" : "high",
          emoji: "🌋",
          title: `Earthquake M${mag.toFixed(1)} (${distKm} km away)`,
          message: `${feat?.properties?.place || "Regional seismic event"} recorded ${distKm} km from your GPS.`,
          latitude: qLat,
          longitude: qLng,
          radiusMeters: 2500,
          color: "#ef4444",
          source: "USGS Earthquake API",
        });
      }
    }

    // 7. GDACS Global Disasters within 350 km (Floods, Cyclones, Wildfires, Earthquakes)
    const gdacsFeatures = Array.isArray(gdacsJson?.features) ? gdacsJson.features : [];
    let gdacsCountNearby = 0;
    for (const gf of gdacsFeatures) {
      const coords = gf?.geometry?.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) continue;
      const gLng = Number(coords[0]);
      const gLat = Number(coords[1]);
      if (!Number.isFinite(gLat) || !Number.isFinite(gLng)) continue;
      const distKm = haversineKm(numLat, numLng, gLat, gLng);
      if (distKm <= 350) {
        gdacsCountNearby++;
        const evType = String(gf?.properties?.eventtype || "FL").toUpperCase();
        const emoji = evType === "WF" ? "🔥" : evType === "EQ" ? "🌋" : evType === "TC" ? "🌀" : "🌊";
        const cat = evType === "WF" ? "fire" : evType === "EQ" ? "earthquake" : "flood";
        hazards.push({
          id: `gdacs-${gf?.properties?.eventid || gdacsCountNearby}`,
          category: cat,
          severity: String(gf?.properties?.alertlevel || "").toLowerCase() === "red" ? "critical" : "high",
          emoji,
          title: `GDACS Alert: ${gf?.properties?.name || evType} (${Math.round(distKm)} km)`,
          message: gf?.properties?.htmldescription?.replace(/<[^>]+>/g, "").slice(0, 140) || "Active regional emergency advisory.",
          latitude: gLat,
          longitude: gLng,
          radiusMeters: 2500,
          color: "#ef4444",
          source: "GDACS Disaster Feed",
        });
      }
    }

    // 8. NASA FIRMS Active Wildfire Hotspots (when NASA_FIRMS_KEY env var is present)
    for (const hs of firmsData.hotspots.slice(0, 3)) {
      hazards.push({
        id: `firms-${hs.latitude.toFixed(3)}-${hs.longitude.toFixed(3)}`,
        category: "fire",
        severity: hs.distanceKm <= 5 ? "critical" : "high",
        emoji: "🔥",
        title: `Satellite Wildfire Hotspot (${hs.distanceKm} km away)`,
        message: `NASA VIIRS detected active thermal fire plume (Confidence: ${hs.confidence}, FRP: ${hs.frp} MW).`,
        latitude: hs.latitude,
        longitude: hs.longitude,
        radiusMeters: 1500,
        color: "#ef4444",
        source: "NASA FIRMS Satellite",
      });
    }

    baseResult = {
      weather: weatherSummary,
      hazards,
      sources: {
        openMeteoWeather: Boolean(weatherJson?.current),
        openMeteoFlood: floodStatus,
        usgsQuakesNearby: quakeFeatures.length,
        gdacsDisastersNearby: gdacsCountNearby,
        nasaFirms: firmsData.enabled ? `${firmsData.hotspots.length} hotspot(s)` : "Weather-based fallback (set NASA_FIRMS_KEY for VIIRS)",
      },
      checkedAt: new Date().toISOString(),
    };

    // Only cache when live weather telemetry succeeded so transient failures don't stick
    if (weatherSummary.tempC !== null) {
      hazardCache.set(cacheKey, { ts: Date.now(), data: baseResult });
    }
  }

  // Optional non-destructive classroom demo simulation overlay
  const demoHazards = scenario ? buildScenarioDemoHazards(numLat, numLng, scenario) : [];
  const allHazards = [...demoHazards, ...baseResult.hazards];

  const hasCritical = allHazards.some((h) => h.severity === "critical");
  const hasHigh = allHazards.some((h) => h.severity === "high");
  const overallLevel = hasCritical ? "CRITICAL" : hasHigh ? "WARNING" : allHazards.length > 0 ? "ADVISORY" : "SAFE";

  return {
    ...baseResult,
    hazards: allHazards,
    overallLevel,
    simulatedScenario: scenario || null,
  };
}

module.exports = {
  scanLiveEnvironmentalHazards,
};

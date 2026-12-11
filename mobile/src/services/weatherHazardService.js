import apiClient from './apiClient';
import locationService from './locationService';
import { API_ENDPOINTS } from '../config/api';

function describeWmoCode(code) {
  const c = Number(code);
  if ([95, 96, 99].includes(c)) return 'Thunderstorm & Lightning';
  if ([65, 67, 82].includes(c)) return 'Heavy Rain / Downpour';
  if ([61, 63, 80, 81].includes(c)) return 'Moderate Rain';
  if ([51, 53, 55, 56, 57].includes(c)) return 'Drizzle';
  if ([45, 48].includes(c)) return 'Dense Fog';
  if ([1, 2, 3].includes(c)) return 'Partly Cloudy / Overcast';
  if (c === 0) return 'Clear Sky';
  return 'Live Monitored Weather';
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

function buildScenarioHazards(lat, lng, scenario) {
  const s = String(scenario || '').toLowerCase();
  if (s === 'ghat_storm') {
    return [
      {
        id: 'demo-weather-storm',
        category: 'weather',
        severity: 'high',
        emoji: '⛈️',
        title: 'Thunderstorm & Dense Fog Ahead',
        message: 'Severe thunderstorm (18 mm/hr rain), 62 km/h wind gusts & 350m visibility detected on road corridor.',
        latitude: lat + 0.004,
        longitude: lng + 0.004,
        radiusMeters: 900,
        color: '#f59e0b',
        source: 'Open-Meteo Weather (Simulated)',
      },
      {
        id: 'demo-landslide-ghat',
        category: 'landslide',
        severity: 'critical',
        emoji: '⛰️',
        title: 'High Ghat Landslide Risk',
        message: 'High 24h rainfall (72 mm) + saturated mountain soil at 780m elevation. Caution on steep slopes.',
        latitude: lat + 0.006,
        longitude: lng - 0.003,
        radiusMeters: 800,
        color: '#ef4444',
        source: 'Open-Meteo Soil & Elevation (Simulated)',
      },
    ];
  }
  if (s === 'wildfire') {
    return [
      {
        id: 'demo-fire-firms',
        category: 'fire',
        severity: 'critical',
        emoji: '🔥',
        title: 'Wildfire Thermal Hotspot Nearby',
        message: 'Active vegetation fire / extreme heat plume detected ~1.2 km ahead (42°C, 18% humidity).',
        latitude: lat + 0.005,
        longitude: lng + 0.005,
        radiusMeters: 750,
        color: '#ef4444',
        source: 'NASA FIRMS / Open-Meteo (Simulated)',
      },
    ];
  }
  if (s === 'earthquake') {
    return [
      {
        id: 'demo-quake-usgs',
        category: 'earthquake',
        severity: 'critical',
        emoji: '🌋',
        title: 'Seismic Activity M4.8 Detected',
        message: 'Earthquake magnitude 4.8 recorded within regional seismic radius. Watch for aftershocks & falling debris.',
        latitude: lat - 0.003,
        longitude: lng + 0.004,
        radiusMeters: 1200,
        color: '#ef4444',
        source: 'USGS Earthquake Feed (Simulated)',
      },
    ];
  }
  if (s === 'flood') {
    return [
      {
        id: 'demo-flood-gdacs',
        category: 'flood',
        severity: 'high',
        emoji: '🌊',
        title: 'Flash Flood / River Surge Advisory',
        message: 'River discharge rose 3.1x above seasonal mean. Low-lying bridges and coastal culverts may flood.',
        latitude: lat - 0.004,
        longitude: lng - 0.004,
        radiusMeters: 950,
        color: '#ef4444',
        source: 'Open-Meteo Flood & GDACS (Simulated)',
      },
    ];
  }
  return [];
}

async function fetchJsonSafe(url, timeoutMs = 8000) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, controller ? { signal: controller.signal } : {});
    if (!res.ok) return null;
    return await res.json();
  } catch (_) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function directDeviceHazardScan({ lat, lng, destLat = null, destLng = null, scenario = '' }) {
  const hasDest = Number.isFinite(Number(destLat)) && Number.isFinite(Number(destLng));
  const checkLat = hasDest ? (lat + Number(destLat)) / 2 : lat;
  const checkLng = hasDest ? (lng + Number(destLng)) / 2 : lng;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const wxUrl =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}` +
    `&current=temperature_2m,relative_humidity_2m,precipitation,rain,weather_code,wind_gusts_10m,visibility` +
    `&hourly=precipitation,soil_moisture_0_to_7cm&past_hours=24&forecast_hours=2&timezone=auto`;
  const routeWxUrl = hasDest
    ? `https://api.open-meteo.com/v1/forecast?latitude=${checkLat}&longitude=${checkLng}` +
      `&current=temperature_2m,relative_humidity_2m,precipitation,rain,weather_code,wind_gusts_10m,visibility` +
      `&hourly=precipitation,soil_moisture_0_to_7cm&past_hours=24&forecast_hours=2&timezone=auto`
    : null;
  const floodUrl =
    `https://flood-api.open-meteo.com/v1/flood?latitude=${lat}&longitude=${lng}` +
    `&daily=river_discharge,river_discharge_mean&forecast_days=2`;
  const usgsUrl =
    `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson` +
    `&starttime=${encodeURIComponent(since)}&minmagnitude=3.5&latitude=${lat}&longitude=${lng}&maxradiuskm=300&limit=5`;
  const gdacsUrl =
    `https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ,FL,TC,WF&alertlevel=Orange;Red`;

  const [wxJson, routeWxJson, floodJson, usgsJson, gdacsJson] = await Promise.all([
    fetchJsonSafe(wxUrl, 9000),
    routeWxUrl ? fetchJsonSafe(routeWxUrl, 8000) : Promise.resolve(null),
    fetchJsonSafe(floodUrl, 7000),
    fetchJsonSafe(usgsUrl, 7000),
    fetchJsonSafe(gdacsUrl, 7500),
  ]);

  const cur = wxJson?.current || {};
  const hourlyPrecip = Array.isArray(wxJson?.hourly?.precipitation) ? wxJson.hourly.precipitation : [];
  const hourlySoil = Array.isArray(wxJson?.hourly?.soil_moisture_0_to_7cm)
    ? wxJson.hourly.soil_moisture_0_to_7cm
    : [];
  const rain24h = Number(hourlyPrecip.slice(0, 24).reduce((s, v) => s + (Number(v) || 0), 0).toFixed(1));
  const soilVals = hourlySoil.filter((v) => Number.isFinite(Number(v)));
  const latestSoil = soilVals.length ? Number(soilVals[soilVals.length - 1]) : null;
  const elevationM = Number.isFinite(Number(wxJson?.elevation)) ? Math.round(wxJson.elevation) : null;

  const weather = {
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
  const evalWx = (wJson, pLat, pLng, label) => {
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

    if ([95, 96, 99].includes(wCode) || rainNow >= 7.5 || gusts >= 50) {
      hazards.push({
        id: `wx-storm-${label}`,
        category: 'weather',
        severity: [96, 99].includes(wCode) || rainNow >= 15 ? 'critical' : 'high',
        emoji: '⛈️',
        title: `Severe Storm / Lightning (${label})`,
        message: `${describeWmoCode(wCode)} detected (${rainNow.toFixed(1)} mm/hr rain, ${Math.round(gusts)} km/h gusts).`,
        latitude: pLat,
        longitude: pLng,
        radiusMeters: 1200,
        color: '#f59e0b',
        source: 'Open-Meteo Weather API',
      });
    }
    if ((vis !== null && vis < 1000) || [45, 48].includes(wCode)) {
      hazards.push({
        id: `wx-fog-${label}`,
        category: 'weather',
        severity: vis !== null && vis < 350 ? 'high' : 'medium',
        emoji: '🌫️',
        title: `Dense Fog / Low Visibility (${label})`,
        message: `Visibility dropped to ${vis != null ? `${vis}m` : 'very low'}. Drive slowly with fog lights on.`,
        latitude: pLat,
        longitude: pLng,
        radiusMeters: 900,
        color: '#f59e0b',
        source: 'Open-Meteo Visibility API',
      });
    }
    if (elev >= 250 && (hRain24 >= 35 || (soilNow >= 0.36 && hRain24 >= 18))) {
      hazards.push({
        id: `ghat-landslide-${label}`,
        category: 'landslide',
        severity: hRain24 >= 60 ? 'critical' : 'high',
        emoji: '⛰️',
        title: `High Ghat Landslide Risk (${label})`,
        message: `Elevated terrain (${Math.round(elev)}m) with ${hRain24.toFixed(1)}mm 24h rain & soil moisture ${soilNow.toFixed(2)}.`,
        latitude: pLat,
        longitude: pLng,
        radiusMeters: 1100,
        color: '#ef4444',
        source: 'Open-Meteo Soil & Elevation',
      });
    }
    if (Number(c.temperature_2m) >= 40 && Number(c.relative_humidity_2m) <= 25 && gusts >= 20) {
      hazards.push({
        id: `wx-fire-${label}`,
        category: 'fire',
        severity: 'high',
        emoji: '🔥',
        title: `Extreme Fire-Weather Risk (${label})`,
        message: `Hot dry winds (${Math.round(c.temperature_2m)}°C, ${Math.round(c.relative_humidity_2m)}% RH). High brushfire risk.`,
        latitude: pLat,
        longitude: pLng,
        radiusMeters: 1000,
        color: '#f59e0b',
        source: 'Open-Meteo Fire-Weather',
      });
    }
  };

  evalWx(wxJson, lat, lng, 'Current Area');
  if (routeWxJson) evalWx(routeWxJson, checkLat, checkLng, 'Route Corridor');

  const disch = floodJson?.daily?.river_discharge?.[0];
  const dischMean = floodJson?.daily?.river_discharge_mean?.[0];
  let floodStatus = 'Normal';
  if (Number.isFinite(Number(disch)) && Number.isFinite(Number(dischMean)) && Number(dischMean) > 5) {
    const ratio = Number(disch) / Number(dischMean);
    if (ratio >= 2.5 && Number(disch) > 40) {
      floodStatus = `Surge (${ratio.toFixed(1)}x normal)`;
      hazards.push({
        id: 'om-river-flood',
        category: 'flood',
        severity: ratio >= 4 ? 'critical' : 'high',
        emoji: '🌊',
        title: 'River Flood Surge Warning',
        message: `River discharge is ${ratio.toFixed(1)}x above historical mean.`,
        latitude: lat,
        longitude: lng,
        radiusMeters: 1200,
        color: '#ef4444',
        source: 'Open-Meteo Flood API',
      });
    }
  }

  const quakeFeatures = Array.isArray(usgsJson?.features) ? usgsJson.features : [];
  for (const feat of quakeFeatures.slice(0, 3)) {
    const qCoords = feat?.geometry?.coordinates || [];
    const qLng = Number(qCoords[0]);
    const qLat = Number(qCoords[1]);
    const mag = Number(feat?.properties?.mag || 0);
    if (Number.isFinite(qLat) && Number.isFinite(qLng)) {
      const distKm = Math.round(haversineKm(lat, lng, qLat, qLng));
      hazards.push({
        id: `usgs-${feat.id || mag}`,
        category: 'earthquake',
        severity: mag >= 5.0 ? 'critical' : 'high',
        emoji: '🌋',
        title: `Earthquake M${mag.toFixed(1)} (${distKm} km away)`,
        message: `${feat?.properties?.place || 'Regional seismic event'} recorded ${distKm} km from your GPS.`,
        latitude: qLat,
        longitude: qLng,
        radiusMeters: 2500,
        color: '#ef4444',
        source: 'USGS Earthquake API',
      });
    }
  }

  const gdacsFeatures = Array.isArray(gdacsJson?.features) ? gdacsJson.features : [];
  let gdacsCountNearby = 0;
  for (const gf of gdacsFeatures) {
    const coords = gf?.geometry?.coordinates;
    if (!Array.isArray(coords) || coords.length < 2) continue;
    const gLng = Number(coords[0]);
    const gLat = Number(coords[1]);
    if (!Number.isFinite(gLat) || !Number.isFinite(gLng)) continue;
    const distKm = haversineKm(lat, lng, gLat, gLng);
    if (distKm <= 350) {
      gdacsCountNearby++;
      const evType = String(gf?.properties?.eventtype || 'FL').toUpperCase();
      const emoji = evType === 'WF' ? '🔥' : evType === 'EQ' ? '🌋' : evType === 'TC' ? '🌀' : '🌊';
      const cat = evType === 'WF' ? 'fire' : evType === 'EQ' ? 'earthquake' : 'flood';
      hazards.push({
        id: `gdacs-${gf?.properties?.eventid || gdacsCountNearby}`,
        category: cat,
        severity: String(gf?.properties?.alertlevel || '').toLowerCase() === 'red' ? 'critical' : 'high',
        emoji,
        title: `GDACS Alert: ${gf?.properties?.name || evType} (${Math.round(distKm)} km)`,
        message: String(gf?.properties?.htmldescription || '').replace(/<[^>]+>/g, '').slice(0, 140) || 'Active regional emergency advisory.',
        latitude: gLat,
        longitude: gLng,
        radiusMeters: 2500,
        color: '#ef4444',
        source: 'GDACS Disaster Feed',
      });
    }
  }

  const demoHazards = scenario ? buildScenarioHazards(lat, lng, scenario) : [];
  const allHazards = [...demoHazards, ...hazards];
  const hasCritical = allHazards.some((h) => h.severity === 'critical');
  const hasHigh = allHazards.some((h) => h.severity === 'high');

  return {
    success: true,
    weather,
    hazards: allHazards,
    overallLevel: hasCritical ? 'CRITICAL' : hasHigh ? 'WARNING' : allHazards.length > 0 ? 'ADVISORY' : 'SAFE',
    simulatedScenario: scenario || null,
    sources: {
      openMeteoWeather: Boolean(wxJson?.current),
      openMeteoFlood: floodStatus,
      usgsQuakesNearby: quakeFeatures.length,
      gdacsDisastersNearby: gdacsCountNearby,
      nasaFirms: 'Weather-based scan',
    },
    checkedAt: new Date().toISOString(),
  };
}

export async function scanEnvironmentalHazards({ coords = null, destCoords = null, scenario = '' } = {}) {
  let loc = coords || locationService.lastLocation;
  if (!loc || !Number.isFinite(Number(loc.latitude)) || !Number.isFinite(Number(loc.longitude))) {
    try {
      loc = await locationService.getCurrentLocation(false);
    } catch (_) {}
  }

  if (!loc || !Number.isFinite(Number(loc.latitude)) || !Number.isFinite(Number(loc.longitude))) {
    return null;
  }

  const lat = Number(loc.latitude);
  const lng = Number(loc.longitude);
  const destLat = destCoords && Number.isFinite(Number(destCoords.latitude)) ? Number(destCoords.latitude) : null;
  const destLng = destCoords && Number.isFinite(Number(destCoords.longitude)) ? Number(destCoords.longitude) : null;

  try {
    const params = {
      lat,
      lng,
      ...(destLat != null && destLng != null ? { destLat, destLng } : {}),
      ...(scenario ? { scenario } : {}),
    };
    const res = await apiClient.get(API_ENDPOINTS.HAZARDS_LIVE, { params, timeout: 22000 });
    const data = res?.data;
    if (data?.success && (data?.weather?.tempC != null || scenario)) {
      // If backend returned a valid simulated scenario without tempC, merge live weather from device if needed
      if (data?.weather?.tempC == null) {
        const direct = await directDeviceHazardScan({ lat, lng, destLat, destLng, scenario });
        return {
          ...data,
          weather: direct.weather,
          hazards: [...(data.hazards || []), ...direct.hazards.filter((h) => !String(h.id).startsWith('demo-'))],
          sources: direct.weather?.tempC != null ? direct.sources : data.sources,
        };
      }
      return data;
    }
  } catch (_) {}

  // Reliable direct-from-device Open-Meteo + USGS + GDACS fallback
  return directDeviceHazardScan({ lat, lng, destLat, destLng, scenario });
}

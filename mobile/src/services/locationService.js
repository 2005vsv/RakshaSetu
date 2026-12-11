import * as Location from 'expo-location';
import { Platform } from 'react-native';
import apiClient from './apiClient';
import { API_ENDPOINTS } from '../config/api';

function getGpsDistanceMeters(lat1, lng1, lat2, lng2) {
  const nLat1 = Number(lat1);
  const nLng1 = Number(lng1);
  const nLat2 = Number(lat2);
  const nLng2 = Number(lng2);
  if (
    !Number.isFinite(nLat1) ||
    !Number.isFinite(nLng1) ||
    !Number.isFinite(nLat2) ||
    !Number.isFinite(nLng2)
  ) {
    return Infinity;
  }
  const R = 6371000;
  const dLat = ((nLat2 - nLat1) * Math.PI) / 180;
  const dLng = ((nLng2 - nLng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((nLat1 * Math.PI) / 180) *
    Math.cos((nLat2 * Math.PI) / 180) *
    Math.sin(dLng / 2) *
    Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

class LocationService {
  constructor() {
    this.watcher = null;
    this.syncTimer = null;
    this.isTracking = false;
    this.lastLocation = null;
    this.lastSyncedLocation = null;
    this.onGeofenceWarning = null;
    this.listeners = new Set();
  }

  /**
   * Subscribe to live location updates across any screen (Map, Dashboard, SOS).
   * Automatically starts tracking if not already running.
   */
  subscribe(callback) {
    if (typeof callback === 'function') {
      this.listeners.add(callback);
      // Immediately pass last known location if available
      if (this.lastLocation) {
        try {
          callback(this.lastLocation);
        } catch (_) { }
      }
    }

    if (!this.isTracking) {
      this.startTracking();
    }

    return () => {
      if (typeof callback === 'function') {
        this.listeners.delete(callback);
      }
    };
  }

  /**
   * Alias for subscribe (Backwards and cross-screen compatibility)
   */
  subscribeLocationUpdates(callback) {
    return this.subscribe(callback);
  }

  async requestPermissions() {
    try {
      if (!Location || typeof Location.requestForegroundPermissionsAsync !== 'function') {
        return { granted: false, error: 'Location services unavailable on this device.' };
      }

      // Check existing permission first
      let { status, granted } = await Location.getForegroundPermissionsAsync();
      if (!granted && status !== 'granted') {
        const req = await Location.requestForegroundPermissionsAsync();
        status = req.status;
        granted = req.granted;
      }

      if (!granted && status !== 'granted') {
        return {
          granted: false,
          error: 'Location permission was denied. Please grant "Precise Location" in device settings.',
        };
      }

      // On Android, prompt the user to turn on GPS / Google Location Accuracy if disabled
      if (Platform.OS === 'android' && typeof Location.enableNetworkProviderAsync === 'function') {
        try {
          const provider = await Location.getProviderStatusAsync();
          if (!provider.locationServicesEnabled) {
            await Location.enableNetworkProviderAsync().catch(() => { });
          }
        } catch (_) { }
      }

      return { granted: true, background: false };
    } catch (e) {
      return { granted: false, error: e.message };
    }
  }

  /**
   * Get fresh GPS coordinates with highest precision (BestForNavigation).
   * @param {boolean} highAccuracy - Force satellite GPS fix over cached/cell tower data
   */
  async getCurrentLocation(highAccuracy = true) {
    try {
      const perm = await this.requestPermissions();
      if (!perm.granted) {
        return null;
      }

      if (typeof Location.getCurrentPositionAsync === 'function') {
        const accuracyLevel = highAccuracy
          ? (Location.Accuracy?.BestForNavigation ?? Location.Accuracy?.Highest ?? 6)
          : (Location.Accuracy?.High ?? 4);

        const loc = await Location.getCurrentPositionAsync({
          accuracy: accuracyLevel,
          mayShowUserSettingsDialog: true,
        });

        if (loc?.coords) {
          this.lastLocation = loc.coords;
          return loc.coords;
        }
      }
      return null;
    } catch (e) {
      console.warn('High precision satellite GPS lock timed out, checking last known position:', e.message);
      try {
        if (typeof Location.getLastKnownPositionAsync === 'function') {
          const last = await Location.getLastKnownPositionAsync({
            maxAge: 60000,
          });
          if (last?.coords) {
            this.lastLocation = last.coords;
            return last.coords;
          }
        }
      } catch (_) { }
      return null;
    }
  }

  async syncLocationToServer(coords) {
    if (!coords || !Number.isFinite(Number(coords.latitude)) || !Number.isFinite(Number(coords.longitude))) {
      return null;
    }

    try {
      const accuracy = Number.isFinite(Number(coords.accuracy)) && Number(coords.accuracy) >= 0
        ? Math.round(Number(coords.accuracy))
        : null;
      const speed = Number.isFinite(Number(coords.speed)) && Number(coords.speed) >= 0
        ? Math.round(Number(coords.speed))
        : null;

      let batSnap = null;
      try {
        batSnap = require('./batteryMonitorService').batteryMonitorService?.lastSnapshot || null;
      } catch (_) {}

      const response = await apiClient.post(API_ENDPOINTS.LOCATIONS, {
        latitude: Number(coords.latitude),
        longitude: Number(coords.longitude),
        accuracy,
        speed,
        ...(typeof batSnap?.percent === 'number'
          ? { batteryPercent: batSnap.percent, isCharging: Boolean(batSnap.isCharging) }
          : {}),
        recordedAt: new Date().toISOString(),
      });

      this.lastSyncedLocation = {
        latitude: Number(coords.latitude),
        longitude: Number(coords.longitude),
        accuracy,
      };

      // The backend returns { point, alerts: warnings } if a geofence danger zone was breached
      const warnings = response.data?.alerts || response.data?.warnings || [];
      if (warnings.length && this.onGeofenceWarning) {
        this.onGeofenceWarning(warnings);
      }

      return response.data;
    } catch (e) {
      console.warn('Failed to sync location to RakshaSetu server:', e.message);
      return null;
    }
  }

  async startTracking(callback, intervalMs = 4000) {
    if (typeof callback === 'function') {
      this.listeners.add(callback);
      if (this.lastLocation) {
        try { callback(this.lastLocation); } catch (_) { }
      }
    }

    if (this.isTracking) return;

    try {
      const perm = await this.requestPermissions();
      if (!perm.granted) return;

      if (typeof Location.watchPositionAsync !== 'function') return;

      this.isTracking = true;

      this.watcher = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy?.BestForNavigation ?? Location.Accuracy?.Highest ?? 6,
          timeInterval: Math.max(4000, Number(intervalMs) || 4000),
          distanceInterval: 10, // Only emit after moving at least 10m to prevent stationary jitter
          mayShowUserSettingsDialog: true,
        },
        async (location) => {
          if (location?.coords) {
            const next = location.coords;
            const prev = this.lastLocation;

            if (prev) {
              const prevAcc = Number(prev.accuracy) || 25;
              const nextAcc = Number(next.accuracy) || 25;
              const movedMeters = getGpsDistanceMeters(
                prev.latitude,
                prev.longitude,
                next.latitude,
                next.longitude
              );
              const speedMps = Number.isFinite(Number(next.speed)) ? Math.max(0, Number(next.speed)) : 0;

              // Drop noisy Wi-Fi / cell-tower bounces whenever we already have a sharp GPS lock
              if (prevAcc <= 22 && nextAcc > 32) {
                return;
              }
              // Drop sudden impossible teleport spikes (>150m jump with <1m/s speed and coarse accuracy)
              if (movedMeters > 150 && nextAcc > 25 && speedMps < 1.5) {
                return;
              }

              // Keep pin steady when stationary, but allow accuracy improvements (e.g. 36m -> 15m -> 5m)
              const minMoveThreshold = Math.max(10, Math.min(nextAcc * 0.7, 20));
              const betterAccuracyFix = nextAcc <= prevAcc - 3 && prevAcc > 8;
              if (movedMeters < minMoveThreshold && speedMps < 1.0 && !betterAccuracyFix) {
                return;
              }
            }

            this.lastLocation = next;
            for (const listener of this.listeners) {
              try {
                listener(next);
              } catch (err) {
                console.warn('Location listener error:', err);
              }
            }
            await this.syncLocationToServer(next);
          }
        }
      );

      // Heartbeat retry: ensure Admin always matches latest phone coordinates even after brief network drops
      if (this.syncTimer) clearInterval(this.syncTimer);
      this.syncTimer = setInterval(() => {
        if (!this.lastLocation) return;
        const synced = this.lastSyncedLocation;
        const dist = synced
          ? getGpsDistanceMeters(
            synced.latitude,
            synced.longitude,
            this.lastLocation.latitude,
            this.lastLocation.longitude
          )
          : Infinity;
        if (dist >= 3) {
          this.syncLocationToServer(this.lastLocation).catch(() => { });
        }
      }, 6000);
    } catch (e) {
      console.warn('Failed to start watchPosition:', e.message);
      this.isTracking = false;
    }
  }

  stopTracking() {
    try {
      if (this.syncTimer) {
        clearInterval(this.syncTimer);
        this.syncTimer = null;
      }
      if (this.watcher && typeof this.watcher.remove === 'function') {
        this.watcher.remove();
      }
    } catch (_) { }
    this.watcher = null;
    this.isTracking = false;
  }
}

export const locationService = new LocationService();
export default locationService;

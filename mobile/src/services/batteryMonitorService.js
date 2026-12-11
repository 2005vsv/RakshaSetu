import AsyncStorage from '@react-native-async-storage/async-storage';
import apiClient from './apiClient';
import { API_ENDPOINTS } from '../config/api';
import locationService from './locationService';
import notificationService from './notificationService';

let Battery = null;
try {
  Battery = require('expo-battery');
} catch (_) {
  Battery = null;
}

const LOW_BATTERY_SENT_KEY = '@rakshasetu_low_battery_sent_at';
export const LOW_BATTERY_THRESHOLD_PERCENT = 5;
export const BATTERY_RESET_THRESHOLD_PERCENT = 15;

class BatteryMonitorService {
  constructor() {
    this.isRunning = false;
    this.isSending = false;
    this.levelSub = null;
    this.stateSub = null;
    this.pollTimer = null;
    this.listeners = new Set();
    this.lastSnapshot = {
      available: Boolean(Battery),
      percent: null,
      isCharging: false,
      armed: true,
      beaconSentForEpisode: false,
      lastSentAt: null,
    };
  }

  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    this.listeners.add(fn);
    try {
      fn({ ...this.lastSnapshot });
    } catch (_) {}
    return () => {
      this.listeners.delete(fn);
    };
  }

  _emit() {
    const snap = { ...this.lastSnapshot };
    for (const fn of this.listeners) {
      try {
        fn(snap);
      } catch (_) {}
    }
  }

  async _getBestLocationFast() {
    if (
      locationService.lastLocation &&
      Number.isFinite(Number(locationService.lastLocation.latitude)) &&
      Number.isFinite(Number(locationService.lastLocation.longitude))
    ) {
      return locationService.lastLocation;
    }

    try {
      const quickFix = await Promise.race([
        locationService.getCurrentLocation(false),
        new Promise((resolve) => setTimeout(() => resolve(null), 3500)),
      ]);
      if (quickFix?.latitude && quickFix?.longitude) {
        return quickFix;
      }
    } catch (_) {}

    return locationService.lastLocation || null;
  }

  async _readDeviceBattery() {
    if (!Battery || typeof Battery.getBatteryLevelAsync !== 'function') {
      return { available: false, percent: null, isCharging: false };
    }

    try {
      const [rawLevel, rawState] = await Promise.all([
        Battery.getBatteryLevelAsync().catch(() => -1),
        typeof Battery.getBatteryStateAsync === 'function'
          ? Battery.getBatteryStateAsync().catch(() => null)
          : Promise.resolve(null),
      ]);

      const percent =
        typeof rawLevel === 'number' && rawLevel >= 0 && rawLevel <= 1
          ? Math.round(rawLevel * 100)
          : null;

      const chargingState = Battery.BatteryState?.CHARGING ?? 2;
      const fullState = Battery.BatteryState?.FULL ?? 3;
      const isCharging = rawState === chargingState || rawState === fullState;

      return { available: true, percent, isCharging };
    } catch (_) {
      return { available: false, percent: null, isCharging: false };
    }
  }

  async _evaluateLevel(percent, isCharging) {
    const sentFlag = await AsyncStorage.getItem(LOW_BATTERY_SENT_KEY).catch(() => null);
    let beaconSentForEpisode = Boolean(sentFlag);

    // Rearm automatically once battery is charged back above 15%
    if (typeof percent === 'number' && percent >= BATTERY_RESET_THRESHOLD_PERCENT && sentFlag) {
      await AsyncStorage.removeItem(LOW_BATTERY_SENT_KEY).catch(() => {});
      beaconSentForEpisode = false;
    }

    this.lastSnapshot = {
      ...this.lastSnapshot,
      available: Boolean(Battery),
      percent,
      isCharging: Boolean(isCharging),
      armed: !beaconSentForEpisode,
      beaconSentForEpisode,
    };
    this._emit();

    if (typeof percent === 'number') {
      const changed =
        this._lastSyncedPercent !== percent ||
        this._lastSyncedCharging !== Boolean(isCharging);
      const stale = !this._lastSyncedAt || Date.now() - this._lastSyncedAt > 20000;
      if (changed || stale) {
        this.syncBatteryToServer(false, percent, Boolean(isCharging)).catch(() => {});
      }
    }

    if (
      typeof percent === 'number' &&
      percent > 0 &&
      percent <= LOW_BATTERY_THRESHOLD_PERCENT &&
      !isCharging &&
      !beaconSentForEpisode &&
      !this.isSending
    ) {
      try {
        await this.triggerLowBatteryBeacon({ batteryPercent: percent, isSimulation: false });
      } catch (err) {
        console.warn('[BatteryMonitor] Auto beacon failed:', err.message);
      }
    }
  }

  async start() {
    if (this.isRunning) return;
    this.isRunning = true;

    const initial = await this._readDeviceBattery();
    await this._evaluateLevel(initial.percent, initial.isCharging);

    if (Battery && typeof Battery.addBatteryLevelListener === 'function') {
      try {
        this.levelSub = Battery.addBatteryLevelListener(async ({ batteryLevel }) => {
          const percent =
            typeof batteryLevel === 'number' && batteryLevel >= 0 && batteryLevel <= 1
              ? Math.round(batteryLevel * 100)
              : null;
          const state =
            typeof Battery.getBatteryStateAsync === 'function'
              ? await Battery.getBatteryStateAsync().catch(() => null)
              : null;
          const isCharging =
            state === (Battery.BatteryState?.CHARGING ?? 2) ||
            state === (Battery.BatteryState?.FULL ?? 3);
          await this._evaluateLevel(percent, isCharging);
        });
      } catch (_) {}
    }

    if (Battery && typeof Battery.addBatteryStateListener === 'function') {
      try {
        this.stateSub = Battery.addBatteryStateListener(async ({ batteryState }) => {
          const isCharging =
            batteryState === (Battery.BatteryState?.CHARGING ?? 2) ||
            batteryState === (Battery.BatteryState?.FULL ?? 3);
          const fresh = await this._readDeviceBattery();
          await this._evaluateLevel(fresh.percent, isCharging);
        });
      } catch (_) {}
    }

    // Fallback check every 30s in case Android OS throttles listener events at ultra-low power
    this.pollTimer = setInterval(async () => {
      if (!this.isRunning) return;
      const fresh = await this._readDeviceBattery();
      await this._evaluateLevel(fresh.percent, fresh.isCharging);
    }, 30000);
  }

  stop() {
    this.isRunning = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    try {
      this.levelSub?.remove?.();
    } catch (_) {}
    try {
      this.stateSub?.remove?.();
    } catch (_) {}
    this.levelSub = null;
    this.stateSub = null;
  }

  async refreshSnapshot() {
    const fresh = await this._readDeviceBattery();
    await this._evaluateLevel(fresh.percent, fresh.isCharging);
    return { ...this.lastSnapshot };
  }

  async syncBatteryToServer(force = false, overridePercent = null, overrideCharging = null) {
    let percent = overridePercent;
    let isCharging = overrideCharging;
    if (typeof percent !== 'number') {
      const fresh = await this._readDeviceBattery();
      percent = fresh.percent;
      isCharging = fresh.isCharging;
    }
    if (typeof percent !== 'number') return null;

    if (!force && this._lastSyncedAt && Date.now() - this._lastSyncedAt < 8000 && this._lastSyncedPercent === percent) {
      return null;
    }

    this._lastSyncedPercent = percent;
    this._lastSyncedCharging = Boolean(isCharging);
    this._lastSyncedAt = Date.now();
    try {
      const res = await apiClient.post(API_ENDPOINTS.LOCATIONS_BATTERY, {
        batteryPercent: percent,
        isCharging: Boolean(isCharging),
      });
      return res.data;
    } catch (_) {
      return null;
    }
  }

  async triggerLowBatteryBeacon({ batteryPercent, isSimulation = false } = {}) {
    if (this.isSending) {
      throw new Error('Low battery beacon is already transmitting.');
    }
    this.isSending = true;

    try {
      const fresh = batteryPercent == null ? await this._readDeviceBattery() : null;
      const pct =
        typeof batteryPercent === 'number'
          ? Math.max(1, Math.min(100, Math.round(batteryPercent)))
          : fresh?.percent ?? 4;

      const coords = await this._getBestLocationFast();
      const payload = {
        batteryPercent: pct,
        isSimulation: Boolean(isSimulation),
        location: coords
          ? {
              latitude: coords.latitude,
              longitude: coords.longitude,
              accuracy: coords.accuracy ?? null,
            }
          : undefined,
      };

      const res = await apiClient.post(API_ENDPOINTS.LOW_BATTERY_BEACON, payload, { timeout: 12000 });
      const data = res.data || {};

      if (!isSimulation) {
        const nowIso = new Date().toISOString();
        await AsyncStorage.setItem(LOW_BATTERY_SENT_KEY, nowIso).catch(() => {});
        this.lastSnapshot = {
          ...this.lastSnapshot,
          armed: false,
          beaconSentForEpisode: true,
          lastSentAt: nowIso,
        };
      } else {
        this.lastSnapshot = {
          ...this.lastSnapshot,
          lastSentAt: new Date().toISOString(),
        };
      }
      this._emit();

      notificationService
        .showNotification({
          title: '🔋 Low Battery Final Beacon Sent',
          body:
            data.message ||
            `Admin & ${data.contactsNotified || 0} emergency contact(s) notified at ${pct}% battery.`,
          data: { screen: 'AlertsTab' },
          isEmergency: true,
        })
        .catch(() => {});

      return data;
    } finally {
      this.isSending = false;
    }
  }
}

export const batteryMonitorService = new BatteryMonitorService();
export default batteryMonitorService;

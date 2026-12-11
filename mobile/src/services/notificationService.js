import * as Notifications from 'expo-notifications';
import { Platform, Linking, NativeModules } from 'react-native';
import apiClient, { getStoredBaseUrl, getStoredToken, getStoredUser } from './apiClient';
import { API_ENDPOINTS } from '../config/api';

const EAS_PROJECT_ID = '70a58dc7-d3f7-4d93-8d50-11d017af4c81';

// Configure notification behavior when app is in foreground
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    priority: Notifications.AndroidNotificationPriority.MAX,
  }),
});

class NotificationService {
  constructor() {
    this.isInitialized = false;
    this.navigationRef = null;
    this.expoPushToken = null;
  }

  setNavigationRef(ref) {
    this.navigationRef = ref;
  }

  async initialize() {
    if (this.isInitialized) return;

    try {
      if (Platform.OS === 'android' && typeof Notifications.setNotificationChannelAsync === 'function') {
        try {
          await Notifications.setNotificationChannelAsync('rakshasetu_alerts', {
            name: 'RakshaSetu Safety Alerts',
            importance: Notifications.AndroidImportance.MAX,
            vibrationPattern: [0, 250, 250, 250],
            lightColor: '#0284c7',
            sound: 'default',
            enableVibrate: true,
            showBadge: true,
          });

          await Notifications.setNotificationChannelAsync('rakshasetu_emergency', {
            name: 'RakshaSetu Emergency & Police',
            importance: Notifications.AndroidImportance.MAX,
            vibrationPattern: [0, 500, 200, 500],
            lightColor: '#ef4444',
            sound: 'default',
            enableVibrate: true,
            showBadge: true,
          });
        } catch (_) {
          // Channel setup can throw inside Expo Go on newer Android SDKs; continue safely
        }
      }

      const { status: existingStatus } = await Notifications.getPermissionsAsync();
      let finalStatus = existingStatus;
      if (existingStatus !== 'granted') {
        const { status } = await Notifications.requestPermissionsAsync();
        finalStatus = status;
      }

      if (finalStatus !== 'granted') {
        console.log('[NotificationService] Push notification permission not granted');
      }

      // Add response listener when user taps the notification
      Notifications.addNotificationResponseReceivedListener((response) => {
        const data = response?.notification?.request?.content?.data;
        if (data?.action === 'APP_UPDATE') {
          Linking.openURL(data.url || 'https://github.com/2005vsv/RakshaSetu/releases/download/v1.0.1/RakshaSetu.apk').catch(() => {});
          return;
        }
        if (data?.screen && this.navigationRef) {
          try {
            const screen = data.screen;
            if (screen === 'Sos' || screen === 'SosTab') {
              this.navigationRef.navigate('App', { screen: 'SosTab' });
            } else if (screen === 'Alerts' || screen === 'AlertsTab') {
              this.navigationRef.navigate('App', { screen: 'Home', params: { screen: 'AlertsTab' } });
            } else if (screen === 'Map' || screen === 'MapTab' || screen === 'SafetyMap') {
              this.navigationRef.navigate('App', { screen: 'MapTab' });
            } else if (screen === 'Support' || screen === 'SupportScreen') {
              this.navigationRef.navigate('App', { screen: 'Home', params: { screen: 'SupportScreen' } });
            } else {
              this.navigationRef.navigate(screen, data.params || {});
            }
          } catch (navErr) {
            console.error('[NotificationService] Navigation error on notification tap:', navErr);
          }
        }
      });

      this.isInitialized = true;
    } catch (err) {
      console.warn('[NotificationService] Initialization error:', err.message);
    }
  }

  async showNotification({ title, body, data = {}, isEmergency = false }) {
    try {
      await this.initialize();
      await Notifications.scheduleNotificationAsync({
        content: {
          title: String(title || 'RakshaSetu Alert'),
          body: String(body || 'Important safety update available.'),
          data,
          sound: 'default',
          priority: Notifications.AndroidNotificationPriority.MAX,
          channelId: isEmergency ? 'rakshasetu_emergency' : 'rakshasetu_alerts',
          vibrate: isEmergency ? [0, 500, 200, 500] : [0, 250, 250, 250],
        },
        trigger: null, // deliver immediately to Android notification bar
      });
    } catch (e) {
      console.error('[NotificationService] Error scheduling notification:', e);
    }
  }

  markEventSeen(eventId) {
    try {
      if (Platform.OS === 'android' && eventId && NativeModules?.SafetyMonitorModule?.markEventSeen) {
        NativeModules.SafetyMonitorModule.markEventSeen(String(eventId));
      }
    } catch (_) {}
  }

  async startBackgroundMonitor() {
    try {
      await this.initialize();
      if (Platform.OS !== 'android') return;
      const mod = NativeModules?.SafetyMonitorModule;
      if (!mod || typeof mod.startMonitor !== 'function') return;

      const [baseUrl, token, user] = await Promise.all([
        getStoredBaseUrl(),
        getStoredToken(),
        getStoredUser(),
      ]);
      const uid = String(user?._id || user?.id || '');
      if (baseUrl && token) {
        mod.startMonitor(String(baseUrl), String(token), uid);
      }
    } catch (err) {
      console.warn('[NotificationService] Background monitor start note:', err?.message);
    }
  }

  stopBackgroundMonitor() {
    try {
      if (Platform.OS === 'android' && NativeModules?.SafetyMonitorModule?.stopMonitor) {
        NativeModules.SafetyMonitorModule.stopMonitor();
      }
    } catch (_) {}
  }

  async registerPushTokenWithBackend() {
    try {
      await this.initialize();
      if (typeof Notifications.getExpoPushTokenAsync !== 'function') return null;
      const tokenObj = await Notifications.getExpoPushTokenAsync({ projectId: EAS_PROJECT_ID });
      const pushToken = tokenObj?.data;
      if (!pushToken) return null;
      this.expoPushToken = pushToken;
      await apiClient.post(API_ENDPOINTS.PUSH_TOKEN, { token: pushToken });
      return pushToken;
    } catch (_) {
      // Safe fallback: native SafetyMonitorService handles closed-app alerts when FCM is absent
      return null;
    }
  }
}

export const notificationService = new NotificationService();
export default notificationService;

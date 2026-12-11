import { Platform } from 'react-native';

// Live production Render cloud backend:
export const PRODUCTION_RENDER_URL = 'https://rakshasetu-backend-4775.onrender.com';

// Set to true when testing outside on mobile data (cellular 4G/5G) or remote networks:
// TEMPORARY LOCAL TEST TUNNEL (switch back to PRODUCTION_RENDER_URL before pushing to GitHub):
export const USE_TUNNEL = false;
export const PUBLIC_TUNNEL_URL = 'https://wider-surrey-arab-browse.trycloudflare.com';

// Current PC Wi-Fi IP and backend port (for same local Wi-Fi network):
export const PC_WIFI_IP = '192.168.1.2';
export const BACKEND_PORT = '5001';

export const getDefaultBaseUrl = () => {
  if (Platform.OS === 'web') {
    return `http://localhost:${BACKEND_PORT}`;
  }
  if (USE_TUNNEL && PUBLIC_TUNNEL_URL) {
    return PUBLIC_TUNNEL_URL;
  }
  return PRODUCTION_RENDER_URL;
};

export const API_ENDPOINTS = {
  // Auth
  TOURIST_LOGIN: '/auth/tourist-login',
  ADMIN_LOGIN: '/auth/login',
  REGISTER: '/auth/register',
  DEMO_LOGIN: '/auth/demo-login',
  ME: '/auth/me',
  FORGOT_PASSWORD: '/auth/forgot-password',
  RESET_PASSWORD: '/auth/reset-password',
  PUSH_TOKEN: '/auth/push-token',
  LOGOUT: '/auth/logout',

  // Locations & Geofence
  LOCATIONS: '/locations',
  LOCATIONS_BATTERY: '/locations/battery',
  ZONES: '/zones',
  SAFE_HAVENS: '/locations/safe-havens',
  ROUTE: '/locations/route',

  // Emergency SOS & Incidents
  INCIDENTS: '/incidents',
  SOS: '/incidents/sos',
  OFFLINE_BEACON: '/incidents/offline-beacon',
  LOW_BATTERY_BEACON: '/incidents/low-battery',
  CANCEL_INCIDENT: (id) => `/incidents/${id}/cancel`,

  // Alerts & Safety Info
  ALERTS: '/alerts',
  HAZARDS_LIVE: '/hazards/live',
  TRAFFIC_INCIDENTS: '/traffic/incidents',
  CLEAR_TRAFFIC_INCIDENT: (id) => `/traffic/incidents/${id}/clear`,
  ACTIVE_RESPONDER: '/incidents/active-responder',
  RESPONDER_STEP: (id) => `/incidents/${id}/responder-step`,
  ANNOUNCEMENTS: '/announcements',
  SUPPORT: '/support',
  UPDATES_CHECK: '/updates/check',

  // Trips
  TRIPS: '/trips',
  TRIP_DETAIL: (id) => `/trips/${id}`,
  TRIP_SHADOW_LINK: (id) => `/trips/${id}/shadow-link`,

  // Raksha AI Assistant
  CHAT_ASSISTANT: '/chat/assistant',
  CHAT_INITIAL_STATUS: '/chat/initial-status',
  CHAT_TRANSCRIBE: '/chat/transcribe',
};

export default {
  PC_WIFI_IP,
  BACKEND_PORT,
  getDefaultBaseUrl,
  API_ENDPOINTS,
};

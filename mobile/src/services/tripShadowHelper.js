import { Share, Alert, Linking } from 'react-native';
import apiClient from './apiClient';
import { API_ENDPOINTS } from '../config/api';
import batteryMonitorService from './batteryMonitorService';
import locationService from './locationService';

/**
 * Generates a temporary encrypted Guardian Angel live tracking link
 * and opens the native WhatsApp / SMS share sheet.
 */
export async function shareTripShadow(trip, options = {}) {
  const tripId = trip?._id || trip?.id;
  if (!tripId) {
    throw new Error('Please register or select an active trip first.');
  }

  // Push latest GPS + battery telemetry immediately before family opens the dashboard
  try {
    await batteryMonitorService.syncBatteryToServer(true);
  } catch (_) {}
  try {
    if (locationService.lastLocation) {
      await locationService.syncLocationToServer(locationService.lastLocation);
    }
  } catch (_) {}

  const res = await apiClient.post(API_ENDPOINTS.TRIP_SHADOW_LINK(tripId), {
    startCoords: options.startCoords || undefined,
    destCoords: options.destCoords || undefined,
  });

  const { shareUrl, shadowToken, trip: updatedTrip } = res.data || {};
  if (!shareUrl) {
    throw new Error('Server did not return a live shadow link.');
  }

  const routeLine = trip?.startPoint
    ? `${trip.startPoint} ➔ ${trip.destination}`
    : trip?.destination || 'Live Trip';

  const message =
    `🛡️ Guardian Angel • Live Trip Shadow\n` +
    `Track my live journey (${routeLine}) directly in your browser (no app install needed):\n\n` +
    `${shareUrl}\n\n` +
    `Shows live road location, safety corridor status, phone battery % & ETA.`;

  try {
    await Share.share({
      title: `Track Trip: ${routeLine}`,
      message,
      url: shareUrl,
    });
  } catch (_) {
    // Even if user dismisses native share sheet, let them preview or send via WhatsApp
  }

  return { shareUrl, shadowToken, trip: updatedTrip };
}

export function promptShadowLinkActions(shareUrl, routeLabel = 'your trip') {
  if (!shareUrl) return;
  Alert.alert(
    '🛡️ Encrypted Shadow Link Ready',
    `Temporary link created for ${routeLabel}:\n\n${shareUrl}`,
    [
      { text: 'Done', style: 'cancel' },
      {
        text: 'Preview in Browser',
        onPress: () => Linking.openURL(shareUrl).catch(() => {}),
      },
      {
        text: 'Send via WhatsApp',
        onPress: () => {
          const text = encodeURIComponent(
            `🛡️ Track my live journey (${routeLabel}) on Guardian Angel (no app needed): ${shareUrl}`
          );
          Linking.openURL(`https://wa.me/?text=${text}`).catch(() => {});
        },
      },
    ]
  );
}

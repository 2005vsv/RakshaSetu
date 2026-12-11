const express = require('express');
const router = express.Router();
const Announcement = require('../models/Announcement');

// Current official release configuration
const APP_RELEASE_CONFIG = {
  latestVersion: '1.0.5',
  latestVersionCode: 6,
  minSupportedVersion: '1.0.0',
  title: 'RakshaSetu v1.0.5 Standalone APK',
  releaseDate: 'December 2026',
  releaseNotes: [
    '🔔 Background Real-Time Alerts: Wakes your phone for IoT disasters, geofence alerts & Police dispatch even when the app is closed.',
    '🛰️ Live Weather & Multi-Source Disaster Radar: Open-Meteo storms/fog/ghat landslides, river floods, USGS earthquakes & wildfire radar.',
    '🚦 Live Road Traffic, Crowd Jam Detection & Auto-Detour: Red/Amber/Green road coloring, Waze-style pins & Police approach ETA.',
    '🛡️ Guardian Angel Live Shadow & Low Battery Beacon: No-app family live tracking link & automatic 4% battery distress beacon.',
    '🗺️ Map Search, Saved Labels & Satellite View: Instant place search, saved safe spots, area safety check & manual WKT geofences.'
  ],
  downloadUrl: 'https://github.com/2005vsv/RakshaSetu/releases/download/v1.0.5/RakshaSetu.apk',
  releasePageUrl: 'https://github.com/2005vsv/RakshaSetu/releases/tag/v1.0.5',
  forceUpdate: false,
};

/**
 * GET /updates/check
 * Returns the latest version info and download link
 */
router.get('/check', (_req, res) => {
  res.json({
    success: true,
    ...APP_RELEASE_CONFIG,
  });
});

/**
 * POST /updates/broadcast
 * Broadcasts an app update notification to all connected tourists
 */
router.post('/broadcast', async (req, res) => {
  try {
    const io = req.app.get('io');
    const updatePayload = {
      ...APP_RELEASE_CONFIG,
      broadcastedAt: new Date().toISOString(),
    };

    // 1. Broadcast over Socket.IO to all connected mobile clients
    if (io) {
      io.emit('app:update', updatePayload);
      io.emit('announcement:new', {
        title: '🚀 RakshaSetu v1.0.2 Update Available',
        message: 'A new update fixing the version display, keyboard issues, place search suggestions, and enhanced AI is ready. Tap to download!',
        severity: 'info',
        createdAt: new Date().toISOString(),
      });
    }

    // 2. Also record in Announcements collection for persistence
    try {
      await Announcement.create({
        title: '🚀 RakshaSetu App Update Available (v1.0.2)',
        message: 'New release v1.0.2 is available with version display fix, keyboard fixes, place search suggestions & AI upgrades. Please update your app.',
        category: 'general',
        isActive: true,
      });
    } catch (_) {}

    res.json({
      success: true,
      message: 'App update notification successfully broadcast to all mobile users.',
      updatePayload,
    });
  } catch (error) {
    console.error('Update broadcast error:', error);
    res.status(500).json({ success: false, error: 'Could not broadcast update' });
  }
});

module.exports = router;


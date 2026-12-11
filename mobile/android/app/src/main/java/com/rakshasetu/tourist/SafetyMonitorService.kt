package com.rakshasetu.tourist

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.media.RingtoneManager
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

class SafetyMonitorService : Service() {

  companion object {
    const val PREFS_NAME = "rakshasetu_bg_prefs"
    const val KEY_BASE_URL = "base_url"
    const val KEY_TOKEN = "jwt_token"
    const val KEY_USER_ID = "user_id"
    const val KEY_LAST_TS = "last_seen_ts"
    const val KEY_SEEN_IDS = "seen_event_ids"

    private const val CHANNEL_MONITOR = "rakshasetu_monitor_bg"
    private const val CHANNEL_ALERTS = "rakshasetu_alerts"
    private const val CHANNEL_EMERGENCY = "rakshasetu_emergency"
    private const val FOREGROUND_ID = 41001

    @Volatile
    var isAppInForeground: Boolean = false

    fun start(context: Context) {
      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      val token = prefs.getString(KEY_TOKEN, "") ?: ""
      if (token.isBlank()) return

      val intent = Intent(context, SafetyMonitorService::class.java)
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
      } catch (_: Throwable) {
      }
    }

    fun stop(context: Context) {
      try {
        context.stopService(Intent(context, SafetyMonitorService::class.java))
      } catch (_: Throwable) {
      }
    }

    fun markSeen(context: Context, eventId: String) {
      if (eventId.isBlank()) return
      synchronized(this) {
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(KEY_SEEN_IDS, "") ?: ""
        val list = raw.split("|").filter { it.isNotBlank() }.toMutableList()
        if (!list.contains(eventId)) {
          list.add(eventId)
          val trimmed = if (list.size > 150) list.takeLast(150) else list
          prefs.edit().putString(KEY_SEEN_IDS, trimmed.joinToString("|")).apply()
        }
      }
    }
  }

  private var scheduler: ScheduledExecutorService? = null

  override fun onCreate() {
    super.onCreate()
    ensureChannels()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    ensureChannels()
    val notification = buildServiceNotification()
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        startForeground(FOREGROUND_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      } else {
        startForeground(FOREGROUND_ID, notification)
      }
    } catch (_: Throwable) {
      try {
        startForeground(FOREGROUND_ID, notification)
      } catch (_: Throwable) {
      }
    }

    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    if ((prefs.getString(KEY_TOKEN, "") ?: "").isBlank()) {
      stopSelf()
      return START_NOT_STICKY
    }

    if (scheduler == null || scheduler!!.isShutdown) {
      scheduler = Executors.newSingleThreadScheduledExecutor()
      scheduler?.scheduleWithFixedDelay({
        try {
          pollBackgroundFeed()
        } catch (_: Throwable) {
        }
      }, 4, 10, TimeUnit.SECONDS)
    }

    return START_STICKY
  }

  override fun onDestroy() {
    try {
      scheduler?.shutdownNow()
    } catch (_: Throwable) {
    }
    scheduler = null
    super.onDestroy()
  }

  override fun onBind(intent: Intent?): IBinder? = null

  private fun ensureChannels() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

    if (nm.getNotificationChannel(CHANNEL_MONITOR) == null) {
      val bgChannel = NotificationChannel(
        CHANNEL_MONITOR,
        "RakshaSetu Live Safety Monitor",
        NotificationManager.IMPORTANCE_MIN
      ).apply {
        description = "Keeps emergency hazard & Police alerts active when the app is closed"
        setShowBadge(false)
        setSound(null, null)
        enableVibration(false)
      }
      nm.createNotificationChannel(bgChannel)
    }

    if (nm.getNotificationChannel(CHANNEL_ALERTS) == null) {
      val alertChannel = NotificationChannel(
        CHANNEL_ALERTS,
        "RakshaSetu Safety Alerts",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        enableLights(true)
        lightColor = Color.parseColor("#0284c7")
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 250, 250, 250)
      }
      nm.createNotificationChannel(alertChannel)
    }

    if (nm.getNotificationChannel(CHANNEL_EMERGENCY) == null) {
      val emergencyChannel = NotificationChannel(
        CHANNEL_EMERGENCY,
        "RakshaSetu Emergency & Police",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        enableLights(true)
        lightColor = Color.parseColor("#ef4444")
        enableVibration(true)
        vibrationPattern = longArrayOf(0, 500, 200, 500)
      }
      nm.createNotificationChannel(emergencyChannel)
    }
  }

  private fun buildServiceNotification(): Notification {
    val openIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
    }
    val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    val pending = PendingIntent.getActivity(this, 0, openIntent, pendingFlags)

    val smallIcon = resources.getIdentifier("notification_icon", "drawable", packageName)
      .takeIf { it != 0 } ?: applicationInfo.icon

    return NotificationCompat.Builder(this, CHANNEL_MONITOR)
      .setContentTitle("RakshaSetu Live Safety Active")
      .setContentText("Monitoring hazard zones, IoT disasters & Police updates")
      .setSmallIcon(smallIcon)
      .setContentIntent(pending)
      .setOngoing(true)
      .setSilent(true)
      .setPriority(NotificationCompat.PRIORITY_MIN)
      .build()
  }

  private fun pollBackgroundFeed() {
    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val baseUrl = (prefs.getString(KEY_BASE_URL, "") ?: "").trim().trimEnd('/')
    val token = (prefs.getString(KEY_TOKEN, "") ?: "").trim()
    if (baseUrl.isBlank() || token.isBlank()) return

    var lastTs = prefs.getLong(KEY_LAST_TS, 0L)
    if (lastTs <= 0L) {
      lastTs = System.currentTimeMillis() - 60_000L
      prefs.edit().putLong(KEY_LAST_TS, lastTs).apply()
    }

    val url = URL("$baseUrl/alerts/bg-feed?since=$lastTs")
    val conn = (url.openConnection() as HttpURLConnection).apply {
      requestMethod = "GET"
      connectTimeout = 10000
      readTimeout = 15000
      setRequestProperty("Authorization", "Bearer $token")
      setRequestProperty("X-Portal", "tourist")
      setRequestProperty("Accept", "application/json")
    }

    val code = conn.responseCode
    if (code == 401 || code == 403) {
      conn.disconnect()
      return
    }
    if (code !in 200..299) {
      conn.disconnect()
      return
    }

    val body = BufferedReader(InputStreamReader(conn.inputStream)).use { it.readText() }
    conn.disconnect()

    val json = JSONObject(body)
    val events = json.optJSONArray("events") ?: return

    val seenRaw = prefs.getString(KEY_SEEN_IDS, "") ?: ""
    val seenSet = seenRaw.split("|").filter { it.isNotBlank() }.toMutableSet()
    var maxEventTs = lastTs

    for (i in 0 until events.length()) {
      val ev = events.optJSONObject(i) ?: continue
      val id = ev.optString("id", "")
      if (id.isBlank()) continue
      val createdAt = ev.optLong("createdAt", System.currentTimeMillis())
      if (createdAt > maxEventTs) maxEventTs = createdAt

      if (seenSet.contains(id)) continue
      seenSet.add(id)

      // When the React Native app is open in foreground, Socket.IO displays it cleanly;
      // when minimized, screen locked, or closed from recents, post a heads-up Android notification.
      if (!isAppInForeground) {
        val title = ev.optString("title", "RakshaSetu Alert")
        val msg = ev.optString("body", "Important safety update available.")
        val isEmergency = ev.optBoolean("isEmergency", false)
        val screen = ev.optString("screen", "Alerts")
        postHeadsUpNotification(id, title, msg, isEmergency, screen)
      }
    }

    val trimmedSeen = seenSet.toList().let { if (it.size > 150) it.takeLast(150) else it }
    prefs.edit()
      .putString(KEY_SEEN_IDS, trimmedSeen.joinToString("|"))
      .putLong(KEY_LAST_TS, maxEventTs)
      .apply()
  }

  private fun postHeadsUpNotification(
    eventId: String,
    title: String,
    body: String,
    isEmergency: Boolean,
    screen: String
  ) {
    val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val openIntent = Intent(this, MainActivity::class.java).apply {
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
      putExtra("rakshasetu_screen", screen)
    }
    val reqCode = eventId.hashCode()
    val pending = PendingIntent.getActivity(
      this,
      reqCode,
      openIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )

    val smallIcon = resources.getIdentifier("notification_icon", "drawable", packageName)
      .takeIf { it != 0 } ?: applicationInfo.icon

    val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
    val channel = if (isEmergency) CHANNEL_EMERGENCY else CHANNEL_ALERTS

    val notif = NotificationCompat.Builder(this, channel)
      .setSmallIcon(smallIcon)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setCategory(if (isEmergency) NotificationCompat.CATEGORY_ALARM else NotificationCompat.CATEGORY_MESSAGE)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setSound(soundUri)
      .setVibrate(if (isEmergency) longArrayOf(0, 500, 200, 500) else longArrayOf(0, 250, 250, 250))
      .setColor(if (isEmergency) Color.parseColor("#ef4444") else Color.parseColor("#0284c7"))
      .setContentIntent(pending)
      .build()

    nm.notify(reqCode, notif)
  }
}

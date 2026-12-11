package com.rakshasetu.tourist

import android.content.Context
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class SafetyMonitorModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SafetyMonitorModule"

  @ReactMethod
  fun startMonitor(baseUrl: String, token: String, userId: String) {
    val ctx = reactApplicationContext
    val prefs = ctx.getSharedPreferences(SafetyMonitorService.PREFS_NAME, Context.MODE_PRIVATE)
    prefs.edit()
      .putString(SafetyMonitorService.KEY_BASE_URL, baseUrl.trim())
      .putString(SafetyMonitorService.KEY_TOKEN, token.trim())
      .putString(SafetyMonitorService.KEY_USER_ID, userId.trim())
      .apply()
    SafetyMonitorService.start(ctx)
  }

  @ReactMethod
  fun stopMonitor() {
    val ctx = reactApplicationContext
    val prefs = ctx.getSharedPreferences(SafetyMonitorService.PREFS_NAME, Context.MODE_PRIVATE)
    prefs.edit()
      .remove(SafetyMonitorService.KEY_TOKEN)
      .remove(SafetyMonitorService.KEY_USER_ID)
      .apply()
    SafetyMonitorService.stop(ctx)
  }

  @ReactMethod
  fun markEventSeen(eventId: String) {
    SafetyMonitorService.markSeen(reactApplicationContext, eventId)
  }
}

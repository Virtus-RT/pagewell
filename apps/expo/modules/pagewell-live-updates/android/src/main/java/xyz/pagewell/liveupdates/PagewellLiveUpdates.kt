package xyz.pagewell.liveupdates

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONException
import org.json.JSONObject
import java.text.ParseException
import java.text.SimpleDateFormat
import java.util.Locale
import java.util.TimeZone
import kotlin.math.roundToInt

/**
 * Android counterpart of the iOS Live Activity (`PagewellAgentActivity`).
 *
 * The same `LiveActivityProps` the widget extension renders arrive here, from
 * an FCM data push (`activity.start` / `activity.update` / `activity.end`, see
 * PagewellFirebaseMessagingService) or from a local JS call (the
 * `PagewellLiveUpdates` module). Each activity is one notification tagged
 * `pagewell-activity-<id>`, so every update replaces it in place:
 *
 * - Android 16 (API 36) and later: `ProgressStyle` with
 *   `setRequestPromotedOngoing(true)`, which the system promotes to a Live
 *   Update (status bar chip, top of the shade, lock screen) when the user
 *   allows it (`POST_PROMOTED_NOTIFICATIONS`);
 * - earlier releases: an ongoing notification with a standard progress bar.
 *
 * FCM does not guarantee order, so a push with a `sequence` lower than the last
 * one rendered for that activity is dropped, and an ended activity stays ended.
 */
object PagewellLiveUpdates {
  const val CHANNEL = "pagewell-live-updates"
  const val TAG_PREFIX = "pagewell-activity-"
  const val NOTIFICATION_ID = 0

  /** Broadcast the home-screen widget listens for (see PagewellWidgetProvider). */
  const val WIDGET_REFRESH_ACTION = "xyz.pagewell.WIDGET_REFRESH"

  private const val PREFS = "pagewell_live_updates"
  private const val PROPS_KEY = "props:"
  private const val SEQUENCE_KEY = "seq:"
  private const val ENDED_KEY = "ended:"
  private const val PRUNE_AFTER_MS = 24 * 60 * 60 * 1000L

  fun tag(activityId: String): String = "$TAG_PREFIX$activityId"

  /**
   * Shows or updates an activity. Returns false when the event was dropped
   * because it is older than what is on screen or the activity already ended.
   */
  fun show(context: Context, props: JSONObject, sequence: Int? = null, expiresAtMs: Long? = null): Boolean {
    val activityId = props.optString("activityId").takeIf { it.isNotEmpty() } ?: return false
    if (!accept(context, activityId, sequence, ending = false)) return false
    val timeout = expiresAtMs?.let { it - System.currentTimeMillis() }
    if (timeout != null && timeout <= 0) {
      cancel(context, activityId)
      return false
    }
    post(context, activityId, build(context, props, ended = false, timeoutMs = timeout))
    prefs(context).edit().putString(PROPS_KEY + activityId, props.toString()).apply()
    refreshWidgets(context)
    return true
  }

  /**
   * Ends an activity: the final state stays in the tray, no longer ongoing,
   * until `dismissAtMs` (immediately when null or in the past).
   */
  fun end(
    context: Context,
    activityId: String,
    props: JSONObject? = null,
    sequence: Int? = null,
    dismissAtMs: Long? = null,
  ) {
    if (!accept(context, activityId, sequence, ending = true)) return
    val finalProps = props ?: storedProps(context, activityId)
    val remaining = dismissAtMs?.let { it - System.currentTimeMillis() } ?: 0L
    prefs(context).edit()
      .remove(PROPS_KEY + activityId)
      .putLong(ENDED_KEY + activityId, System.currentTimeMillis())
      .apply()
    if (finalProps == null || remaining <= 0) {
      NotificationManagerCompat.from(context).cancel(tag(activityId), NOTIFICATION_ID)
    } else {
      post(context, activityId, build(context, finalProps, ended = true, timeoutMs = remaining))
    }
    refreshWidgets(context)
  }

  fun cancel(context: Context, activityId: String) {
    NotificationManagerCompat.from(context).cancel(tag(activityId), NOTIFICATION_ID)
    prefs(context).edit().remove(PROPS_KEY + activityId).apply()
    refreshWidgets(context)
  }

  /** Props of the activities still in the tray, newest first. */
  fun activeProps(context: Context): List<JSONObject> {
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val live = manager.activeNotifications
      .filter { it.tag?.startsWith(TAG_PREFIX) == true && it.isOngoing }
      .sortedByDescending { it.postTime }
      .mapNotNull { it.tag?.removePrefix(TAG_PREFIX) }
    return live.mapNotNull { storedProps(context, it) }
  }

  /** Asks the home-screen widget to redraw (it reads the tray itself). */
  fun refreshWidgets(context: Context) {
    val intent = Intent(WIDGET_REFRESH_ACTION).setPackage(context.packageName)
    val receivers = context.packageManager.queryBroadcastReceivers(intent, 0)
    for (receiver in receivers) {
      val info = receiver.activityInfo ?: continue
      context.sendBroadcast(Intent(intent).setComponent(ComponentName(info.packageName, info.name)))
    }
  }

  /** Parses the server's ISO-8601 UTC timestamps (`toISOString()`); minSdk 24 has no java.time. */
  fun parseTime(value: String?): Long? {
    if (value.isNullOrEmpty()) return null
    for (pattern in ISO_PATTERNS) {
      val format = SimpleDateFormat(pattern, Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }
      try {
        return format.parse(value)?.time
      } catch (_: ParseException) {
        // Try the next precision.
      }
    }
    return null
  }

  /** Clears the ended/sequence state of an activity so a local start can reuse its id. */
  fun forget(context: Context, activityId: String) {
    prefs(context).edit()
      .remove(ENDED_KEY + activityId)
      .remove(SEQUENCE_KEY + activityId)
      .apply()
  }

  private fun accept(context: Context, activityId: String, sequence: Int?, ending: Boolean): Boolean {
    val prefs = prefs(context)
    if (!ending && prefs.contains(ENDED_KEY + activityId)) return false
    if (sequence != null) {
      val last = prefs.getInt(SEQUENCE_KEY + activityId, -1)
      if (sequence < last) return false
      prefs.edit().putInt(SEQUENCE_KEY + activityId, sequence).apply()
    }
    prune(context)
    return true
  }

  /** Forgets ended activities after a day so the bookkeeping stays small. */
  private fun prune(context: Context) {
    val prefs = prefs(context)
    val cutoff = System.currentTimeMillis() - PRUNE_AFTER_MS
    val stale = prefs.all.keys
      .filter { it.startsWith(ENDED_KEY) && prefs.getLong(it, 0L) < cutoff }
      .map { it.removePrefix(ENDED_KEY) }
    if (stale.isEmpty()) return
    val editor = prefs.edit()
    for (id in stale) {
      editor.remove(ENDED_KEY + id).remove(SEQUENCE_KEY + id).remove(PROPS_KEY + id)
    }
    editor.apply()
  }

  private fun storedProps(context: Context, activityId: String): JSONObject? {
    val raw = prefs(context).getString(PROPS_KEY + activityId, null) ?: return null
    return try {
      JSONObject(raw)
    } catch (_: JSONException) {
      null
    }
  }

  private fun prefs(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  private fun post(context: Context, activityId: String, notification: android.app.Notification) {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return
    try {
      manager.notify(tag(activityId), NOTIFICATION_ID, notification)
    } catch (_: SecurityException) {
      // POST_NOTIFICATIONS was revoked between the check and the post.
    }
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (manager.getNotificationChannel(CHANNEL) != null) return
    // Promotion needs a channel above IMPORTANCE_MIN; updates stay silent.
    val channel = NotificationChannel(CHANNEL, "Live Activities", NotificationManager.IMPORTANCE_DEFAULT).apply {
      description = "Progress of agent tasks, updated in place"
      setSound(null, null)
      enableVibration(false)
      setShowBadge(false)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
    }
    manager.createNotificationChannel(channel)
  }

  private fun build(
    context: Context,
    props: JSONObject,
    ended: Boolean,
    timeoutMs: Long?,
  ): android.app.Notification {
    ensureChannel(context)
    val activityId = props.optString("activityId")
    val title = props.optString("title").ifEmpty { "Pagewell" }
    val status = props.optString("status")
    val detail = props.optString("detail").takeIf { it.isNotEmpty() }
    val percent = if (props.has("progress") && !props.isNull("progress")) {
      (props.optDouble("progress", 0.0) * 100).roundToInt().coerceIn(0, 100)
    } else {
      null
    }
    val accent = parseColor(props.optString("accentColor"))
    val private = props.optString("privacyMode") == "private"
    val text = listOfNotNull(status.takeIf { it.isNotEmpty() }, detail).joinToString(" · ")
    val updatedAt = parseTime(props.optString("updatedAt")) ?: System.currentTimeMillis()

    val builder = NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(smallIcon(context))
      .setContentTitle(title)
      .setContentText(text)
      .setWhen(updatedAt)
      .setShowWhen(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      .setContentIntent(openApp(context, activityId))
      .setVisibility(
        if (private) NotificationCompat.VISIBILITY_PRIVATE else NotificationCompat.VISIBILITY_PUBLIC
      )
      .setOngoing(!ended)
      .setAutoCancel(ended)
    accent?.let { builder.setColor(it) }
    timeoutMs?.let { builder.setTimeoutAfter(it.coerceAtLeast(1_000L)) }
    if (private) {
      // iOS's private mode hides title and detail on the Lock Screen.
      builder.setPublicVersion(
        NotificationCompat.Builder(context, CHANNEL)
          .setSmallIcon(smallIcon(context))
          .setContentTitle("Pagewell")
          .setContentText(status)
          .setOngoing(!ended)
          .build()
      )
    }

    if (Build.VERSION.SDK_INT >= 36) {
      if (percent != null || !ended) {
        val style = NotificationCompat.ProgressStyle().setStyledByProgress(true)
        if (percent != null) {
          style.setProgressSegments(
            listOf(NotificationCompat.ProgressStyle.Segment(100).setColor(accent ?: DEFAULT_ACCENT))
          )
          style.setProgress(percent)
        } else {
          style.setProgressIndeterminate(true)
        }
        builder.setStyle(style)
      }
      if (!ended) {
        builder.setRequestPromotedOngoing(true)
        builder.setShortCriticalText(percent?.let { "$it%" } ?: status.take(SHORT_TEXT_LENGTH))
      }
    } else {
      // Pre-Android 16 fallback: an ongoing notification with a plain bar.
      when {
        percent != null -> builder.setProgress(100, percent, false)
        !ended -> builder.setProgress(0, 0, true)
      }
      if (detail != null) {
        builder.setStyle(NotificationCompat.BigTextStyle().bigText(text))
      }
    }
    return builder.build()
  }

  private fun openApp(context: Context, activityId: String): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
      context,
      activityId.hashCode(),
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  /** The monochrome notification icon when the app ships one, else the launcher icon. */
  fun smallIcon(context: Context): Int {
    val resources = context.resources
    for (name in listOf("notification_icon", "ic_notification")) {
      val id = resources.getIdentifier(name, "drawable", context.packageName)
      if (id != 0) return id
    }
    return context.applicationInfo.icon
  }

  private fun parseColor(value: String?): Int? {
    if (value.isNullOrEmpty()) return null
    return try {
      Color.parseColor(value)
    } catch (_: IllegalArgumentException) {
      null
    }
  }

  private val ISO_PATTERNS = listOf("yyyy-MM-dd'T'HH:mm:ss.SSSX", "yyyy-MM-dd'T'HH:mm:ssX")
  private const val SHORT_TEXT_LENGTH = 7
  private val DEFAULT_ACCENT = Color.parseColor("#FF9F0A")
}

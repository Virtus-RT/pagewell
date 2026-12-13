package xyz.pagewell.app.notifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.net.Uri
import android.os.Build
import org.json.JSONException
import org.json.JSONObject
import xyz.pagewell.app.R
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Notification channels for Pagewell pushes.
 *
 * iOS expressiveness (Critical Alerts, time-sensitive interruption levels,
 * per-notification sounds) has no direct Android equivalent: Android fixes a
 * channel's importance and sound when it is first created, and only users can
 * raise importance or allow DND bypass afterwards. The closest mapping is one
 * channel per class of alert:
 *
 * - `pagewell-pages` / `pagewell-alarms`: IMPORTANCE_HIGH, the bundled alarm
 *   sound played as an alarm (so it rings through a silenced phone when the
 *   system allows it), DND bypass requested where the OS permits it.
 * - `pagewell-messages`: IMPORTANCE_DEFAULT, no sound override (the system
 *   default), for communication and interaction notifications.
 *
 * The server may name a `.caf` sound in the payload; Android ignores it and
 * uses the channel's `.ogg` copy in `res/raw`.
 */
object PagewellChannels {
  const val DEFAULT = "pagewell-default"
  const val MESSAGES = "pagewell-messages"
  const val PAGES = "pagewell-pages"
  const val ALARMS = "pagewell-alarms"

  private const val PAGE_CATEGORY = "PAGEWELL_PAGE_V1"
  private const val ALARM_CATEGORY = "PAGEWELL_ALARM_V1"

  private val created = AtomicBoolean(false)

  /** The channel a payload should use, creating the channels on first use. */
  fun channelFor(context: Context, data: Map<String, String>): String {
    ensure(context)
    return when (payloadValue(data, "categoryId")) {
      PAGE_CATEGORY -> PAGES
      ALARM_CATEGORY -> ALARMS
      else -> MESSAGES
    }
  }

  /**
   * A field of the push payload. Expo's push service puts message fields such
   * as `categoryId` at the top of the FCM data and the app's own `data`
   * object (`pageId`, `alarmId`) as a JSON string under `body`; direct FCM
   * messages keep everything at the top.
   */
  fun payloadValue(data: Map<String, String>, key: String): String? {
    data[key]?.takeIf { it.isNotEmpty() }?.let { return it }
    val body = data["body"] ?: return null
    return try {
      JSONObject(body).optString(key).takeIf { it.isNotEmpty() }
    } catch (_: JSONException) {
      null
    }
  }

  fun ensure(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    if (!created.compareAndSet(false, true)) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    create(context, manager, DEFAULT, "Pagewell", NotificationManager.IMPORTANCE_DEFAULT, null, false)
    create(context, manager, MESSAGES, "Messages", NotificationManager.IMPORTANCE_DEFAULT, null, false)
    create(context, manager, PAGES, "Pages", NotificationManager.IMPORTANCE_HIGH, R.raw.pagewell_page, true)
    create(context, manager, ALARMS, "Alarms", NotificationManager.IMPORTANCE_HIGH, R.raw.pagewell_pager, true)
  }

  private fun create(
    context: Context,
    manager: NotificationManager,
    id: String,
    name: String,
    importance: Int,
    soundRes: Int?,
    isAlarm: Boolean,
  ) {
    if (manager.getNotificationChannel(id) != null) return
    val channel = NotificationChannel(id, name, importance).apply {
      description = "Pagewell notifications"
      enableVibration(true)
      enableLights(true)
      lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
      if (soundRes != null) {
        val attributes = AudioAttributes.Builder()
          .setUsage(if (isAlarm) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_NOTIFICATION)
          .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
          .build()
        setSound(
          Uri.parse("android.resource://${context.packageName}/$soundRes"),
          attributes
        )
      }
      // Critical Alerts' closest analog: bypass Do Not Disturb. Only the
      // system can grant this; without policy access the call is rejected.
      if (isAlarm) {
        try {
          setBypassDnd(true)
        } catch (_: SecurityException) {
          // Not permitted: the user can still allow it in system settings.
        }
      }
    }
    manager.createNotificationChannel(channel)
  }
}

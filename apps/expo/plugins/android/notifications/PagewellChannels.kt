package xyz.pagewell.app.notifications

import android.app.NotificationChannel
import android.app.NotificationChannelGroup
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
 * channel per class of alert and, for pages and alarms, per sound:
 *
 * - `pagewell-pages-<sound>` / `pagewell-alarms-<sound>`: IMPORTANCE_HIGH, the
 *   bundled `.ogg` copy of that sound played as an alarm (so it rings through
 *   a silenced phone when the system allows it), DND bypass requested where
 *   the OS permits it. `<sound>` is the catalog id in packages/contracts
 *   (`PAGEWELL_PAGE_SOUND_CATALOG`), and the server picks the channel from the
 *   user's chosen sound, the way iOS names the `.caf` file in the APNs sound.
 * - `pagewell-messages`: IMPORTANCE_DEFAULT, no sound override (the system
 *   default), for communication, interaction and low-urgency notifications.
 * - `pagewell-messages-quiet` / `pagewell-messages-urgent`: the sender's
 *   `priority` on a plain notification (`later` / `now`). Quiet is
 *   IMPORTANCE_LOW (no sound or heads-up, the passive interruption level);
 *   urgent is IMPORTANCE_HIGH (sound and heads-up, the time-sensitive level).
 *
 * A payload whose `channelId` is not one of these (an older server sent
 * `pagewell-pages` / `pagewell-alarms`) falls back to its category's channel
 * with the classic sound.
 */
object PagewellChannels {
  const val DEFAULT = "pagewell-default"
  const val MESSAGES = "pagewell-messages"
  const val MESSAGES_QUIET = "pagewell-messages-quiet"
  const val MESSAGES_URGENT = "pagewell-messages-urgent"
  const val PAGES_PREFIX = "pagewell-pages-"
  const val ALARMS_PREFIX = "pagewell-alarms-"
  const val DEFAULT_SOUND = "classic"

  private const val PAGES_GROUP = "pagewell-pages"
  private const val ALARMS_GROUP = "pagewell-alarms"
  private const val PAGE_CATEGORY = "PAGEWELL_PAGE_V1"
  private const val ALARM_CATEGORY = "PAGEWELL_ALARM_V1"

  /** Catalog id → bundled Ogg Opus copy of the iOS `.caf` and its label. */
  private val SOUNDS: Map<String, Pair<Int, String>> = linkedMapOf(
    "classic" to (R.raw.pagewell_page to "Classic"),
    "beacon" to (R.raw.pagewell_beacon to "Beacon"),
    "pager" to (R.raw.pagewell_pager to "Classic Pager"),
    "sonar" to (R.raw.pagewell_sonar to "Sonar"),
    "radar" to (R.raw.pagewell_radar to "Radar"),
    "klaxon" to (R.raw.pagewell_klaxon to "Klaxon"),
    "chime_rise" to (R.raw.pagewell_chime_rise to "Chime Rise"),
    "wind_chimes" to (R.raw.pagewell_wind_chimes to "Wind Chimes"),
  )

  private val created = AtomicBoolean(false)

  /** The channel a payload should use, creating the channels on first use. */
  fun channelFor(context: Context, data: Map<String, String>): String {
    ensure(context)
    val requested = payloadValue(data, "channelId")
    if (requested != null && isKnown(requested)) return requested
    return when (payloadValue(data, "categoryId")) {
      PAGE_CATEGORY -> PAGES_PREFIX + DEFAULT_SOUND
      ALARM_CATEGORY -> ALARMS_PREFIX + DEFAULT_SOUND
      else -> MESSAGES
    }
  }

  fun isPage(channel: String?): Boolean = channel?.startsWith(PAGES_PREFIX) == true

  fun isAlarm(channel: String?): Boolean = channel?.startsWith(ALARMS_PREFIX) == true

  private fun isKnown(channel: String): Boolean =
    channel == MESSAGES ||
      channel == MESSAGES_QUIET ||
      channel == MESSAGES_URGENT ||
      channel == DEFAULT ||
      (isPage(channel) && SOUNDS.containsKey(channel.removePrefix(PAGES_PREFIX))) ||
      (isAlarm(channel) && SOUNDS.containsKey(channel.removePrefix(ALARMS_PREFIX)))

  /**
   * A field of the push payload. Expo's push service puts message fields such
   * as `categoryId` and `channelId` at the top of the FCM data and the app's
   * own `data` object (`pageId`, `alarmId`) as a JSON string under `body`;
   * direct FCM messages keep everything at the top.
   */
  fun payloadValue(data: Map<String, String>, key: String): String? {
    data[key]?.takeIf { it.isNotEmpty() }?.let { return it }
    return payloadBody(data)?.optString(key)?.takeIf { it.isNotEmpty() }
  }

  /** The app's `data` object of an Expo push (the JSON string under `body`). */
  fun payloadBody(data: Map<String, String>): JSONObject? {
    val body = data["body"] ?: return null
    return try {
      JSONObject(body)
    } catch (_: JSONException) {
      null
    }
  }

  fun ensure(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    if (!created.compareAndSet(false, true)) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    manager.createNotificationChannelGroup(NotificationChannelGroup(PAGES_GROUP, "On-call pages"))
    manager.createNotificationChannelGroup(NotificationChannelGroup(ALARMS_GROUP, "Alarms"))
    create(context, manager, DEFAULT, "Pagewell", null, NotificationManager.IMPORTANCE_DEFAULT, null, false)
    create(context, manager, MESSAGES, "Messages", null, NotificationManager.IMPORTANCE_DEFAULT, null, false)
    create(context, manager, MESSAGES_QUIET, "Messages · quiet", null, NotificationManager.IMPORTANCE_LOW, null, false)
    create(context, manager, MESSAGES_URGENT, "Messages · urgent", null, NotificationManager.IMPORTANCE_HIGH, null, false)
    for ((sound, entry) in SOUNDS) {
      val (soundRes, label) = entry
      create(
        context, manager, PAGES_PREFIX + sound, "Pages · $label", PAGES_GROUP,
        NotificationManager.IMPORTANCE_HIGH, soundRes, true
      )
      create(
        context, manager, ALARMS_PREFIX + sound, "Alarms · $label", ALARMS_GROUP,
        NotificationManager.IMPORTANCE_HIGH, soundRes, true
      )
    }
  }

  private fun create(
    context: Context,
    manager: NotificationManager,
    id: String,
    name: String,
    group: String?,
    importance: Int,
    soundRes: Int?,
    isAlarm: Boolean,
  ) {
    if (manager.getNotificationChannel(id) != null) return
    val channel = NotificationChannel(id, name, importance).apply {
      description = "Pagewell notifications"
      group?.let { setGroup(it) }
      enableVibration(importance >= NotificationManager.IMPORTANCE_DEFAULT)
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

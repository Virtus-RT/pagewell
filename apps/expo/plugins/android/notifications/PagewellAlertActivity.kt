package xyz.pagewell.app.notifications

import android.app.Activity
import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import xyz.pagewell.liveupdates.PagewellLiveUpdates

/**
 * Builds the full-screen intent for a ringing page or critical alarm.
 *
 * The notification expo-notifications built is kept as is (its channel plays
 * the alarm sound, its actions and tap intent still reach JS); only
 * `fullScreenIntent` and the alarm category are added, so the system launches
 * PagewellAlertActivity over the lock screen when the user allows full-screen
 * intents, and shows a heads-up alert otherwise.
 */
object PagewellAlerts {
  const val EXTRA_KIND = "xyz.pagewell.alert.KIND"
  const val EXTRA_ID = "xyz.pagewell.alert.ID"
  const val EXTRA_TAG = "xyz.pagewell.alert.TAG"
  const val EXTRA_TITLE = "xyz.pagewell.alert.TITLE"
  const val EXTRA_TEXT = "xyz.pagewell.alert.TEXT"
  const val EXTRA_SUBTITLE = "xyz.pagewell.alert.SUBTITLE"
  const val EXTRA_RESPONSE_TOKEN = "xyz.pagewell.alert.RESPONSE_TOKEN"
  const val EXTRA_OPEN_INTENT = "xyz.pagewell.alert.OPEN_INTENT"
  const val KIND_PAGE = "page"
  const val KIND_ALARM = "alarm"

  fun withFullScreenIntent(
    context: Context,
    identifier: String,
    data: JSONObject,
    built: android.app.Notification,
  ): android.app.Notification {
    val pageId = data.optString("pageId")
    val alarmId = data.optString("alarmId")
    val kind = if (pageId.isNotEmpty()) KIND_PAGE else KIND_ALARM
    val id = if (kind == KIND_PAGE) pageId else alarmId
    if (id.isEmpty()) return built
    val intent = Intent(context, PagewellAlertActivity::class.java).apply {
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
      putExtra(EXTRA_KIND, kind)
      putExtra(EXTRA_ID, id)
      putExtra(EXTRA_TAG, identifier)
      putExtra(EXTRA_TITLE, built.extras.getCharSequence(android.app.Notification.EXTRA_TITLE)?.toString())
      putExtra(EXTRA_TEXT, built.extras.getCharSequence(android.app.Notification.EXTRA_TEXT)?.toString())
      putExtra(EXTRA_SUBTITLE, data.optString("groupName").ifEmpty { data.optString("source") })
      data.optString("responseToken").takeIf { it.isNotEmpty() }?.let { putExtra(EXTRA_RESPONSE_TOKEN, it) }
      built.contentIntent?.let { putExtra(EXTRA_OPEN_INTENT, it) }
    }
    built.fullScreenIntent = PendingIntent.getActivity(
      context,
      identifier.hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    built.category = android.app.Notification.CATEGORY_ALARM
    return built
  }
}

/**
 * Full-screen ringing screen for an on-call page or a critical alarm, shown
 * over the lock screen. The sound belongs to the notification, so the screen
 * stops ringing exactly when the notification goes away:
 *
 * - Acknowledge (page) / Dismiss and Snooze (alarm) answer with the push's
 *   one-time `responseToken` (the same endpoints as the notification actions),
 *   then clear the notification. Without a token, or if the request fails, it
 *   opens the app on the page instead.
 * - Open runs the notification's own tap intent, so the app opens on the page
 *   or alarm exactly as a tap on the notification would.
 * - The screen closes itself when the notification is cleared elsewhere
 *   (someone else acknowledged, or the alarm was dismissed on another device).
 */
class PagewellAlertActivity : Activity() {
  private val handler = Handler(Looper.getMainLooper())
  private var responding = false
  /** Each answer button with what it says while sending, and the snooze it stands for (null for the main answer). */
  private var answerButtons: List<Triple<Button, String, Int?>> = emptyList()

  private val watchNotification = object : Runnable {
    override fun run() {
      if (!isNotificationActive()) {
        finish()
        return
      }
      handler.postDelayed(this, WATCH_INTERVAL_MS)
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    showOverLockScreen()
    setContentView(buildLayout())
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    setContentView(buildLayout())
  }

  override fun onResume() {
    super.onResume()
    handler.post(watchNotification)
  }

  override fun onPause() {
    handler.removeCallbacks(watchNotification)
    super.onPause()
  }

  private val kind get() = intent.getStringExtra(PagewellAlerts.EXTRA_KIND) ?: PagewellAlerts.KIND_PAGE
  private val tag get() = intent.getStringExtra(PagewellAlerts.EXTRA_TAG)

  private fun showOverLockScreen() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
      setShowWhenLocked(true)
      setTurnScreenOn(true)
    } else {
      @Suppress("DEPRECATION")
      window.addFlags(
        WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
      )
    }
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  private fun buildLayout(): View {
    val isPage = kind == PagewellAlerts.KIND_PAGE
    val root = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      setBackgroundColor(Color.parseColor(if (isPage) "#3A0D0B" else "#141413"))
      setPadding(dp(28), dp(48), dp(28), dp(40))
    }
    root.addView(label(if (isPage) "ON-CALL PAGE" else "ALARM", 14f, "#FFB4A9", Typeface.BOLD).apply {
      letterSpacing = 0.12f
    })
    intent.getStringExtra(PagewellAlerts.EXTRA_SUBTITLE)?.takeIf { it.isNotEmpty() }?.let {
      root.addView(label(it, 16f, "#F2E8E6", Typeface.NORMAL).apply { setPadding(0, dp(8), 0, 0) })
    }
    root.addView(
      label(intent.getStringExtra(PagewellAlerts.EXTRA_TITLE) ?: "Pagewell", 32f, "#FFFFFF", Typeface.BOLD).apply {
        setPadding(0, dp(24), 0, dp(12))
      }
    )
    intent.getStringExtra(PagewellAlerts.EXTRA_TEXT)?.takeIf { it.isNotEmpty() }?.let {
      root.addView(label(it, 18f, "#E6DCDA", Typeface.NORMAL).apply { maxLines = 6 })
    }
    root.addView(View(this), LinearLayout.LayoutParams(0, 0, 1f))
    val primary = button(if (isPage) "Acknowledge" else "Dismiss", "#FFFFFF", "#1B1B1A") { respond() }
    root.addView(primary, buttonParams())
    val answers = mutableListOf(Triple(primary, if (isPage) "Acknowledging…" else "Dismissing…", null as Int?))
    if (!isPage) {
      for (minutes in SNOOZE_MINUTES) {
        val snooze = button("Snooze $minutes min", "#33FFFFFF", "#FFFFFF") { respond(minutes) }
        root.addView(snooze, buttonParams())
        answers += Triple(snooze, "Snoozing…", minutes)
      }
    }
    answerButtons = answers
    root.addView(button("Open Pagewell", "#33FFFFFF", "#FFFFFF") { open() }, buttonParams())
    return root
  }

  private fun respond(snoozeMinutes: Int? = null) {
    if (responding) return
    val id = intent.getStringExtra(PagewellAlerts.EXTRA_ID)
    val token = intent.getStringExtra(PagewellAlerts.EXTRA_RESPONSE_TOKEN)
    if (id.isNullOrEmpty() || token.isNullOrEmpty()) {
      open()
      return
    }
    responding = true
    val isPage = kind == PagewellAlerts.KIND_PAGE
    for ((button, busy, minutes) in answerButtons) {
      button.isEnabled = false
      if (minutes == snoozeMinutes) button.text = busy
    }
    val path = when {
      isPage -> "/api/page-responses/${PagewellApi.encode(id)}/acknowledge"
      snoozeMinutes != null -> "/api/alarm-responses/${PagewellApi.encode(id)}/snooze"
      else -> "/api/alarm-responses/${PagewellApi.encode(id)}/dismiss"
    }
    val body = JSONObject().put("responseToken", token)
    if (snoozeMinutes != null) body.put("minutes", snoozeMinutes)
    Thread {
      val ok = PagewellApi.post(this, path, body) in 200..299
      runOnUiThread {
        if (ok) {
          clearNotification()
          finish()
        } else {
          // The token may be spent or the network down: let the app handle it.
          open()
        }
      }
    }.start()
  }

  private fun open() {
    val openIntent = intentExtraPendingIntent()
    try {
      if (openIntent != null) {
        // Android 14+ only lets a sender lend its (visible) activity's right
        // to start activities when it opts in.
        val options = when {
          Build.VERSION.SDK_INT >= 36 ->
            android.app.ActivityOptions.makeBasic()
              .setPendingIntentBackgroundActivityStartMode(
                android.app.ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOW_ALWAYS
              )
              .toBundle()
          Build.VERSION.SDK_INT >= 34 ->
            @Suppress("DEPRECATION")
            android.app.ActivityOptions.makeBasic()
              .setPendingIntentBackgroundActivityStartMode(
                android.app.ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
              )
              .toBundle()
          else -> null
        }
        openIntent.send(this, 0, null, null, null, null, options)
      } else {
        packageManager.getLaunchIntentForPackage(packageName)?.let {
          startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
      }
    } catch (error: PendingIntent.CanceledException) {
      Log.w(TAG, "Open intent was canceled", error)
    }
    // Ask to unlock so the app is usable; the page stays ringing in the tray.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      (getSystemService(Context.KEYGUARD_SERVICE) as KeyguardManager).requestDismissKeyguard(this, null)
    }
    finish()
  }

  @Suppress("DEPRECATION")
  private fun intentExtraPendingIntent(): PendingIntent? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(PagewellAlerts.EXTRA_OPEN_INTENT, PendingIntent::class.java)
    } else {
      intent.getParcelableExtra(PagewellAlerts.EXTRA_OPEN_INTENT)
    }

  private fun clearNotification() {
    tag?.let { NotificationManagerCompat.from(this).cancel(it, 0) }
    PagewellLiveUpdates.refreshWidgets(this)
  }

  private fun isNotificationActive(): Boolean {
    val tag = tag ?: return true
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    return manager.activeNotifications.any { it.tag == tag }
  }

  private fun label(text: String, size: Float, color: String, style: Int) = TextView(this).apply {
    this.text = text
    setTextSize(TypedValue.COMPLEX_UNIT_SP, size)
    setTextColor(Color.parseColor(color))
    setTypeface(typeface, style)
    gravity = Gravity.CENTER
  }

  private fun button(text: String, background: String, foreground: String, onClick: () -> Unit) =
    Button(this).apply {
      this.text = text
      isAllCaps = false
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
      setTextColor(Color.parseColor(foreground))
      this.background = GradientDrawable().apply {
        cornerRadius = dp(28).toFloat()
        setColor(Color.parseColor(background))
      }
      setOnClickListener { onClick() }
    }

  private fun buttonParams() = LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(56)).apply {
    topMargin = dp(12)
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

  private companion object {
    const val TAG = "PagewellAlert"
    const val WATCH_INTERVAL_MS = 2_000L
    val SNOOZE_MINUTES = listOf(5, 15)
  }
}

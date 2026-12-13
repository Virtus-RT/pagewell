package xyz.pagewell.app.widget

import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import xyz.pagewell.app.R
import xyz.pagewell.liveupdates.PagewellLiveUpdates
import kotlin.math.roundToInt

/**
 * Pagewell home-screen widget.
 *
 * Shows what the phone is holding for the user, read straight from the
 * notification tray so it needs no sign-in or network:
 *
 * - a running Live Activity (title, status, progress), the same thing the
 *   iOS Lock Screen shows;
 * - otherwise, ringing on-call pages or the count of unread notifications
 *   with the latest one's title, or "All caught up".
 *
 * Tapping opens the app. The FCM service, the presentation delegate and the
 * Live Update renderer broadcast `WIDGET_REFRESH_ACTION` whenever the tray
 * changes; the system also refreshes it every 30 minutes.
 */
class PagewellWidgetProvider : AppWidgetProvider() {
  override fun onReceive(context: Context, intent: Intent) {
    super.onReceive(context, intent)
    if (intent.action == PagewellLiveUpdates.WIDGET_REFRESH_ACTION) updateAll(context)
  }

  override fun onUpdate(context: Context, manager: AppWidgetManager, appWidgetIds: IntArray) {
    val views = render(context)
    for (id in appWidgetIds) manager.updateAppWidget(id, views)
  }

  private fun updateAll(context: Context) {
    val manager = AppWidgetManager.getInstance(context)
    val ids = manager.getAppWidgetIds(ComponentName(context, PagewellWidgetProvider::class.java))
    if (ids.isNotEmpty()) onUpdate(context, manager, ids)
  }

  private fun render(context: Context): RemoteViews {
    val views = RemoteViews(context.packageName, R.layout.pagewell_widget)
    views.setOnClickPendingIntent(R.id.pagewell_widget_root, openApp(context))
    val live = PagewellLiveUpdates.activeProps(context).firstOrNull()
    if (live != null) {
      val private = live.optString("privacyMode") == "private"
      views.setTextViewText(R.id.pagewell_widget_label, "Live Activity")
      views.setTextViewText(
        R.id.pagewell_widget_headline,
        if (private) "Agent task" else live.optString("title")
      )
      val detail = live.optString("detail").takeIf { it.isNotEmpty() && !private }
      views.setTextViewText(
        R.id.pagewell_widget_detail,
        listOfNotNull(live.optString("status").takeIf { it.isNotEmpty() }, detail).joinToString(" · ")
      )
      views.setViewVisibility(R.id.pagewell_widget_progress, View.VISIBLE)
      if (live.has("progress") && !live.isNull("progress")) {
        val percent = (live.optDouble("progress", 0.0) * 100).roundToInt().coerceIn(0, 100)
        views.setProgressBar(R.id.pagewell_widget_progress, 100, percent, false)
      } else {
        views.setProgressBar(R.id.pagewell_widget_progress, 100, 0, true)
      }
      return views
    }

    views.setViewVisibility(R.id.pagewell_widget_progress, View.GONE)
    views.setTextViewText(R.id.pagewell_widget_label, "Pagewell")
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val unread = manager.activeNotifications
      .filter {
        it.tag?.startsWith(PagewellLiveUpdates.TAG_PREFIX) != true &&
          (it.notification.flags and Notification.FLAG_GROUP_SUMMARY) == 0
      }
      .sortedByDescending { it.postTime }
    val pages = unread.count { it.tag?.startsWith(PAGE_TAG_PREFIX) == true }
    val latest = unread.firstOrNull()?.notification?.extras
      ?.getCharSequence(Notification.EXTRA_TITLE)?.toString()
    views.setTextViewText(
      R.id.pagewell_widget_headline,
      when {
        pages == 1 -> "1 page ringing"
        pages > 1 -> "$pages pages ringing"
        unread.size == 1 -> "1 unread"
        unread.isNotEmpty() -> "${unread.size} unread"
        else -> "All caught up"
      }
    )
    views.setTextViewText(
      R.id.pagewell_widget_detail,
      latest ?: "No new notifications"
    )
    return views
  }

  private fun openApp(context: Context): PendingIntent? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
      context,
      0,
      launch,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private companion object {
    const val PAGE_TAG_PREFIX = "pagewell-page-"
  }
}

package xyz.pagewell.app.notifications

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import expo.modules.notifications.notifications.model.Notification
import expo.modules.notifications.notifications.model.NotificationBehaviorRecord
import expo.modules.notifications.service.NotificationsService
import expo.modules.notifications.service.delegates.ExpoPresentationDelegate
import expo.modules.notifications.service.interfaces.HandlingDelegate
import expo.modules.notifications.service.interfaces.PresentationDelegate
import org.json.JSONObject
import xyz.pagewell.liveupdates.PagewellLiveUpdates

/**
 * expo-notifications' broadcast receiver with Pagewell's presentation.
 *
 * Expo finds its receiver by intent action, so the manifest swaps the stock
 * `NotificationsService` for this subclass (see with-android-notifications)
 * and every presented notification, remote or local, goes through
 * PagewellPresentationDelegate, and every action response through
 * PagewellHandlingDelegate. Everything else is inherited.
 */
class PagewellNotificationsService : NotificationsService() {
  override fun getPresentationDelegate(context: Context): PresentationDelegate =
    PagewellPresentationDelegate(context)

  override fun getHandlingDelegate(context: Context): HandlingDelegate =
    PagewellHandlingDelegate(context)
}

/**
 * Takes the notification expo-notifications built (title, body, actions,
 * image, JS data, tap intent) and adds what iOS gets from the Notification
 * Service Extension:
 *
 * - on-call pages (a `pagewell-pages-*` channel) and critical alarms ring as a
 *   full-screen alert (PagewellAlertActivity) over the lock screen, the
 *   closest Android analog of a Critical Alert;
 * - messages, asks and interactions that name a conversation and sender
 *   become `MessagingStyle` conversation notifications (PagewellConversations),
 *   iOS's `INSendMessageIntent` communication notifications;
 * - a notification with a sender picture (`pictureUrl`) shows it as a big
 *   picture instead (PagewellPictures), like the iOS attachment.
 *
 * Any failure keeps expo's notification unchanged.
 */
class PagewellPresentationDelegate(context: Context) : ExpoPresentationDelegate(context) {
  override suspend fun createNotification(
    notification: Notification,
    notificationBehavior: NotificationBehaviorRecord?
  ): android.app.Notification {
    val built = super.createNotification(notification, notificationBehavior)
    return try {
      decorate(notification, built)
    } catch (error: Exception) {
      Log.w(TAG, "Kept the default presentation", error)
      built
    }
  }

  override fun presentNotification(notification: Notification, behavior: NotificationBehaviorRecord?) {
    super.presentNotification(notification, behavior)
    refreshWidgetsSoon()
  }

  override fun dismissNotifications(identifiers: Collection<String>) {
    super.dismissNotifications(identifiers)
    refreshWidgetsSoon()
  }

  override fun dismissAllNotifications() {
    super.dismissAllNotifications()
    refreshWidgetsSoon()
  }

  private fun decorate(notification: Notification, built: android.app.Notification): android.app.Notification {
    val request = notification.notificationRequest
    val channel = request.trigger?.getNotificationChannel()
    val data = request.content.body ?: JSONObject()
    val fullScreen =
      PagewellChannels.isPage(channel) ||
        (PagewellChannels.isAlarm(channel) && data.optString("urgency") == "critical")
    return when {
      fullScreen -> PagewellAlerts.withFullScreenIntent(context, request.identifier, data, built)
      PagewellChannels.isPage(channel) || PagewellChannels.isAlarm(channel) -> built
      // A notification has one style: with a sender picture it is shown as a big
      // picture (and not as a conversation); without one, or if it can't be
      // fetched, it stays a conversation notification.
      else ->
        PagewellPictures.withBigPicture(context, data, built)
          ?: PagewellConversations.decorate(context, data, built)
    }
  }

  /** Presentation posts on a background coroutine; redraw once it has landed. */
  private fun refreshWidgetsSoon() {
    val appContext = context.applicationContext
    Handler(Looper.getMainLooper()).postDelayed(
      { PagewellLiveUpdates.refreshWidgets(appContext) },
      WIDGET_REFRESH_DELAY_MS
    )
  }

  private companion object {
    const val TAG = "PagewellPresentation"
    const val WIDGET_REFRESH_DELAY_MS = 1_500L
  }
}

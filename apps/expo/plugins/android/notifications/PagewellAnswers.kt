package xyz.pagewell.app.notifications

import android.content.Context
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import expo.modules.notifications.notifications.model.NotificationResponse
import expo.modules.notifications.service.delegates.ExpoHandlingDelegate
import expo.modules.notifications.service.interfaces.HandlingDelegate
import org.json.JSONObject
import xyz.pagewell.liveupdates.PagewellLiveUpdates

/**
 * expo-notifications' response handling, except that the actions that need
 * only the push's response token (Acknowledge, alarm Dismiss and Snooze) are
 * answered here, without the app opening and without JavaScript, which a
 * killed app does not have when its broadcast receiver runs. The receiver
 * already runs this on a background thread under `goAsync()`, so the request
 * can block.
 *
 * Approve, Deny, Yes, No and Reply also need the device ID, which lives in
 * SecureStore's encrypted preferences, so those actions open the app (see
 * `registerInteractionCategories`).
 */
class PagewellHandlingDelegate(
  private val context: Context,
  private val expo: HandlingDelegate = ExpoHandlingDelegate(context),
) : HandlingDelegate by expo {
  override fun handleNotificationResponse(notificationResponse: NotificationResponse) {
    val answered =
      PagewellApi.backgroundAnswers(context) && PagewellAnswers.answer(context, notificationResponse)
    if (!answered) expo.handleNotificationResponse(notificationResponse)
  }
}

object PagewellAnswers {
  private const val TAG = "PagewellAnswers"
  private const val NOTICE_TAG = "pagewell-answer-not-sent"
  private val SETTLED = setOf(400, 404, 409, 410)

  /**
   * Sends the answer for a notification action. Returns true when the server
   * took it (or says it no longer applies) and the notification is gone; false
   * to leave the response to expo-notifications, so a running app's JS queue
   * retries it. A notification whose answer failed stays in the tray with its
   * buttons, and the person is told.
   */
  fun answer(context: Context, response: NotificationResponse): Boolean {
    val request = response.notification.notificationRequest
    val data = request.content.body ?: return false
    val token = data.optString("responseToken").takeIf { it.isNotEmpty() } ?: return false
    val (path, body) = target(response.actionIdentifier, data, token) ?: return false

    val status = PagewellApi.post(context, path, body)
    if (status != null && (status in 200..299 || status in SETTLED)) {
      NotificationManagerCompat.from(context).cancel(request.identifier, 0)
      PagewellLiveUpdates.refreshWidgets(context)
      return true
    }
    Log.w(TAG, "Answer was not sent (status $status)")
    noticeNotSent(context)
    return false
  }

  private fun target(action: String, data: JSONObject, token: String): Pair<String, JSONObject>? {
    val body = JSONObject().put("responseToken", token)
    return when (action) {
      "PAGEWELL_ACKNOWLEDGE" ->
        id(data, "pageId")?.let { "/api/page-responses/$it/acknowledge" to body }
      "PAGEWELL_ALARM_DISMISS" ->
        id(data, "alarmId")?.let { "/api/alarm-responses/$it/dismiss" to body }
      "PAGEWELL_ALARM_SNOOZE_5" ->
        id(data, "alarmId")?.let { "/api/alarm-responses/$it/snooze" to body.put("minutes", 5) }
      "PAGEWELL_ALARM_SNOOZE_15" ->
        id(data, "alarmId")?.let { "/api/alarm-responses/$it/snooze" to body.put("minutes", 15) }
      else -> null
    }
  }

  private fun id(data: JSONObject, key: String): String? =
    data.optString(key).takeIf { it.isNotEmpty() }?.let(PagewellApi::encode)

  private fun noticeNotSent(context: Context) {
    try {
      PagewellChannels.ensure(context)
      val notice = NotificationCompat.Builder(context, PagewellChannels.MESSAGES)
        .setSmallIcon(context.applicationInfo.icon)
        .setContentTitle("Your answer was not sent")
        .setContentText("Tap the button again, or open Pagewell.")
        .setAutoCancel(true)
        .build()
      NotificationManagerCompat.from(context).notify(NOTICE_TAG, 0, notice)
    } catch (error: SecurityException) {
      Log.w(TAG, "No permission to tell the person the answer was not sent", error)
    }
  }
}

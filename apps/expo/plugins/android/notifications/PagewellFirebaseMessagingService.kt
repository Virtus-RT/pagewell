package xyz.pagewell.app.notifications

import android.os.Bundle
import android.os.Parcel
import android.os.Parcelable
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.RemoteMessageSerializer
import expo.modules.notifications.notifications.interfaces.INotificationContent
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import expo.modules.notifications.notifications.triggers.ChannelAwareTrigger
import expo.modules.notifications.service.delegates.FirebaseMessagingDelegate
import xyz.pagewell.liveupdates.PagewellLiveUpdates

/**
 * Android counterpart of targets/notification-service (the iOS Notification
 * Service Extension).
 *
 * The iOS extension rewrites a Pagewell push into a communication
 * notification, folds repeat page alerts into one by identifier, and leaves
 * everything else alone. On Android the same work happens inside the FCM
 * handler expo-notifications installs:
 *
 * - page and alarm alerts get a stable identifier (`pagewell-page-<id>` /
 *   `pagewell-alarm-<id>`), so a repeat replaces the previous tray entry the
 *   way iOS's collapse ID does; a notification with a sender `key` does the
 *   same under the server's `updateId`;
 * - every notification gets the channel that matches its category (see
 *   PagewellChannels), which is where importance, the alarm sound and DND
 *   bypass live;
 * - content (title, body, actions, image, data) still goes through
 *   expo-notifications' builder, so the JS listeners, categories and deep
 *   links behave exactly as on iOS.
 *
 * - Live Activity pushes (`activity.start` / `activity.update` /
 *   `activity.end`, data only) render as Android 16 Live Updates through
 *   PagewellLiveUpdates (modules/pagewell-live-updates), the counterpart of
 *   APNs push-to-start and update tokens.
 *
 * Presentation extras that need the finished notification (full-screen
 * intents for pages and critical alarms, `MessagingStyle` conversations) live
 * in PagewellNotificationsService's presentation delegate.
 */
class PagewellFirebaseMessagingService : ExpoFirebaseMessagingService() {
  override val firebaseMessagingDelegate: FirebaseMessagingDelegate by lazy {
    object : FirebaseMessagingDelegate(this@PagewellFirebaseMessagingService) {
      override fun onMessageReceived(remoteMessage: RemoteMessage) {
        val data = remoteMessage.data
        val command = PagewellChannels.payloadValue(data, "command")
        if (command != null && command.startsWith(ACTIVITY_COMMAND_PREFIX)) {
          handleActivityCommand(command, data)
          return
        }
        val hasVisibleAlert =
          remoteMessage.notification != null ||
            !data["title"].isNullOrEmpty() ||
            !data["message"].isNullOrEmpty()
        if (command != null && !hasVisibleAlert) {
          // Silent commands skip super, which would post a blank notification
          // while the app is in the foreground. The JS task in
          // notification-withdrawals.ts still has to run: `notification.withdraw`
          // and `interaction.closed` match tray entries by their data, because
          // those entries are tagged with the FCM message ID.
          val manager = NotificationManagerCompat.from(context)
          when (command) {
            "page.claimed" ->
              PagewellChannels.payloadValue(data, "pageId")?.let {
                manager.cancel("pagewell-page-$it", 0)
              }
            "alarm.cleared" ->
              PagewellChannels.payloadValue(data, "alarmId")?.let {
                manager.cancel("pagewell-alarm-$it", 0)
              }
          }
          PagewellLiveUpdates.refreshWidgets(context)
          FirebaseMessagingDelegate.runTaskManagerTasks(
            context.applicationContext,
            RemoteMessageSerializer.toBundle(remoteMessage)
          )
          return
        }
        super.onMessageReceived(remoteMessage)
      }

      override fun createNotificationRequest(
        identifier: String,
        content: INotificationContent,
        notificationTrigger: FirebaseNotificationTrigger
      ): NotificationRequest {
        val data = notificationTrigger.remoteMessage.data
        // Expo's identifier is the message ID (unique per push), so repeat
        // rings of one page or alarm stacked in the tray. A stable ID makes
        // the new alert replace the old one, like iOS's collapse ID. A sender
        // `key` works the same way: the server sends one `updateId` per key.
        val stableIdentifier =
          PagewellChannels.payloadValue(data, "pageId")?.let { "pagewell-page-$it" }
            ?: PagewellChannels.payloadValue(data, "alarmId")?.let { "pagewell-alarm-$it" }
            ?: PagewellChannels.payloadValue(data, "updateId")
            ?: identifier
        val channel = PagewellChannels.channelFor(context, data)
        return NotificationRequest(
          stableIdentifier,
          content,
          PagewellNotificationTrigger(notificationTrigger, channel)
        )
      }

      private fun handleActivityCommand(command: String, data: Map<String, String>) {
        val body = PagewellChannels.payloadBody(data) ?: return
        val props = body.optJSONObject("props") ?: return
        val activityId = body.optString("activityId").ifEmpty { props.optString("activityId") }
        if (activityId.isEmpty()) return
        val sequence = if (body.has("sequence")) body.optInt("sequence") else null
        when (command) {
          "activity.start", "activity.update" ->
            PagewellLiveUpdates.show(
              context,
              props,
              sequence,
              PagewellLiveUpdates.parseTime(body.optString("expiresAt")),
            )
          "activity.end" ->
            PagewellLiveUpdates.end(
              context,
              activityId,
              props,
              sequence,
              PagewellLiveUpdates.parseTime(body.optString("dismissAt")),
            )
        }
      }
    }
  }

  private companion object {
    const val ACTIVITY_COMMAND_PREFIX = "activity."
  }
}

/**
 * A Firebase trigger that reports the Pagewell channel instead of the one in
 * the payload (the server sends none). It is a `ChannelAwareTrigger` on
 * purpose: expo-notifications builds the JS `content.data` of a push from the
 * JSON `body` when the trigger is a `FirebaseNotificationTrigger` or a
 * `ChannelAwareTrigger`, and drops it for any other trigger type. `toBundle`
 * still reports the original push trigger, so JS sees `trigger.type === "push"`.
 */
class PagewellNotificationTrigger(
  private val delegate: FirebaseNotificationTrigger,
  channel: String
) : ChannelAwareTrigger(channel) {
  private constructor(parcel: Parcel) : this(
    parcel.readParcelable<FirebaseNotificationTrigger>(
      FirebaseNotificationTrigger::class.java.classLoader
    )!!,
    parcel.readString()!!
  )

  override fun toBundle(): Bundle = delegate.toBundle()

  override fun describeContents(): Int = 0

  override fun writeToParcel(dest: Parcel, flags: Int) {
    dest.writeParcelable(delegate, flags)
    dest.writeString(channelId)
  }

  companion object {
    @JvmField
    val CREATOR: Parcelable.Creator<PagewellNotificationTrigger> =
      object : Parcelable.Creator<PagewellNotificationTrigger> {
        override fun createFromParcel(parcel: Parcel): PagewellNotificationTrigger =
          PagewellNotificationTrigger(parcel)

        override fun newArray(size: Int): Array<PagewellNotificationTrigger?> = arrayOfNulls(size)
      }
  }
}

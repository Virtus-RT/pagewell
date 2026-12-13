package xyz.pagewell.app.notifications

import android.os.Bundle
import android.os.Parcel
import android.os.Parcelable
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.notifications.interfaces.INotificationContent
import expo.modules.notifications.notifications.model.NotificationRequest
import expo.modules.notifications.notifications.model.triggers.FirebaseNotificationTrigger
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import expo.modules.notifications.notifications.triggers.ChannelAwareTrigger
import expo.modules.notifications.service.delegates.FirebaseMessagingDelegate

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
 *   way iOS's collapse ID does;
 * - every notification gets the channel that matches its category (see
 *   PagewellChannels), which is where importance, the alarm sound and DND
 *   bypass live;
 * - content (title, body, actions, image, data) still goes through
 *   expo-notifications' builder, so the JS listeners, categories and deep
 *   links behave exactly as on iOS.
 *
 * Not ported: iOS's `INSendMessageIntent` communication styling (Android
 * conversation shortcuts/bubbles need a shortcut published at runtime and a
 * `MessagingStyle` notification builder), and full-screen intents for pages
 * (expo's builder does not expose one). Both need a custom notification
 * builder and are called out as follow-ups.
 */
class PagewellFirebaseMessagingService : ExpoFirebaseMessagingService() {
  override val firebaseMessagingDelegate: FirebaseMessagingDelegate by lazy {
    object : FirebaseMessagingDelegate(this@PagewellFirebaseMessagingService) {
      override fun onMessageReceived(remoteMessage: RemoteMessage) {
        val data = remoteMessage.data
        val command = PagewellChannels.payloadValue(data, "command")
        val hasVisibleAlert =
          remoteMessage.notification != null ||
            !data["title"].isNullOrEmpty() ||
            !data["message"].isNullOrEmpty()
        if (command != null && !hasVisibleAlert) {
          // Silent withdrawal / clear commands should dismiss any matching tray
          // entry without posting a blank notification on Android.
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
        // the new alert replace the old one, like iOS's collapse ID.
        val stableIdentifier =
          PagewellChannels.payloadValue(data, "pageId")?.let { "pagewell-page-$it" }
            ?: PagewellChannels.payloadValue(data, "alarmId")?.let { "pagewell-alarm-$it" }
            ?: identifier
        val channel = PagewellChannels.channelFor(context, data)
        return NotificationRequest(
          stableIdentifier,
          content,
          PagewellNotificationTrigger(notificationTrigger, channel)
        )
      }
    }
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

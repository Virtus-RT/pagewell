package xyz.pagewell.app.notifications

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.drawable.Icon
import android.os.Build
import android.util.Log
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.math.min

/**
 * Android counterpart of the iOS extension's `INSendMessageIntent` rewrite.
 *
 * A push that names a conversation (`conversationId`) and a sender
 * (`sourceName`), which the server sets on webhook messages, asks and
 * interactions, becomes a `MessagingStyle` notification from that sender,
 * tied to a long-lived conversation shortcut with the sender's avatar. On
 * Android 11+ that places it in the shade's Conversations section, and
 * notifications of one conversation share the shortcut the way iOS threads
 * them by `threadIdentifier`. Each push stays its own notification, so the
 * JS withdrawal and read-clearing logic (which dismisses by event) still works.
 */
object PagewellConversations {
  private const val TAG = "PagewellConversations"
  private const val AVATAR_DIR = "pagewell-avatars"
  private const val AVATAR_MAX_BYTES = 1_000_000
  private const val AVATAR_SIZE_PX = 192
  private const val AVATAR_TIMEOUT_MS = 3_000
  private const val AVATAR_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000L
  private const val SHORT_LABEL_LENGTH = 25

  fun decorate(context: Context, data: JSONObject, built: android.app.Notification): android.app.Notification {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return built
    val conversationId = data.optString("conversationId")
    val sourceName = data.optString("sourceName")
    if (conversationId.isEmpty() || sourceName.isEmpty()) return built

    val avatar = data.optString("avatarUrl").takeIf { it.startsWith("https://") }?.let {
      loadAvatar(context, it)
    }
    val sender = android.app.Person.Builder()
      .setName(sourceName)
      .setKey(conversationId)
      .apply { avatar?.let { setIcon(Icon.createWithBitmap(it)) } }
      .build()
    val shortcutId = publishShortcut(context, conversationId, sourceName, avatar)

    val text = built.extras.getCharSequence(android.app.Notification.EXTRA_TEXT) ?: ""
    val timestamp = built.`when`.takeIf { it > 0 } ?: System.currentTimeMillis()
    val style = android.app.Notification.MessagingStyle(
      android.app.Person.Builder().setName("You").build()
    )
      .addMessage(android.app.Notification.MessagingStyle.Message(text, timestamp, sender))
      .setGroupConversation(false)

    val builder = android.app.Notification.Builder.recoverBuilder(context, built)
      .setStyle(style)
      .setCategory(android.app.Notification.CATEGORY_MESSAGE)
    if (shortcutId != null) builder.setShortcutId(shortcutId)
    return builder.build()
  }

  private fun publishShortcut(
    context: Context,
    conversationId: String,
    sourceName: String,
    avatar: Bitmap?,
  ): String? {
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
    launch.action = Intent.ACTION_VIEW
    val icon = avatar?.let { IconCompat.createWithBitmap(it) }
      ?: IconCompat.createWithResource(context, context.applicationInfo.icon)
    val person = androidx.core.app.Person.Builder()
      .setName(sourceName)
      .setKey(conversationId)
      .setIcon(icon)
      .build()
    val shortcut = ShortcutInfoCompat.Builder(context, conversationId)
      .setShortLabel(sourceName.take(SHORT_LABEL_LENGTH))
      .setLongLabel(sourceName)
      .setIcon(icon)
      .setIntent(launch)
      .setLongLived(true)
      .setPerson(person)
      .build()
    return try {
      ShortcutManagerCompat.pushDynamicShortcut(context, shortcut)
      conversationId
    } catch (error: Exception) {
      Log.w(TAG, "Could not publish the conversation shortcut", error)
      null
    }
  }

  /**
   * The sender avatar, square and small, cached on disk for a week. The fetch
   * is bounded (3 s timeouts, 1 MB) because it runs while the push is being
   * presented; any failure just leaves the sender without a picture.
   */
  private fun loadAvatar(context: Context, url: String): Bitmap? {
    val file = File(File(context.cacheDir, AVATAR_DIR), "${sha256(url)}.png")
    if (file.exists() && System.currentTimeMillis() - file.lastModified() < AVATAR_MAX_AGE_MS) {
      BitmapFactory.decodeFile(file.path)?.let { return it }
    }
    return try {
      val bytes = download(url) ?: return null
      val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
      val square = squareScaled(decoded)
      file.parentFile?.mkdirs()
      FileOutputStream(file).use { square.compress(Bitmap.CompressFormat.PNG, 100, it) }
      square
    } catch (error: Exception) {
      Log.w(TAG, "Avatar unavailable", error)
      null
    }
  }

  private fun download(url: String): ByteArray? {
    val connection = URL(url).openConnection() as HttpURLConnection
    try {
      connection.connectTimeout = AVATAR_TIMEOUT_MS
      connection.readTimeout = AVATAR_TIMEOUT_MS
      connection.instanceFollowRedirects = true
      if (connection.responseCode != HttpURLConnection.HTTP_OK) return null
      if (connection.contentLengthLong > AVATAR_MAX_BYTES) return null
      val output = ByteArrayOutputStream()
      connection.inputStream.use { input ->
        val buffer = ByteArray(16 * 1024)
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          output.write(buffer, 0, read)
          if (output.size() > AVATAR_MAX_BYTES) return null
        }
      }
      return output.toByteArray()
    } finally {
      connection.disconnect()
    }
  }

  private fun squareScaled(source: Bitmap): Bitmap {
    val side = min(source.width, source.height)
    val cropped = Bitmap.createBitmap(source, (source.width - side) / 2, (source.height - side) / 2, side, side)
    return if (side <= AVATAR_SIZE_PX) cropped else Bitmap.createScaledBitmap(cropped, AVATAR_SIZE_PX, AVATAR_SIZE_PX, true)
  }

  private fun sha256(value: String): String =
    MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it) }
}

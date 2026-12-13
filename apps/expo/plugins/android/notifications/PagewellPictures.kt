package xyz.pagewell.app.notifications

import android.app.Notification
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * The picture a sender attached to a notification (`data.pictureUrl`), shown
 * with `BigPictureStyle` when the notification is expanded. The iOS extension
 * attaches the same URL to the notification.
 *
 * The server never fetches it; this device does, over HTTPS only, without
 * following redirects, with a size cap and short timeouts. Any failure returns
 * null and the caller presents the notification without the picture.
 */
object PagewellPictures {
  private const val TAG = "PagewellPictures"
  private const val MAX_BYTES = 5_000_000
  private const val MAX_SIDE_PX = 1_280
  private const val TIMEOUT_MS = 4_000

  fun withBigPicture(
    context: Context,
    data: JSONObject,
    built: Notification,
  ): Notification? {
    val url = data.optString("pictureUrl").takeIf { it.startsWith("https://") } ?: return null
    val picture = load(url) ?: return null
    val style = Notification.BigPictureStyle().bigPicture(picture)
    built.extras.getCharSequence(Notification.EXTRA_TEXT)?.let { style.setSummaryText(it) }
    return Notification.Builder.recoverBuilder(context, built).setStyle(style).build()
  }

  private fun load(url: String): Bitmap? =
    try {
      download(url)?.let { bytes ->
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        val options = BitmapFactory.Options().apply {
          inSampleSize = sampleSize(bounds.outWidth, bounds.outHeight)
        }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
      }
    } catch (error: Exception) {
      Log.w(TAG, "Picture unavailable", error)
      null
    }

  private fun sampleSize(width: Int, height: Int): Int {
    var sample = 1
    while (maxOf(width, height) / sample > MAX_SIDE_PX) sample *= 2
    return sample
  }

  private fun download(url: String): ByteArray? {
    val connection = URL(url).openConnection() as HttpURLConnection
    try {
      connection.connectTimeout = TIMEOUT_MS
      connection.readTimeout = TIMEOUT_MS
      connection.instanceFollowRedirects = false
      if (connection.responseCode != HttpURLConnection.HTTP_OK) return null
      if (connection.contentLengthLong > MAX_BYTES) return null
      val output = ByteArrayOutputStream()
      connection.inputStream.use { input ->
        val buffer = ByteArray(16 * 1024)
        while (true) {
          val read = input.read(buffer)
          if (read < 0) break
          output.write(buffer, 0, read)
          if (output.size() > MAX_BYTES) return null
        }
      }
      return output.toByteArray()
    } finally {
      connection.disconnect()
    }
  }
}

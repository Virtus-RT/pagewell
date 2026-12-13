package xyz.pagewell.app.notifications

import android.content.Context
import android.content.pm.PackageManager
import android.util.Log
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * The few token-authenticated requests the app answers without JavaScript:
 * the full-screen alert's buttons and the notification actions that complete
 * in the background. The address is the JS client's `API_URL`, which the
 * config plugin writes into the manifest.
 */
object PagewellApi {
  private const val TAG = "PagewellApi"
  private const val API_URL_META_DATA = "xyz.pagewell.API_URL"
  private const val BACKGROUND_ANSWERS_META_DATA = "xyz.pagewell.BACKGROUND_ANSWERS"
  private const val DEFAULT_API_URL = "https://pagewell.xyz"
  private const val HTTP_TIMEOUT_MS = 8_000

  fun encode(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

  /** The HTTP status of a JSON POST, or null when the request did not complete. */
  fun post(context: Context, path: String, body: JSONObject): Int? {
    return try {
      val connection = URL(apiUrl(context) + path).openConnection() as HttpURLConnection
      try {
        connection.requestMethod = "POST"
        connection.connectTimeout = HTTP_TIMEOUT_MS
        connection.readTimeout = HTTP_TIMEOUT_MS
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body.toString().toByteArray()) }
        connection.responseCode
      } finally {
        connection.disconnect()
      }
    } catch (error: Exception) {
      Log.w(TAG, "Response request failed", error)
      null
    }
  }

  /** Whether this build answers notification actions natively (EXPO_PUBLIC_BACKGROUND_ANSWERS=1). */
  fun backgroundAnswers(context: Context): Boolean =
    metaData(context, BACKGROUND_ANSWERS_META_DATA) == "on"

  private fun apiUrl(context: Context): String {
    val configured = metaData(context, API_URL_META_DATA)
    return (configured?.takeIf { it.startsWith("http") } ?: DEFAULT_API_URL).trimEnd('/')
  }

  private fun metaData(context: Context, name: String): String? =
    try {
      val info = context.packageManager.getApplicationInfo(context.packageName, PackageManager.GET_META_DATA)
      info.metaData?.getString(name)
    } catch (_: PackageManager.NameNotFoundException) {
      null
    }
}

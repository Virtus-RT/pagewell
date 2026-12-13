package xyz.pagewell.websitedata

import android.webkit.CookieManager
import android.webkit.WebStorage
import android.webkit.WebViewDatabase
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Clears what web apps left in the system WebView (cookies, localStorage,
 * IndexedDB, form data and caches) on Pagewell sign-out and web app revoke.
 *
 * `clearAllAsync` wipes all WebView data. `clearHostAsync` deletes WebStorage
 * for `https://<host>` and `http://<host>` and expires any cookies scoped to
 * those origins so revoking one web app doesn't sign the user out of others.
 */
class PagewellWebsiteDataModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PagewellWebsiteData")

    AsyncFunction("clearAllAsync") {
      clearWebViewData()
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("clearHostAsync") { host: String ->
      val normalized = host.trim()
      if (normalized.isEmpty()) return@AsyncFunction
      clearHostData(normalized)
    }.runOnQueue(Queues.MAIN)
  }

  private fun clearHostData(host: String) {
    val cookies = CookieManager.getInstance()
    val storage = WebStorage.getInstance()
    for (scheme in listOf("https", "http")) {
      val origin = "$scheme://$host"
      storage.deleteOrigin(origin)
      val existing = cookies.getCookie(origin) ?: continue
      for (pair in existing.split(";")) {
        val name = pair.substringBefore("=").trim()
        if (name.isEmpty()) continue
        cookies.setCookie(origin, "$name=; Max-Age=0; path=/")
      }
    }
    cookies.flush()
  }

  private fun clearWebViewData() {
    val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
    val cookies = CookieManager.getInstance()
    cookies.removeAllCookies(null)
    cookies.flush()
    WebStorage.getInstance().deleteAllData()
    WebViewDatabase.getInstance(context).clearFormData()
    context.cacheDir?.deleteRecursively()
  }
}

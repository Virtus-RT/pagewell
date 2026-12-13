package xyz.pagewell.liveupdates

import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONException
import org.json.JSONObject

/**
 * JS face of PagewellLiveUpdates: the Android side of
 * `src/widgets/PagewellAgentActivity.android.tsx`, which mirrors the
 * expo-widgets `LiveActivityFactory` API (`start`, `getInstances`, and an
 * instance's `update` / `end`). Props travel as the same JSON the iOS widget
 * receives.
 */
class PagewellLiveUpdatesModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("PagewellLiveUpdates")

    Function("start") { propsJson: String ->
      val props = parse(propsJson)
      val activityId = props.optString("activityId")
      PagewellLiveUpdates.forget(context, activityId)
      PagewellLiveUpdates.show(context, props)
      activityId
    }

    AsyncFunction("update") { propsJson: String ->
      PagewellLiveUpdates.show(context, parse(propsJson))
    }

    AsyncFunction("end") { activityId: String, propsJson: String?, dismissAtMs: Double? ->
      PagewellLiveUpdates.end(
        context,
        activityId,
        propsJson?.let { parse(it) },
        null,
        dismissAtMs?.toLong(),
      )
    }

    Function("getActive") {
      PagewellLiveUpdates.activeProps(context).map { it.toString() }
    }
  }

  private fun parse(json: String): JSONObject =
    try {
      JSONObject(json)
    } catch (error: JSONException) {
      throw IllegalArgumentException("Invalid Live Activity props", error)
    }
}

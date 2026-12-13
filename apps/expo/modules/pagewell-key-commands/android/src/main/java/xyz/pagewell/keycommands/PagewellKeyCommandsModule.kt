package xyz.pagewell.keycommands

import android.view.KeyEvent
import android.view.Window
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** One shortcut as JavaScript describes it (the same shape iOS uses). */
class KeyCommandSpec : Record {
  @Field var id: String = ""

  /** A character ("r", "1", "[") or "left"/"right"/"up"/"down"/"escape". */
  @Field var input: String = ""

  /** Any of "command", "shift", "option", "control". */
  @Field var modifiers: List<String> = emptyList()

  /** Shown in the overlay while ⌘ is held on iOS; unused on Android. */
  @Field var title: String = ""
}

/**
 * Hardware keyboard shortcuts on Android tablets, Chromebooks and any device
 * with a physical keyboard.
 *
 * iOS uses `UIKeyCommand`; Android has no such API, so the module wraps the
 * activity's `Window.Callback` and handles key events before the focused view
 * (a `WebView` included) sees them. `command` and `control` both map to Ctrl,
 * which is the Android keyboard convention; `option` maps to Alt.
 *
 * Matches the JS surface of modules/pagewell-key-commands/ios exactly:
 * `setCommands(commands)` and the `onKeyCommand` event with `{ id }`.
 */
class PagewellKeyCommandsModule : Module() {
  /** Replaced atomically: JS writes on its thread, key events read on main. */
  @Volatile
  private var commands: List<KeyCommandSpec> = emptyList()

  override fun definition() = ModuleDefinition {
    Name("PagewellKeyCommands")
    Events("onKeyCommand")

    OnCreate {
      current = this@PagewellKeyCommandsModule
    }

    OnDestroy {
      if (current === this@PagewellKeyCommandsModule) current = null
    }

    OnActivityEntersForeground {
      install()
    }

    Function("setCommands") { specs: List<KeyCommandSpec> ->
      commands = specs.toList()
    }
  }

  /**
   * Wraps the current activity's window callback once. Android creates a new
   * activity on configuration changes, so this runs again on each foreground.
   */
  private fun install() {
    val activity = appContext.currentActivity ?: return
    val window = activity.window ?: return
    val callback = window.callback ?: return
    if (callback is PagewellWindowCallback) return
    window.callback = PagewellWindowCallback(callback)
  }

  /**
   * Looks the module up through `current` on each key press, not through a
   * captured instance: a JS reload makes a new module while the window keeps
   * this callback, and the old module must not keep receiving the keys.
   */
  private class PagewellWindowCallback(
    private val delegate: Window.Callback
  ) : Window.Callback by delegate {
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
      if (current?.handleKeyEvent(event) == true) return true
      return delegate.dispatchKeyEvent(event)
    }
  }

  private fun handleKeyEvent(event: KeyEvent): Boolean {
    if (event.action != KeyEvent.ACTION_DOWN) return false
    val spec = commands.firstOrNull { matches(it, event) } ?: return false
    sendEvent("onKeyCommand", mapOf("id" to spec.id))
    return true
  }

  private fun matches(spec: KeyCommandSpec, event: KeyEvent): Boolean {
    if (modifierMask(spec.modifiers) != (event.metaState and MODIFIER_MASK)) return false
    return matchesInput(spec.input, event)
  }

  private fun matchesInput(input: String, event: KeyEvent): Boolean {
    when (input) {
      "left" -> return event.keyCode == KeyEvent.KEYCODE_DPAD_LEFT
      "right" -> return event.keyCode == KeyEvent.KEYCODE_DPAD_RIGHT
      "up" -> return event.keyCode == KeyEvent.KEYCODE_DPAD_UP
      "down" -> return event.keyCode == KeyEvent.KEYCODE_DPAD_DOWN
      "escape" -> return event.keyCode == KeyEvent.KEYCODE_ESCAPE
    }
    if (input.length != 1) return false
    val expected = input[0].lowercaseChar()
    val typed = event.unicodeChar
    if (typed != 0) return typed.toChar().lowercaseChar() == expected
    return LETTER_KEY_CODES[expected] == event.keyCode
  }

  private fun modifierMask(names: List<String>): Int {
    var mask = 0
    for (name in names) {
      when (name) {
        "command", "control" -> mask = mask or KeyEvent.META_CTRL_ON
        "shift" -> mask = mask or KeyEvent.META_SHIFT_ON
        "option" -> mask = mask or KeyEvent.META_ALT_ON
      }
    }
    return mask
  }

  companion object {
    @Volatile
    private var current: PagewellKeyCommandsModule? = null

    /** Meta bits Pagewell shortcuts use; Caps Lock and the like are ignored. */
    private const val MODIFIER_MASK =
      KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON or KeyEvent.META_ALT_ON

    /**
     * Key codes for the characters the app uses when a keyboard reports no
     * unicode char (some hardware keyboards and `dispatchKeyEvent` paths do).
     */
    private val LETTER_KEY_CODES: Map<Char, Int> = mapOf(
      'a' to KeyEvent.KEYCODE_A,
      'i' to KeyEvent.KEYCODE_I,
      'r' to KeyEvent.KEYCODE_R,
      'w' to KeyEvent.KEYCODE_W,
      '0' to KeyEvent.KEYCODE_0,
      '1' to KeyEvent.KEYCODE_1,
      '2' to KeyEvent.KEYCODE_2,
      '3' to KeyEvent.KEYCODE_3,
      '4' to KeyEvent.KEYCODE_4,
      '5' to KeyEvent.KEYCODE_5,
      '6' to KeyEvent.KEYCODE_6,
      '7' to KeyEvent.KEYCODE_7,
      '8' to KeyEvent.KEYCODE_8,
      '9' to KeyEvent.KEYCODE_9,
      ',' to KeyEvent.KEYCODE_COMMA,
      '[' to KeyEvent.KEYCODE_LEFT_BRACKET,
      ']' to KeyEvent.KEYCODE_RIGHT_BRACKET
    )
  }
}

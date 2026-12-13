package xyz.pagewell.menugate

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Android counterpart of modules/pagewell-menu-gate/ios.
 *
 * The iOS module exists because UIKit lets the tap that closes a native menu
 * or popover through to React Native's surface, which swallowed it as a
 * press. Android's `PopupWindow` consumes the outside tap itself (and a
 * `Modal` in this app is drawn by React Native), so there is nothing to gate.
 * The module is intentionally a no-op: Expo still creates it at launch, the
 * JS side never calls it, and the expo-module config stays symmetric.
 */
class PagewellMenuGateModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("PagewellMenuGate")
  }
}

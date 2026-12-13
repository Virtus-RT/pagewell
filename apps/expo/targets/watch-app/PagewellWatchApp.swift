import SwiftUI

@main
struct PagewellWatchApp: App {
  @StateObject private var store = WatchStatusStore.shared

  var body: some Scene {
    WindowGroup {
      WatchStatusView()
        .environmentObject(store)
    }
  }
}

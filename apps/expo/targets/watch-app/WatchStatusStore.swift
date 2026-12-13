import Foundation
import SwiftUI
import WatchConnectivity
import WidgetKit

/// One timeline entry, as the iPhone's `buildStatusTimeline` writes it
/// (`apps/expo/src/widgets/status/summary.ts`). The watch only picks the entry
/// that applies now and draws its already-worded text.
struct WatchStatus: Decodable, Equatable {
  var state: String
  var unreadText: String
  var promptsText: String
  var onCall: Bool
  var onCallText: String
  var a11y: String

  static let signedOut = WatchStatus(
    state: "signedOut",
    unreadText: "–",
    promptsText: "–",
    onCall: false,
    onCallText: "Off call",
    a11y: "Pagewell. Open the app on your iPhone to sign in."
  )

  var hint: String {
    switch state {
    case "signedOut": return "Open Pagewell on iPhone"
    case "stale": return "Open Pagewell on iPhone"
    default: return ""
    }
  }
}

private struct WatchTimelineEntry: Decodable {
  var timestamp: Double
  var props: WatchStatus
}

private struct WatchTimeline: Decodable {
  var entries: [WatchTimelineEntry]
}

/// Receives the iPhone's timeline, keeps it in the app group for the
/// complication, and tells WidgetKit to reload.
final class WatchStatusStore: NSObject, ObservableObject, WCSessionDelegate {
  static let shared = WatchStatusStore()

  /// Same key the complication reads.
  static let defaultsKey = "pagewell.watch.timeline"
  /// The watch app is `<iPhone bundle id>.watch`, and the group is `group.<iPhone bundle id>`.
  private static let bundleSuffix = ".watch"

  @Published private(set) var status: WatchStatus = .signedOut

  private var timeline: [WatchTimelineEntry] = []
  private var defaults: UserDefaults? {
    guard let id = Bundle.main.bundleIdentifier, id.hasSuffix(Self.bundleSuffix) else { return nil }
    return UserDefaults(suiteName: "group." + id.dropLast(Self.bundleSuffix.count))
  }

  private override init() {
    super.init()
    if let json = defaults?.string(forKey: Self.defaultsKey) { apply(json) }
    guard WCSession.isSupported() else { return }
    WCSession.default.delegate = self
    WCSession.default.activate()
  }

  /// The entry that applies at `date`: the last one that has started.
  func refresh(at date: Date = Date()) {
    let millis = date.timeIntervalSince1970 * 1000
    status = timeline.last(where: { $0.timestamp <= millis })?.props ?? timeline.first?.props ?? .signedOut
  }

  private func apply(_ json: String) {
    guard
      let data = json.data(using: .utf8),
      let decoded = try? JSONDecoder().decode(WatchTimeline.self, from: data)
    else { return }
    timeline = decoded.entries.sorted { $0.timestamp < $1.timestamp }
    refresh()
  }

  private func receive(_ context: [String: Any]) {
    guard let json = context["timeline"] as? String else { return }
    defaults?.set(json, forKey: Self.defaultsKey)
    DispatchQueue.main.async {
      self.apply(json)
      WidgetCenter.shared.reloadAllTimelines()
    }
  }

  func session(
    _ session: WCSession,
    activationDidCompleteWith activationState: WCSessionActivationState,
    error: Error?
  ) {
    if activationState == .activated, !session.receivedApplicationContext.isEmpty {
      receive(session.receivedApplicationContext)
    }
  }

  func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
    receive(applicationContext)
  }
}

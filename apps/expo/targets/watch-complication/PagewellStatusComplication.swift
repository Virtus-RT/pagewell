import SwiftUI
import WidgetKit

/// What the watch app stored: the iPhone's timeline JSON
/// (`{"entries":[{"timestamp":ms,"props":{…}}]}`). Only the fields drawn here are read.
struct StatusEntry: TimelineEntry {
  let date: Date
  let state: String
  let unreadText: String
  let promptsText: String
  let onCall: Bool
  let onCallText: String

  static func placeholder(at date: Date = Date()) -> StatusEntry {
    StatusEntry(
      date: date,
      state: "signedOut",
      unreadText: "–",
      promptsText: "–",
      onCall: false,
      onCallText: "Off call"
    )
  }

  var needsPhone: Bool { state != "ready" }
}

struct StatusProvider: TimelineProvider {
  /// The complication is `<iPhone bundle id>.watch.complication`; the group is `group.<iPhone bundle id>`.
  private static let bundleSuffix = ".watch.complication"
  private static let defaultsKey = "pagewell.watch.timeline"

  func placeholder(in context: Context) -> StatusEntry { .placeholder() }

  func getSnapshot(in context: Context, completion: @escaping (StatusEntry) -> Void) {
    completion(entries().first ?? .placeholder())
  }

  func getTimeline(in context: Context, completion: @escaping (Timeline<StatusEntry>) -> Void) {
    let all = entries()
    completion(Timeline(entries: all.isEmpty ? [.placeholder()] : all, policy: .atEnd))
  }

  private func entries() -> [StatusEntry] {
    guard
      let id = Bundle.main.bundleIdentifier, id.hasSuffix(Self.bundleSuffix),
      let defaults = UserDefaults(suiteName: "group." + id.dropLast(Self.bundleSuffix.count)),
      let json = defaults.string(forKey: Self.defaultsKey),
      let data = json.data(using: .utf8),
      let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
      let raw = root["entries"] as? [[String: Any]]
    else { return [] }

    let now = Date()
    let parsed: [StatusEntry] = raw.compactMap { item in
      guard
        let millis = item["timestamp"] as? Double,
        let props = item["props"] as? [String: Any]
      else { return nil }
      return StatusEntry(
        date: Date(timeIntervalSince1970: millis / 1000),
        state: props["state"] as? String ?? "signedOut",
        unreadText: props["unreadText"] as? String ?? "–",
        promptsText: props["promptsText"] as? String ?? "–",
        onCall: props["onCall"] as? Bool ?? false,
        onCallText: props["onCallText"] as? String ?? "Off call"
      )
    }
    .sorted { $0.date < $1.date }

    // The first entry may already have started; WidgetKit needs one at or before now.
    guard let started = parsed.last(where: { $0.date <= now }) else { return parsed }
    let upcoming = parsed.filter { $0.date > now }
    return [StatusEntry(
      date: now,
      state: started.state,
      unreadText: started.unreadText,
      promptsText: started.promptsText,
      onCall: started.onCall,
      onCallText: started.onCallText
    )] + upcoming
  }
}

struct StatusComplicationView: View {
  @Environment(\.widgetFamily) private var family
  let entry: StatusEntry

  var body: some View {
    switch family {
    case .accessoryCircular:
      ZStack {
        AccessoryWidgetBackground()
        VStack(spacing: 0) {
          Image(systemName: entry.onCall ? "bell.badge.fill" : "tray.fill")
            .font(.system(size: 10))
          Text(entry.unreadText)
            .font(.system(size: 18, weight: .bold))
            .monospacedDigit()
            .minimumScaleFactor(0.6)
          HStack(spacing: 2) {
            Image(systemName: "questionmark.bubble.fill").font(.system(size: 8))
            Text(entry.promptsText).font(.system(size: 10, weight: .semibold)).monospacedDigit()
          }
        }
      }
    case .accessoryRectangular:
      VStack(alignment: .leading, spacing: 1) {
        Label("\(entry.unreadText) unread", systemImage: "tray.fill")
        Label("\(entry.promptsText) waiting", systemImage: "questionmark.bubble.fill")
        Label(entry.onCallText, systemImage: entry.onCall ? "bell.badge.fill" : "bell.slash")
      }
      .font(.system(size: 13, weight: .semibold))
      .lineLimit(1)
      .frame(maxWidth: .infinity, alignment: .leading)
    case .accessoryCorner:
      Text(entry.unreadText)
        .font(.system(size: 20, weight: .bold))
        .widgetLabel("\(entry.promptsText) waiting")
    default:
      Text("\(entry.unreadText) unread · \(entry.promptsText) waiting")
    }
  }
}

struct PagewellStatusComplication: Widget {
  let kind = "PagewellWatchStatus"

  var body: some WidgetConfiguration {
    StaticConfiguration(kind: kind, provider: StatusProvider()) { entry in
      StatusComplicationView(entry: entry)
        .containerBackground(.clear, for: .widget)
    }
    .configurationDisplayName("Pagewell")
    .description("Unread notifications, prompts waiting for you, and whether you are on call.")
    .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryCorner, .accessoryInline])
  }
}

import SwiftUI

struct WatchStatusView: View {
  @EnvironmentObject private var store: WatchStatusStore
  private let accent = Color(red: 0.92, green: 0.37, blue: 0.26)

  var body: some View {
    let status = store.status
    VStack(alignment: .leading, spacing: 6) {
      row(symbol: "tray.fill", value: status.unreadText, label: "unread")
      row(symbol: "questionmark.bubble.fill", value: status.promptsText, label: "waiting")
      HStack(spacing: 6) {
        Image(systemName: status.onCall ? "bell.badge.fill" : "bell.slash")
          .foregroundStyle(status.onCall ? accent : .secondary)
        Text(status.onCallText)
          .font(.headline)
          .foregroundStyle(status.onCall ? accent : .primary)
      }
      if !status.hint.isEmpty {
        Text(status.hint)
          .font(.footnote)
          .foregroundStyle(.secondary)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
    .accessibilityLabel(status.a11y)
    .onAppear { store.refresh() }
    .onReceive(Timer.publish(every: 60, on: .main, in: .common).autoconnect()) { _ in store.refresh() }
  }

  private func row(symbol: String, value: String, label: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 6) {
      Image(systemName: symbol).foregroundStyle(accent)
      Text(value)
        .font(.title2.bold())
        .monospacedDigit()
      Text(label)
        .font(.footnote)
        .foregroundStyle(.secondary)
    }
  }
}

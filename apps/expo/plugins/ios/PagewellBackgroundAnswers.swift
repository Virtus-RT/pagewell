internal import ExpoNotifications
import Foundation
import Security
import UIKit
import UserNotifications

/// Sends an answer given on the Lock Screen (Approve, Deny, Yes, No, Reply,
/// Acknowledge, alarm Dismiss and Snooze) while the app is not running.
///
/// The actions do not open the app, and with the scene delegate shim React
/// Native starts only when a scene connects, so a launch for an action has no
/// JavaScript: expo-notifications would keep the response in memory and the
/// process would be suspended. This handler sends the answer itself. When the
/// app already has a scene, JavaScript is alive and answers as before; this
/// handler only keeps the process awake for it.
///
/// An answer that cannot be sent (no response token, no device registration,
/// offline) is stored in the keychain where `src/lib/interactions.ts` replays
/// it through its retry queues, and the person is told.
enum PagewellBackgroundAnswers {
  private static let handler = BackgroundAnswerHandler()

  static func start() {
    NotificationCenterManager.shared.addDelegate(handler)
  }
}

private let handoffKey = "pagewell.native.answers.v1"
private let deviceIdKey = "pagewell.device.serverId"
private let holdSeconds = 25.0
private let settledStatuses: Set<Int> = [400, 404, 409, 410]

private func onMain<T: Sendable>(_ body: @MainActor () -> T) -> T {
  if Thread.isMainThread {
    return MainActor.assumeIsolated(body)
  }
  return DispatchQueue.main.sync { MainActor.assumeIsolated(body) }
}

/// Keeps the process running after the delegate returns, for a bounded time.
private final class BackgroundHold: @unchecked Sendable {
  private let lock = NSLock()
  private var identifier = UIBackgroundTaskIdentifier.invalid

  static func begin() -> BackgroundHold {
    let hold = BackgroundHold()
    onMain {
      hold.identifier = UIApplication.shared.beginBackgroundTask(withName: "xyz.pagewell.answer") {
        hold.end()
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + holdSeconds) { hold.end() }
    return hold
  }

  func end() {
    lock.lock()
    let current = identifier
    identifier = .invalid
    lock.unlock()
    guard current != .invalid else { return }
    onMain { UIApplication.shared.endBackgroundTask(current) }
  }
}

private final class BackgroundAnswerHandler: NotificationDelegate, @unchecked Sendable {
  func didReceive(
    _ response: UNNotificationResponse,
    completionHandler: @escaping () -> Void
  ) -> Bool {
    guard let answer = BackgroundAnswer(response) else { return false }
    let hold = BackgroundHold.begin()

    // A scene means React Native is running and takes the response itself.
    if onMain({ !UIApplication.shared.connectedScenes.isEmpty }) {
      return false
    }

    guard let request = answer.request() else {
      answer.handOffToApp()
      hold.end()
      return true
    }
    let configuration = URLSessionConfiguration.default
    configuration.waitsForConnectivity = true
    configuration.timeoutIntervalForRequest = 15
    configuration.timeoutIntervalForResource = holdSeconds - 3
    URLSession(configuration: configuration).dataTask(with: request) { _, urlResponse, error in
      let status = (urlResponse as? HTTPURLResponse)?.statusCode
      let arrived = error == nil && status.map { (200..<300).contains($0) || settledStatuses.contains($0) } == true
      if !arrived { answer.handOffToApp() }
      hold.end()
    }.resume()
    return true
  }
}

private struct BackgroundAnswer: @unchecked Sendable {
  static let actions: Set<String> = [
    "PAGEWELL_APPROVE", "PAGEWELL_DENY", "PAGEWELL_YES", "PAGEWELL_NO", "PAGEWELL_REPLY",
    "PAGEWELL_ACKNOWLEDGE", "PAGEWELL_ALARM_DISMISS", "PAGEWELL_ALARM_SNOOZE_5",
    "PAGEWELL_ALARM_SNOOZE_15",
  ]

  let action: String
  let userText: String?
  let data: [String: Any]

  init?(_ response: UNNotificationResponse) {
    guard Self.actions.contains(response.actionIdentifier) else { return nil }
    action = response.actionIdentifier
    userText = (response as? UNTextInputNotificationResponse)?.userText
    let userInfo = response.notification.request.content.userInfo
    // Expo's push service nests the payload's data under "body".
    data = (userInfo["body"] as? [String: Any]) ?? (userInfo as? [String: Any]) ?? [:]
  }

  /// The request that carries this answer, or nil when it cannot be sent
  /// without the app (no response token, or the device is not registered).
  func request() -> URLRequest? {
    guard
      let token = data["responseToken"] as? String, !token.isEmpty,
      let base = Bundle.main.object(forInfoDictionaryKey: "PagewellApiUrl") as? String
    else { return nil }
    var body: [String: Any] = ["responseToken": token]
    let path: String

    switch action {
    case "PAGEWELL_ACKNOWLEDGE":
      guard let id = identifier("pageId") else { return nil }
      path = "/api/page-responses/\(id)/acknowledge"
    case "PAGEWELL_ALARM_DISMISS":
      guard let id = identifier("alarmId") else { return nil }
      path = "/api/alarm-responses/\(id)/dismiss"
    case "PAGEWELL_ALARM_SNOOZE_5", "PAGEWELL_ALARM_SNOOZE_15":
      guard let id = identifier("alarmId") else { return nil }
      body["minutes"] = action == "PAGEWELL_ALARM_SNOOZE_5" ? 5 : 15
      path = "/api/alarm-responses/\(id)/snooze"
    default:
      guard let id = identifier("interactionId"), let deviceId = keychainValue(deviceIdKey) else {
        return nil
      }
      body["deviceId"] = deviceId
      if action == "PAGEWELL_REPLY" {
        guard let text = userText?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty
        else { return nil }
        body["action"] = "reply"
        body["response"] = text
      } else {
        body["action"] = action.replacingOccurrences(of: "PAGEWELL_", with: "").lowercased()
      }
      path = "/api/interaction-responses/\(id)/respond"
    }

    guard
      let url = URL(string: base + path),
      let payload = try? JSONSerialization.data(withJSONObject: body)
    else { return nil }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = payload
    return request
  }

  private func identifier(_ key: String) -> String? {
    guard let value = data[key] as? String, !value.isEmpty else { return nil }
    return value.addingPercentEncoding(
      withAllowedCharacters: CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~")))
  }

  /// Stores the raw action for the app to send through its retry queues, and
  /// tells the person it was not sent yet.
  func handOffToApp() {
    var item: [String: Any] = ["actionIdentifier": action, "data": data]
    if let userText { item["userText"] = userText }
    if JSONSerialization.isValidJSONObject(item) {
      var items = (keychainValue(handoffKey))
        .flatMap { $0.data(using: .utf8) }
        .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] } ?? []
      items.append(item)
      if let encoded = try? JSONSerialization.data(withJSONObject: Array(items.suffix(20))),
        let text = String(data: encoded, encoding: .utf8)
      {
        storeKeychainValue(handoffKey, text)
      }
    }
    let content = UNMutableNotificationContent()
    content.title = "Your answer was not sent"
    content.body = "Open Pagewell to send it."
    content.userInfo = ["pagewellNotice": "answer-not-sent"]
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
  }
}

// expo-secure-store keeps a value as a generic password item whose service is
// "app:no-auth" and whose account and generic attributes are the key's bytes,
// so the app and JavaScript read and write the same items.
private func keychainQuery(_ key: String, service: String) -> [String: Any] {
  let encoded = Data(key.utf8)
  return [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrGeneric as String: encoded,
    kSecAttrAccount as String: encoded,
  ]
}

private func keychainValue(_ key: String) -> String? {
  for service in ["app:no-auth", "app"] {
    var query = keychainQuery(key, service: service)
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    query[kSecReturnData as String] = kCFBooleanTrue
    var item: CFTypeRef?
    if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data, let value = String(data: data, encoding: .utf8)
    {
      return value
    }
  }
  return nil
}

private func storeKeychainValue(_ key: String, _ value: String) {
  let query = keychainQuery(key, service: "app:no-auth")
  let data = Data(value.utf8)
  let status = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
  guard status == errSecItemNotFound else { return }
  var add = query
  add[kSecValueData as String] = data
  add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
  SecItemAdd(add as CFDictionary, nil)
}

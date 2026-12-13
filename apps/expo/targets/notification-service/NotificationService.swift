import Intents
import UIKit
import UserNotifications

/// Rewrites incoming Pagewell pushes into iOS communication notifications.
///
/// The server sends (via the Expo Push Service) a payload whose `data` object
/// carries `sourceName`, `avatarUrl`, `conversationId`, etc. On iOS, Expo
/// nests that object under `userInfo["body"]`; this extension also accepts the
/// same keys at the top level of `userInfo` for forwards compatibility.
final class NotificationService: UNNotificationServiceExtension {

  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttemptContent: UNMutableNotificationContent?

  private let completionLock = NSLock()
  private var didComplete = false

  /// Our own deadline, comfortably inside the ~30s system limit.
  private static let selfImposedTimeout: TimeInterval = 25

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    self.contentHandler = contentHandler
    let content =
      (request.content.mutableCopy() as? UNMutableNotificationContent)
      ?? UNMutableNotificationContent()
    self.bestAttemptContent = content

    // Timeout fallback: never hold the notification past our own deadline.
    DispatchQueue.global().asyncAfter(deadline: .now() + Self.selfImposedTimeout) { [weak self] in
      guard let self else { return }
      self.completeOnce(with: self.bestAttemptContent ?? content)
    }

    if let pageId = Self.pageId(from: request.content.userInfo) {
      // On-call pages keep their alarm sound and actions untouched. Repeat
      // alerts share an APNs collapse ID, so iOS replaces the alert on
      // screen; this also clears any earlier alert for the same page that
      // arrived with a different identifier (e.g. from an older server).
      Self.removeEarlierAlerts(forPage: pageId, keeping: request.identifier) { [weak self] in
        self?.completeOnce(with: content)
      }
      return
    }

    guard
      let data = Self.extractPagewellData(from: request.content.userInfo),
      let sourceName = data["sourceName"] as? String,
      !sourceName.isEmpty
    else {
      // Not a Pagewell communication payload — deliver unchanged.
      completeOnce(with: content)
      return
    }

    let conversationId =
      (data["conversationId"] as? String)
      ?? (data["serviceId"] as? String)
      ?? "pagewell"
    let avatarUrl = (data["avatarUrl"] as? String).flatMap(URL.init(string:))
    let pictureUrl = (data["pictureUrl"] as? String).flatMap(URL.init(string:))

    // The avatar and the picture download side by side; either failing only
    // drops that one, and the self-imposed deadline still delivers the push.
    let results = DownloadResults()
    let group = DispatchGroup()
    group.enter()
    downloadAvatar(avatarUrl) { avatar in
      results.set(avatar: avatar)
      group.leave()
    }
    group.enter()
    PictureAttachment.download(pictureUrl) { attachment in
      results.set(attachment: attachment)
      group.leave()
    }
    group.notify(queue: .global()) { [weak self] in
      guard let self else { return }
      let (avatar, attachment) = results.snapshot()
      self.applyCommunicationStyle(
        to: content,
        sourceName: sourceName,
        conversationId: conversationId,
        avatar: avatar,
        attachment: attachment
      )
    }
  }

  override func serviceExtensionTimeWillExpire() {
    completeOnce(with: bestAttemptContent ?? UNMutableNotificationContent())
  }

  // MARK: - Payload parsing

  /// Expo delivers the push message's `data` dictionary at `userInfo["body"]`.
  /// Accepts that envelope first, a JSON string variant, then top-level keys.
  static func extractPagewellData(from userInfo: [AnyHashable: Any]) -> [String: Any]? {
    if let body = userInfo["body"] as? [String: Any], body["sourceName"] != nil {
      return body
    }
    if let bodyString = userInfo["body"] as? String,
      let object = try? JSONSerialization.jsonObject(with: Data(bodyString.utf8)),
      let parsed = object as? [String: Any],
      parsed["sourceName"] != nil
    {
      return parsed
    }
    if userInfo["sourceName"] != nil {
      var result: [String: Any] = [:]
      for (key, value) in userInfo {
        if let key = key as? String {
          result[key] = value
        }
      }
      return result
    }
    return nil
  }

  // MARK: - On-call pages

  static let pageCategoryId = "PAGEWELL_PAGE_V1"

  /// Page ID of an on-call page alert (not the silent `page.claimed` command).
  static func pageId(from userInfo: [AnyHashable: Any]) -> String? {
    var candidates: [[String: Any]] = []
    if let body = userInfo["body"] as? [String: Any] { candidates.append(body) }
    if let bodyString = userInfo["body"] as? String,
      let object = try? JSONSerialization.jsonObject(with: Data(bodyString.utf8)),
      let parsed = object as? [String: Any]
    {
      candidates.append(parsed)
    }
    var topLevel: [String: Any] = [:]
    for (key, value) in userInfo {
      if let key = key as? String { topLevel[key] = value }
    }
    candidates.append(topLevel)
    for candidate in candidates {
      if candidate["categoryId"] as? String == pageCategoryId,
        let pageId = candidate["pageId"] as? String, !pageId.isEmpty
      {
        return pageId
      }
    }
    return nil
  }

  static func removeEarlierAlerts(
    forPage pageId: String,
    keeping identifier: String,
    completion: @escaping () -> Void
  ) {
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { delivered in
      let earlier =
        delivered
        .filter { $0.request.identifier != identifier }
        .filter { Self.pageId(from: $0.request.content.userInfo) == pageId }
        .map { $0.request.identifier }
      if !earlier.isEmpty {
        center.removeDeliveredNotifications(withIdentifiers: earlier)
      }
      completion()
    }
  }

  // MARK: - Avatar

  /// Avatars are fetched over HTTPS only, without following redirects, and
  /// abandoned past 10 s of silence or 2 MB so the extension stays well
  /// inside its memory and time budget.
  private func downloadAvatar(_ url: URL?, completion: @escaping (INImage?) -> Void) {
    guard let url, url.scheme?.lowercased() == "https" else {
      completion(nil)
      return
    }
    AvatarDownload.start(url) { data in
      completion(
        data.flatMap { bytes in
          // UIImage(data:) validates image container headers lazily without
          // decompressing the full bitmap into the 24 MB extension heap.
          guard let image = UIImage(data: bytes), image.size.width > 0, image.size.height > 0 else {
            return nil
          }
          return INImage(imageData: bytes)
        }
      )
    }
  }

  // MARK: - Communication notification

  private func applyCommunicationStyle(
    to content: UNMutableNotificationContent,
    sourceName: String,
    conversationId: String,
    avatar: INImage?,
    attachment: UNNotificationAttachment?
  ) {
    // Set before the intent styling so every fallback path below keeps it.
    if let attachment { content.attachments = [attachment] }
    let handle = INPersonHandle(value: "pagewell:\(conversationId)", type: .unknown)
    let sender = INPerson(
      personHandle: handle,
      nameComponents: nil,
      displayName: sourceName,
      image: avatar,
      contactIdentifier: nil,
      customIdentifier: "pagewell:\(conversationId)"
    )

    let intent = INSendMessageIntent(
      recipients: nil,
      outgoingMessageType: .outgoingMessageText,
      content: content.body,
      speakableGroupName: nil,
      conversationIdentifier: conversationId,
      serviceName: "Pagewell",
      sender: sender,
      attachments: nil
    )

    let interaction = INInteraction(intent: intent, response: nil)
    interaction.direction = .incoming
    interaction.donate { [weak self] error in
      guard let self else { return }
      if error != nil {
        self.completeOnce(with: content)
        return
      }
      do {
        let updated = try content.updating(from: intent)
        // Intent styling can replace the category, which would remove Pagewell's actions.
        let actionable =
          (updated.mutableCopy() as? UNMutableNotificationContent)
          ?? content
        actionable.categoryIdentifier = content.categoryIdentifier
        actionable.attachments = content.attachments
        self.completeOnce(with: actionable)
      } catch {
        self.completeOnce(with: content)
      }
    }
  }

  // MARK: - Completion

  /// Completes exactly once, no matter which path (success, error, timeout,
  /// or system expiration) gets here first.
  private func completeOnce(with content: UNNotificationContent) {
    completionLock.lock()
    guard !didComplete, let handler = contentHandler else {
      completionLock.unlock()
      return
    }
    didComplete = true
    completionLock.unlock()
    handler(content)
  }
}

/// What the two downloads produced; each writes its own field, the
/// completion reads both once the group is done.
private final class DownloadResults: @unchecked Sendable {
  private let lock = NSLock()
  private var avatar: INImage?
  private var attachment: UNNotificationAttachment?

  func set(avatar: INImage?) {
    lock.lock()
    self.avatar = avatar
    lock.unlock()
  }

  func set(attachment: UNNotificationAttachment?) {
    lock.lock()
    self.attachment = attachment
    lock.unlock()
  }

  func snapshot() -> (INImage?, UNNotificationAttachment?) {
    lock.lock()
    defer { lock.unlock() }
    return (avatar, attachment)
  }
}

/// The picture a sender attached to the notification (`data.pictureUrl`),
/// shown inside the notification. HTTPS only, no redirects, at most 5 MB and
/// the same 10 s / 15 s timeouts as the avatar. Only JPEG, PNG and GIF are
/// attached (what iOS renders); anything else, or any failure, delivers the
/// notification without it.
private enum PictureAttachment {
  static let maxBytes = 5 * 1024 * 1024

  static func download(_ url: URL?, completion: @escaping (UNNotificationAttachment?) -> Void) {
    guard let url, url.scheme?.lowercased() == "https" else {
      completion(nil)
      return
    }
    AvatarDownload.start(url, maxBytes: maxBytes) { data in
      completion(data.flatMap(attachment(from:)))
    }
  }

  /// Image type from the file's own bytes, not the server's Content-Type.
  static func fileExtension(for data: Data) -> String? {
    let head = [UInt8](data.prefix(8))
    if head.count >= 3, head[0] == 0xFF, head[1] == 0xD8, head[2] == 0xFF { return "jpg" }
    if head == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] { return "png" }
    if head.count >= 4, head[0] == 0x47, head[1] == 0x49, head[2] == 0x46, head[3] == 0x38 {
      return "gif"
    }
    return nil
  }

  static func attachment(from data: Data) -> UNNotificationAttachment? {
    guard
      let fileExtension = fileExtension(for: data),
      let image = UIImage(data: data), image.size.width > 0, image.size.height > 0
    else { return nil }
    let directory = FileManager.default.temporaryDirectory
      .appendingPathComponent("pagewell-picture-\(UUID().uuidString)", isDirectory: true)
    do {
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      let file = directory.appendingPathComponent("picture.\(fileExtension)")
      try data.write(to: file)
      return try UNNotificationAttachment(identifier: "pagewell-picture", url: file, options: nil)
    } catch {
      return nil
    }
  }
}

/// One bounded fetch (the avatar, or a notification picture). Calls
/// `completion` exactly once: with the body on a 2xx response within the size
/// cap, otherwise with nil.
private final class AvatarDownload: NSObject, URLSessionDataDelegate, @unchecked Sendable {
  private let maxBytes: Int
  private let lock = NSLock()
  private var data = Data()
  private var completion: ((Data?) -> Void)?

  private init(maxBytes: Int, completion: @escaping (Data?) -> Void) {
    self.maxBytes = maxBytes
    self.completion = completion
  }

  static func start(
    _ url: URL,
    maxBytes: Int = 2 * 1024 * 1024,
    completion: @escaping (Data?) -> Void
  ) {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 10
    configuration.timeoutIntervalForResource = 15
    let download = AvatarDownload(maxBytes: maxBytes, completion: completion)
    let session = URLSession(configuration: configuration, delegate: download, delegateQueue: nil)
    session.dataTask(with: url).resume()
    // Releases the session (and this delegate) once the task finishes.
    session.finishTasksAndInvalidate()
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    guard
      let http = response as? HTTPURLResponse,
      (200..<300).contains(http.statusCode),
      http.expectedContentLength <= Int64(maxBytes)
    else {
      completionHandler(.cancel)
      return
    }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive chunk: Data) {
    lock.lock()
    data.append(chunk)
    let tooLarge = data.count > maxBytes
    lock.unlock()
    if tooLarge { dataTask.cancel() }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    lock.lock()
    let handler = completion
    completion = nil
    let succeeded =
      error == nil && !data.isEmpty && data.count <= maxBytes
      && ((task.response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? false)
    let result = succeeded ? data : nil
    lock.unlock()
    handler?(result)
  }
}

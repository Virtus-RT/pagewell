import Foundation
import WatchConnectivity

/// Keeps the newest status timeline and delivers it to the watch app as its
/// application context: the system holds only the latest one and hands it
/// over when the watch app next runs, so a watch that is off or out of range
/// catches up on its own. Nothing is sent while no watch has the app installed.
final class PagewellWatchSession: NSObject, WCSessionDelegate {
  static let shared = PagewellWatchSession()

  private let lock = NSLock()
  private var latest: String?

  func send(_ timelineJson: String) {
    guard WCSession.isSupported() else { return }
    lock.lock()
    latest = timelineJson
    lock.unlock()

    let session = WCSession.default
    if session.delegate == nil { session.delegate = self }
    if session.activationState == .activated {
      flush(session)
    } else {
      session.activate()
    }
  }

  private func flush(_ session: WCSession) {
    lock.lock()
    let json = latest
    lock.unlock()
    guard let json, session.isPaired, session.isWatchAppInstalled else { return }
    try? session.updateApplicationContext(["timeline": json])
  }

  func session(
    _ session: WCSession,
    activationDidCompleteWith activationState: WCSessionActivationState,
    error: Error?
  ) {
    if activationState == .activated { flush(session) }
  }

  func sessionWatchStateDidChange(_ session: WCSession) {
    if session.activationState == .activated { flush(session) }
  }

  func sessionDidBecomeInactive(_ session: WCSession) {}

  func sessionDidDeactivate(_ session: WCSession) {
    session.activate()
  }
}

import ExpoModulesCore

/// Hands the status widget's timeline JSON to the paired Apple Watch app.
public class PagewellWatchSyncModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PagewellWatchSync")

    AsyncFunction("sendAsync") { (timelineJson: String) in
      PagewellWatchSession.shared.send(timelineJson)
    }
  }
}

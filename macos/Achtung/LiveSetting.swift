import AchtungDomain
import SwiftUI

/// The user's choice in Settings of what Live does with resolved alerts.
enum LiveSetting {
    static let resolvedKey = "resolvedInLive"

    /// How long resolved alerts stay. Fixed, but a Debug build can shorten it to see cards
    /// leave: `macos/scripts/demo.sh -liveGraceSeconds 30`.
    static var gracePeriod: TimeInterval {
        #if DEBUG
            let seconds = UserDefaults.standard.double(forKey: "liveGraceSeconds")
            if seconds > 0 { return seconds }
        #endif
        return ResolvedInLive.gracePeriod
    }
}

extension ResolvedInLive {
    fileprivate var title: String {
        switch self {
        case .keep: "Keep"
        case .hideAfterGracePeriod: "Hide after 15 minutes"
        case .hideAtOnce: "Hide at once if you saw it fire"
        }
    }
}

/// What Live does with resolved alerts, in Settings › General.
struct ResolvedInLivePicker: View {
    @AppStorage(LiveSetting.resolvedKey) private var resolved = ResolvedInLive.hideAfterGracePeriod

    var body: some View {
        Picker("Resolved in Live", selection: $resolved) {
            ForEach(ResolvedInLive.allCases, id: \.self) { Text($0.title) }
        }
        Text(
            "An alert that fired and resolved while you weren't looking, or that keeps coming "
                + "back, stays until you have seen it, and 15 minutes more. Hiding never marks an "
                + "alert read. With Unread only off, Live shows them all."
        )
        .font(.caption)
        .foregroundStyle(.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }
}

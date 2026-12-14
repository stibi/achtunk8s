import AchtungAPI
import AchtungDomain
import Foundation

/// The routes while someone edits them in the Notification Routing window (ADR 0031): the
/// draft, what it would have posted in the last 7 days (checked by the server as it
/// changes), and label suggestions for its conditions. Nothing reaches the server's file
/// until a save in the review sheet.
@Observable @MainActor
final class RoutingEditor {
    /// How long typing pauses before the draft is checked again.
    static let checkDelay: Duration = .milliseconds(600)

    var draft: RoutingDraft {
        didSet {
            if draft.routes != oldValue.routes { scheduleCheck() }
        }
    }
    /// What the draft would have posted; nil until the first check comes back.
    private(set) var check: RoutingCheck?
    /// The draft's route ids when `check` was made, in its order.
    private var checkedIDs: [UUID] = []
    /// Why the draft wouldn't load, in the server's words; nil when it would.
    private(set) var problem: String?
    private(set) var labels: [LabelSuggestion] = []

    private let server: AchtungServer
    private var checking: Task<Void, Never>?

    init(draft: RoutingDraft, server: AchtungServer) {
        self.draft = draft
        self.server = server
    }

    /// Loads the label suggestions and checks the draft as it is.
    func start() async {
        scheduleCheck(after: .zero)
        // Only suggestions: without them the fields still take any label.
        labels = (try? await server.notificationLabels()) ?? []
    }

    /// The draft's routes and formats, as a save sends them.
    var change: RoutingChange { .routing(routes: draft.routes, formats: draft.formats) }

    /// The activity of the route with `id` in the latest check, if it matches the draft.
    func activity(of id: UUID) -> RouteActivity? {
        guard let check, let index = checkedIDs.firstIndex(of: id),
            check.routes.indices.contains(index)
        else { return nil }
        return check.routes[index]
    }

    /// The values seen for `label`, the most frequent first.
    func values(of label: String) -> [String] {
        labels.first { $0.name == label }?.values ?? []
    }

    /// The card `format` makes of the occurrence, with the draft's formats.
    func preview(occurrenceID: Int, format: String) async -> Result<
        NotificationPreview, ServerError
    > {
        do throws(ServerError) {
            return .success(
                try await server.previewNotification(
                    occurrenceID: occurrenceID, format: format, resolved: false,
                    formats: draft.formats))
        } catch {
            return .failure(error)
        }
    }

    private func scheduleCheck(after delay: Duration = RoutingEditor.checkDelay) {
        checking?.cancel()
        let change = change
        let ids = draft.items.map(\.id)
        let server = server
        checking = Task {
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            do throws(ServerError) {
                let result = try await server.checkNotificationRouting(change)
                guard !Task.isCancelled else { return }
                check = result
                checkedIDs = ids
                problem = nil
            } catch {
                guard !Task.isCancelled else { return }
                // Keep the last counts: a half-typed regex shouldn't blank the window.
                problem = error.detail
            }
        }
    }
}

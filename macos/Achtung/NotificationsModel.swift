import AchtungAPI
import AchtungDomain
import Foundation

/// The Notifications window's data (ADR 0031), from the server at `baseURL`: the routing the
/// server uses, each destination's health, what the routes would have posted in the last
/// 7 days and the routing's history. Editing happens in `editor`, saving in the review sheet.
@Observable @MainActor
final class NotificationsModel {
    /// How often the window rereads while it is open: the server rereads its file every
    /// 10 seconds, and a destination's health changes with every card.
    static let refreshInterval: Duration = .seconds(30)

    private(set) var config: NotificationConfig?
    /// By destination id.
    private(set) var health: [String: DestinationHealth] = [:]
    private(set) var check: RoutingCheck?
    /// Newest first; empty when the server keeps none.
    private(set) var versions: [ConfigVersion] = []
    /// The routes being edited; nil while the window only shows them.
    private(set) var editor: RoutingEditor?
    /// Why the last reload failed; nil once one succeeds. What loaded before stays.
    private(set) var problem: ServerError?
    private(set) var isLoading = false

    private let server: AchtungServer

    init(baseURL: URL) {
        server = .signedIn(at: baseURL)
    }

    /// Reads all three again, at the same time, and shows them together.
    func reload() async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        let server = server
        async let config = Self.result { () async throws(ServerError) in
            try await server.notificationConfig()
        }
        async let health = Self.result { () async throws(ServerError) in
            try await server.notificationDestinations()
        }
        async let check = Self.result { () async throws(ServerError) in
            try await server.checkNotificationRouting()
        }
        do throws(ServerError) {
            // Shown together, so the check's routes are the config's routes.
            let (newConfig, newHealth, newCheck) = (
                try await config.get(), try await health.get(), try await check.get()
            )
            self.config = newConfig
            self.health = Dictionary(
                newHealth.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            self.check = newCheck
            problem = nil
            await reloadVersions()
        } catch {
            guard !Task.isCancelled else { return }
            problem = error
        }
    }

    /// The history is extra: a server without it still shows the routing, and a failed read
    /// keeps the list it had rather than emptying it.
    private func reloadVersions() async {
        do throws(ServerError) {
            versions = try await server.notificationConfigVersions()
        } catch .notFound {
            versions = []
        } catch {
            return
        }
    }

    /// Starts editing a copy of the routing, when the server can save it.
    func startEditing() {
        guard editor == nil, let config, let draft = RoutingDraft(config: config) else { return }
        let editor = RoutingEditor(draft: draft, server: server)
        self.editor = editor
        Task { await editor.start() }
    }

    /// Drops the copy, saved or not.
    func stopEditing() {
        editor = nil
    }

    /// What `change` would have posted, and the file a save would write.
    func review(_ change: RoutingChange) async -> Result<RoutingCheck, ServerError> {
        let server = server
        return await Self.result { () async throws(ServerError) in
            try await server.checkNotificationRouting(change)
        }
    }

    /// Saves `change`; once saved, editing ends and the window reads the new routing.
    func save(_ change: RoutingChange, baseVersion: String) async -> Result<
        SaveOutcome, ServerError
    > {
        let server = server
        let outcome = await Self.result { () async throws(ServerError) in
            try await server.saveNotificationConfig(change, baseVersion: baseVersion)
        }
        if case .success(.saved) = outcome {
            // The new version, not one a refresh already in flight reads; editing ends
            // once it is here, so the window selects the saved route in it.
            while isLoading { try? await Task.sleep(for: .milliseconds(100)) }
            await reload()
            editor = nil
        }
        return outcome
    }

    /// The file as it was in `version`.
    func file(of version: ConfigVersion) async -> Result<String, ServerError> {
        let server = server
        return await Self.result { () async throws(ServerError) in
            try await server.notificationConfigFile(version: version.id)
        }
    }

    /// Posts a test card to `destination` now.
    func sendTestCard(to destination: String) async -> Result<TestCardOutcome, ServerError> {
        let server = server
        return await Self.result { () async throws(ServerError) in
            try await server.sendTestCard(to: destination)
        }
    }

    /// `async let` forgets a typed error; a Result keeps it.
    private nonisolated static func result<Value: Sendable>(
        _ call: @Sendable () async throws(ServerError) -> Value
    ) async -> Result<Value, ServerError> {
        do throws(ServerError) {
            return .success(try await call())
        } catch {
            return .failure(error)
        }
    }

    /// The activity of the route at `index`, once the check is there and still matches the
    /// config (the server may have reloaded its file in between).
    func activity(ofRoute index: Int) -> RouteActivity? {
        guard let check, let config, check.routes.count == config.routes.count else { return nil }
        return check.routes[index]
    }

    /// The routes that send to `destination`, with their index.
    func routes(to destination: String) -> [(index: Int, route: NotificationRoute)] {
        (config?.routes ?? []).enumerated()
            .filter { $0.element.destination == destination }
            .map { (index: $0.offset, route: $0.element) }
    }

    /// The routes that use `format`, with their index.
    func routes(using format: String) -> [(index: Int, route: NotificationRoute)] {
        (config?.routes ?? []).enumerated()
            .filter { $0.element.format == format }
            .map { (index: $0.offset, route: $0.element) }
    }
}

extension AppModel {
    /// Shows the occurrence in the main window; why it couldn't, otherwise.
    func openOccurrence(id: Int) async -> String? {
        guard let inbox else { return "Achtung isn't connected to a server." }
        do throws(ServerError) {
            open(.occurrence(try await inbox.occurrence(withID: id)))
            return nil
        } catch {
            return "Couldn't open the alert: \(error.detail)"
        }
    }
}

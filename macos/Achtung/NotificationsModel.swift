import AchtungAPI
import AchtungDomain
import Foundation

/// The Notifications window's data (ADR 0031), from the server at `baseURL`: the routing the
/// server uses, each destination's health and what the routes would have posted in the last
/// 7 days. Read only: the routes are edited in the server's config for now.
@Observable @MainActor
final class NotificationsModel {
    /// How often the window rereads while it is open: the server rereads its file every
    /// 10 seconds, and a destination's health changes with every card.
    static let refreshInterval: Duration = .seconds(30)

    private(set) var config: NotificationConfig?
    /// By destination id.
    private(set) var health: [String: DestinationHealth] = [:]
    private(set) var check: RoutingCheck?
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
        } catch {
            guard !Task.isCancelled else { return }
            problem = error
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

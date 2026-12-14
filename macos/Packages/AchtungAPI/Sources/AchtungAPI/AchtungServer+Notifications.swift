import AchtungDomain
import Foundation

// Chat notification routing (ADR 0030, 0031), read only: the config the server uses, each
// destination's health, and what the routes would have posted in the last 7 days. A 404 is
// a server older than this, whose answer for a path it doesn't know looks the same.

extension AchtungServer {
    /// The routing as the server uses it now.
    public func notificationConfig() async throws(ServerError) -> NotificationConfig {
        try await call {
            switch try await client.getNotificationConfig() {
            case .ok(let response):
                return try response.body.json.domain()
            case .undocumented(404, _):
                throw ServerError.notFound(Self.noNotifications)
            case .undocumented(let status, _):
                throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// Each configured destination's latest card, the last 24 hours and whether it is held.
    public func notificationDestinations() async throws(ServerError) -> [DestinationHealth] {
        try await call {
            switch try await client.listNotificationDestinations() {
            case .ok(let response):
                return try response.body.json.destinations.map { try $0.domain() }
            case .undocumented(404, _):
                throw ServerError.notFound(Self.noNotifications)
            case .undocumented(let status, _):
                throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// What the current routes would have posted for the alerts that fired in the last
    /// 7 days.
    public func checkNotificationRouting() async throws(ServerError) -> RoutingCheck {
        try await call {
            switch try await client.checkNotificationRouting(body: .json(.init())) {
            case .ok(let response):
                return try response.body.json.domain()
            case .unprocessableContent(let response):
                // Only a draft can be invalid, and this sends none.
                throw ServerError.rejected(try response.body.json.error)
            case .undocumented(404, _):
                throw ServerError.notFound(Self.noNotifications)
            case .undocumented(let status, _):
                throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    private static let noNotifications =
        "The server is older than this app and can't show its notification routing yet."
}

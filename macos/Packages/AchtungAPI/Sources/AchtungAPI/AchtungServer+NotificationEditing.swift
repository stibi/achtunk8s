import AchtungDomain
import Foundation

// Changing the chat notification routing from the app (ADR 0031): saving, the history,
// label suggestions, a card's preview and a test card. The server checks and writes; an
// answer it documents comes back as an outcome, anything else as a ServerError.

extension AchtungServer {
    /// Saves `change` over the version editing began from.
    public func saveNotificationConfig(_ change: RoutingChange, baseVersion: String)
        async throws(ServerError) -> SaveOutcome
    {
        let fields = change.fields
        let body = Operations.SaveNotificationConfig.Input.Body.JsonPayload(
            baseVersion: baseVersion, routing: fields.routing.map { .init(value1: $0) },
            yaml: fields.yaml)
        return try await call {
            switch try await client.saveNotificationConfig(body: .json(body)) {
            case .ok(let response): .saved(version: try response.body.json.version)
            case .conflict(let response): .conflict(try response.body.json.error)
            case .unprocessableContent(let response): .invalid(try response.body.json.error)
            case .forbidden(let response): .readOnly(try response.body.json.error)
            case .badGateway(let response): .failed(try response.body.json.error)
            case .undocumented(404, _): throw ServerError.notFound(Self.noNotifications)
            case .undocumented(let status, _): throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// The routing's versions, newest first.
    public func notificationConfigVersions() async throws(ServerError) -> [ConfigVersion] {
        try await call {
            switch try await client.listNotificationConfigVersions() {
            case .ok(let response): try response.body.json.versions.map(\.domain)
            case .undocumented(404, _): throw ServerError.notFound(Self.noNotifications)
            case .undocumented(let status, _): throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// The file as it was in version `id`.
    public func notificationConfigFile(version id: Int) async throws(ServerError) -> String {
        try await call {
            switch try await client.getNotificationConfigVersion(path: .init(id: id)) {
            case .ok(let response): try response.body.json.yaml
            case .notFound(let response): throw ServerError.notFound(try response.body.json.error)
            case .undocumented(let status, _): throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// The labels of recent alerts and their frequent values, by name.
    public func notificationLabels() async throws(ServerError) -> [LabelSuggestion] {
        try await call {
            switch try await client.listNotificationLabels() {
            case .ok(let response):
                try response.body.json.labels.map {
                    LabelSuggestion(name: $0.name, values: $0.values.map(\.value))
                }
            case .undocumented(404, _): throw ServerError.notFound(Self.noNotifications)
            case .undocumented(let status, _): throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// The card `format` makes of the occurrence, firing or resolved. `formats` are the ones
    /// being edited, in place of the server's.
    public func previewNotification(
        occurrenceID: Int, format: String, resolved: Bool, formats: [NotificationFormat]? = nil
    ) async throws(ServerError) -> NotificationPreview {
        let body = Operations.PreviewNotification.Input.Body.JsonPayload(
            occurrenceId: occurrenceID, format: format, resolved: resolved,
            formats: formats?.map(\.input))
        return try await call {
            switch try await client.previewNotification(body: .json(body)) {
            case .ok(let response): try response.body.json.domain
            case .notFound(let response): throw ServerError.notFound(try response.body.json.error)
            case .unprocessableContent(let response):
                throw ServerError.rejected(try response.body.json.error)
            case .undocumented(let status, _): throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// Posts a test card to `destination` now.
    public func sendTestCard(to destination: String) async throws(ServerError)
        -> TestCardOutcome
    {
        try await call {
            switch try await client.sendNotificationTest(
                path: .init(id: destination), body: .json(.init()))
            {
            case .ok(let response): .sent(try response.body.json.outcome)
            case .conflict(let response): .held(try response.body.json.error)
            case .badGateway(let response): .failed(try response.body.json.error)
            case .notFound(let response): throw ServerError.notFound(try response.body.json.error)
            case .undocumented(let status, _): throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }
}

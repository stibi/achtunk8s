import AchtungDomain
import Foundation
import Testing

@testable import AchtungAPI

private func server(_ path: String, _ status: Int, _ fixture: String, log: RequestLog? = nil)
    -> AchtungServer
{
    AchtungServer(
        baseURL: URL(filePath: "/"),
        transport: StubTransport(
            routes: [path: .init(status: status, fixture: fixture)], log: log))
}

private func sentJSON(_ log: RequestLog) async throws -> [String: Any] {
    let body = try #require(await log.bodies.first)
    return try #require(try JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any])
}

private let route = NotificationRoute(
    name: "Payments", enabled: true, destination: "payments", format: "short",
    severities: [.critical], instances: nil, channels: ["example-prod"],
    conditions: [LabelCondition(label: "alertname", operator: .isNoneOf, values: ["Watchdog"])],
    postsResolves: true, postsResends: false)

@Test func theConfigSaysWhetherItCanBeSavedAndHoldsItsFile() async throws {
    let config = try await server("/api/notifications/config", 200, "notification-config")
        .notificationConfig()

    #expect(config.editing == .editable(version: "48211"))
    #expect(config.yaml?.hasPrefix("routes:") == true)
}

@Test func savesTheRoutesInTheConfigsShapeOverTheVersionEditingBeganFrom() async throws {
    let log = RequestLog()
    let format = NotificationFormat(
        id: "short", title: "{{labels.pod}}", subject: nil, summary: nil, text: nil,
        facts: [.init(name: "Team", value: "{{labels.team}}")], links: ["runbook"], labels: nil)

    let outcome = try await server("/api/notifications/config", 200, "notification-saved", log: log)
        .saveNotificationConfig(.routing(routes: [route], formats: [format]), baseVersion: "48211")

    #expect(outcome == .saved(version: "48212"))
    let sent = try await sentJSON(log)
    #expect(sent["baseVersion"] as? String == "48211")
    #expect(sent["yaml"] == nil)
    let routing = try #require(sent["routing"] as? [String: Any])
    let routes = try #require(routing["routes"] as? [[String: Any]])
    #expect(routes.first?["severity"] as? [String] == ["critical"])
    #expect(routes.first?["instance"] == nil)
    let match = try #require(routes.first?["match"] as? [[String: Any]])
    #expect(match.first?["operator"] as? String == "notIn")
    let formats = try #require(routing["formats"] as? [[String: Any]])
    #expect(formats.first?["links"] as? [String] == ["runbook"])
}

@Test func aSaveThatLostARaceOrWouldntLoadSaysWhy() async throws {
    let conflict = try await server("/api/notifications/config", 409, "notification-save-conflict")
        .saveNotificationConfig(.yaml("routes: []\n"), baseVersion: "1")
    let invalid = try await server("/api/notifications/config", 422, "notification-save-invalid")
        .saveNotificationConfig(.yaml("routes: []\n"), baseVersion: "1")

    let reason =
        "Someone saved the routing since you opened it. Reload it and make your change again."
    #expect(conflict == .conflict(reason))
    #expect(invalid == .invalid("routes.0.destination: Unknown destination nowhere"))
}

@Test func checksAChangeWithoutSavingIt() async throws {
    let log = RequestLog()

    _ = try await server("/api/notifications/check", 200, "notification-check", log: log)
        .checkNotificationRouting(.yaml("routes: []\n"))

    #expect(try await sentJSON(log)["yaml"] as? String == "routes: []\n")
}

@Test func aChangeThatWouldntLoadIsRejectedWithTheReason() async {
    await #expect(throws: ServerError.rejected("routes.0.destination: Unknown destination nowhere"))
    {
        try await server("/api/notifications/check", 422, "notification-save-invalid")
            .checkNotificationRouting(.yaml("routes: [nowhere]"))
    }
}

@Test func readsTheHistoryAndAVersionsFile() async throws {
    let versions = try await server(
        "/api/notifications/config/versions", 200, "notification-versions"
    ).notificationConfigVersions()
    let file = try await server(
        "/api/notifications/config/versions/12", 200, "notification-version"
    ).notificationConfigFile(version: 12)

    #expect(versions.map(\.author) == ["Saved by Ada Example", "Changed outside the app"])
    #expect(file == "routes:\n  - destination: platform\n")
}

@Test func readsLabelSuggestions() async throws {
    let labels = try await server("/api/notifications/labels", 200, "notification-labels")
        .notificationLabels()

    #expect(labels.map(\.name) == ["alertname", "namespace"])
    #expect(labels.first?.values == ["KubePodCrashLooping", "TargetDown"])
}

@Test func previewsTheCardAFormatMakes() async throws {
    let log = RequestLog()

    let preview = try await server(
        "/api/notifications/preview", 200, "notification-preview", log: log
    ).previewNotification(occurrenceID: 9, format: "short", resolved: false)

    #expect(preview.state == .firing)
    #expect(preview.severity == .warning)
    #expect(preview.place == "lab / example-prod")
    #expect(preview.links == ["Runbook"])
    #expect(preview.facts == [.init(name: "Team", value: "platform")])
    let sent = try await sentJSON(log)
    #expect(sent["occurrenceId"] as? Int == 9)
    #expect(sent["formats"] == nil)
}

@Test func sendsATestCardAndSaysWhenTheDestinationWaits() async throws {
    let sent = try await server(
        "/api/notifications/destinations/payments/test", 200, "notification-test-sent"
    ).sendTestCard(to: "payments")
    let held = try await server(
        "/api/notifications/destinations/payments/test", 409, "notification-test-held"
    ).sendTestCard(to: "payments")

    #expect(sent == .sent("HTTP 202"))
    guard case .held(let reason) = held else {
        Issue.record("expected held, got \(held)")
        return
    }
    #expect(reason.contains("takes no card until"))
}

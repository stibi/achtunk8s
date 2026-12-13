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

@Test func readsTheRoutingWithEachLabelsCondition() async throws {
    let config = try await server("/api/notifications/config", 200, "notification-config")
        .notificationConfig()

    #expect(config.source == .file)
    #expect(config.error == nil)
    #expect(config.routes.count == 3)
    let first = try #require(config.routes.first)
    #expect(first.name == "Crash loops in prod")
    #expect(first.severities == [.critical, .warning])
    #expect(first.instances == ["lab"])
    #expect(first.channels == nil)
    #expect(
        first.conditions == [
            LabelCondition(label: "alertname", operator: .isOneOf, values: ["KubePodCrashLooping"]),
            LabelCondition(label: "team", operator: .isNoneOf, values: ["db"]),
            LabelCondition(label: "pod", operator: .matches, values: ["api-.*"]),
            LabelCondition(label: "node", operator: .isAbsent, values: []),
        ])
    #expect(config.routes[1].postsResends && !config.routes[1].postsResolves)
    #expect(!config.routes[2].enabled)
    #expect(config.formats.map(\.id) == ["short"])
    #expect(config.formats.first?.facts == [.init(name: "Team", value: "{{labels.team}}")])
    #expect(config.destinations.map(\.id) == ["platform", "payments"])
}

@Test func anInvalidFileSaysWhy() async throws {
    let config = try await server(
        "/api/notifications/config", 200, "notification-config-invalid-file"
    ).notificationConfig()

    #expect(config.error?.contains("routes[0].enabled") == true)
}

@Test func readsEachDestinationsHealth() async throws {
    let health = try await server(
        "/api/notifications/destinations", 200, "notification-destinations-failing"
    ).notificationDestinations()

    #expect(health.map(\.id) == ["platform", "payments"])
    #expect(health[0].last?.status == .sent)
    #expect(health[0].last?.outcome == "HTTP 202")
    #expect(health[0].state == .healthy)
    #expect(health[1].last?.status == .failed)
    #expect(health[1].pending == 3)
    #expect(health[1].heldUntil != nil)
    #expect(health[1].retrying == 2)
    #expect(health[1].retryOutcome == "HTTP 500")
    #expect(health[1].state == .failing)
}

@Test func aDestinationWithoutCardsHasNoLatestAndIsQuiet() async throws {
    let health = try await server(
        "/api/notifications/destinations", 200, "notification-destinations"
    )
    .notificationDestinations()

    #expect(health[0].last?.sentAt != nil)
    #expect(health[0].state == .healthy)
    #expect(health[1].last == nil)
    #expect(health[1].retryOutcome == nil)
    #expect(health[1].state == .quiet)
}

@Test func checksWhatTheRoutesWouldHavePosted() async throws {
    let log = RequestLog()

    let check = try await server("/api/notifications/check", 200, "notification-check", log: log)
        .checkNotificationRouting()

    #expect(check.firings == 2)
    #expect(!check.truncated)
    #expect(check.routes.map(\.sends) == [1, 1, 0])
    #expect(check.routes[1].shadowed == 1)
    #expect(check.routes[0].latest.first?.title == "KubePodCrashLooping")
    #expect(check.routes[0].latest.first?.channel == "example-prod")
    #expect(check.destinations == ["platform": 2, "payments": 0])
    let body = try #require(await log.bodies.first)
    let sent = try JSONSerialization.jsonObject(with: Data(body.utf8)) as? [String: Any]
    #expect(sent?.isEmpty == true)
}

@Test func anOlderServerSaysItCantShowRoutingYet() async {
    await #expect(throws: ServerError.self) {
        try await server("/api/notifications/config", 404, "notification-config")
            .notificationConfig()
    }
}

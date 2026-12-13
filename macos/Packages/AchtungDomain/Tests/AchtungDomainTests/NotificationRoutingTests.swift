import AchtungDomain
import Foundation
import Testing

private func route(
    name: String? = nil, severities: [Severity]? = nil, instances: [String]? = nil,
    channels: [String]? = nil, conditions: [LabelCondition] = []
) -> NotificationRoute {
    NotificationRoute(
        name: name, enabled: true, destination: "teams-test", format: "default",
        severities: severities, instances: instances, channels: channels,
        conditions: conditions, postsResolves: true, postsResends: false)
}

@Test func aRouteReadsAsWhatItTakesAndWhereItSends() {
    let devops = route(instances: ["onprem"], channels: ["devops"])
    #expect(devops.filters == ["arrived at onprem / devops"])
    #expect(devops.summary == "Arrived at onprem / devops → teams-test")

    let payments = route(
        severities: [.critical, .warning],
        conditions: [
            LabelCondition(label: "namespace", operator: .isOneOf, values: ["a", "b", "c"]),
            LabelCondition(label: "alertname", operator: .isNoneOf, values: ["Watchdog"]),
            LabelCondition(label: "pod", operator: .matches, values: ["api-.*"]),
            LabelCondition(label: "team", operator: .isPresent, values: []),
            LabelCondition(label: "node", operator: .isAbsent, values: []),
        ])
    #expect(
        payments.filters == [
            "severity is critical or warning", "namespace is a, b or c",
            "alertname isn't Watchdog", "pod matches api-.*", "team is set", "node isn't set",
        ])
    #expect(route(channels: ["web"]).filters == ["arrived at channel web"])
    #expect(route(instances: ["cdx", "dat"]).filters == ["arrived at cdx or dat"])
}

@Test func aRouteWithoutFiltersTakesEveryAlertAndANameWinsOverTheSummary() {
    #expect(route().summary == "Every alert → teams-test")
    #expect(route().title == "Every alert → teams-test")
    #expect(route(name: "DevOps").title == "DevOps")
}

@Test func aRoutesActivitySaysWhetherItEverPosts() {
    #expect(RouteActivity(sends: 0, shadowed: 0, latest: []).verdict == "never matched")
    #expect(
        RouteActivity(sends: 0, shadowed: 3, latest: []).verdict
            == "matched 3, all taken by an earlier route")
    #expect(RouteActivity(sends: 12, shadowed: 3, latest: []).verdict == "12 in 7 days")
}

@Test func aDestinationsStateIsItsWorstNews() {
    func health(
        failed: Int = 0, sent: Int = 0, pending: Int = 0, retrying: Int = 0, held: Date? = nil
    ) -> DestinationHealth {
        DestinationHealth(
            destination: NotificationDestination(id: "d", kind: "teams-webhook"), last: nil,
            sent: sent, failed: failed, skipped: 0, pending: pending, retrying: retrying,
            retryOutcome: retrying > 0 ? "HTTP 500" : nil, heldUntil: held)
    }
    #expect(health(failed: 1, sent: 5, retrying: 1, held: Fixture.start).state == .failing)
    // Retried cards are news before they give up: never green meanwhile.
    #expect(health(sent: 5, pending: 2, retrying: 1, held: Fixture.start).state == .retrying)
    #expect(health(sent: 5, held: Fixture.start).state == .held)
    #expect(health(sent: 5).state == .healthy)
    // Queued but nothing went out yet: not green either.
    #expect(health(pending: 3).state == .quiet)
    #expect(health().state == .quiet)
}

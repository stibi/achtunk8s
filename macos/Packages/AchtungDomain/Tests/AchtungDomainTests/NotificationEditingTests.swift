import AchtungDomain
import Foundation
import Testing

private func route(_ destination: String, name: String? = nil) -> NotificationRoute {
    NotificationRoute(
        name: name, enabled: true, destination: destination, format: "default",
        severities: nil, instances: nil, channels: nil, conditions: [],
        postsResolves: true, postsResends: false)
}

private func config(_ editing: NotificationEditability) -> NotificationConfig {
    NotificationConfig(
        source: .file, error: nil, routes: [route("a"), route("b"), route("c")], formats: [],
        destinations: [], yaml: "routes: []\n", editing: editing)
}

@Test func aDraftOnlyExistsForARoutingTheAppMaySave() throws {
    #expect(RoutingDraft(config: config(.readOnly(reason: "No ConfigMap"))) == nil)

    let draft = try #require(RoutingDraft(config: config(.editable(version: "7"))))

    #expect(draft.baseVersion == "7")
    #expect(draft.routes.map(\.destination) == ["a", "b", "c"])
    #expect(!draft.isChanged)
}

@Test func aDraftMovesAddsCopiesAndRemovesRoutesKeepingTheirIds() throws {
    var draft = try #require(RoutingDraft(config: config(.editable(version: "7"))))
    let first = draft.items[0].id

    draft.move(fromOffsets: [0], toOffset: 3)
    #expect(draft.routes.map(\.destination) == ["b", "c", "a"])
    #expect(draft.index(of: first) == 2)
    #expect(draft.isChanged)

    let added = draft.add(destination: "d")
    #expect(draft[added]?.enabled == false)
    #expect(draft[added]?.conditions == [])

    draft[first]?.name = "Payments"
    let duplicated = draft.duplicate(first)
    let copy = try #require(duplicated)
    #expect(draft.index(of: copy) == 3)
    #expect(draft[copy]?.name == "Payments (copy)")
    #expect(draft[copy]?.enabled == false)

    draft.remove(first)
    draft.remove(copy)
    draft.remove(added)
    #expect(draft.routes.map(\.destination) == ["b", "c"])
}

@Test func movingUpPlacesTheRouteBeforeTheTarget() throws {
    var draft = try #require(RoutingDraft(config: config(.editable(version: "7"))))

    draft.move(fromOffsets: [2], toOffset: 0)

    #expect(draft.routes.map(\.destination) == ["c", "a", "b"])
}

@Test func aDiffKeepsCommonLinesAndShowsWhatChanged() {
    let old = "routes:\n  - destination: a\n    severity: critical\n"
    let new = "routes:\n  - destination: a\n    severity: warning\n  - destination: b\n"

    #expect(
        DiffLine.between(old, new) == [
            DiffLine(.same, "routes:"),
            DiffLine(.same, "  - destination: a"),
            DiffLine(.removed, "    severity: critical"),
            DiffLine(.added, "    severity: warning"),
            DiffLine(.added, "  - destination: b"),
        ])
    #expect(DiffLine.between(old, old).allSatisfy { $0.change == .same })
    #expect(DiffLine.between("", "a\n") == [DiffLine(.added, "a")])
}

@Test func aFoldedDiffKeepsTheChangesAndTheirContext() {
    let old = (1...12).map { "line \($0)" }.joined(separator: "\n")
    let new = old.replacingOccurrences(of: "line 6", with: "line six")

    let rows = DiffLine.folded(DiffLine.between(old, new), context: 2)

    #expect(
        rows == [
            .skipped(3),
            .line(DiffLine(.same, "line 4")), .line(DiffLine(.same, "line 5")),
            .line(DiffLine(.removed, "line 6")), .line(DiffLine(.added, "line six")),
            .line(DiffLine(.same, "line 7")), .line(DiffLine(.same, "line 8")),
            .skipped(4),
        ])
    #expect(DiffLine.folded(DiffLine.between(old, old)) == [.skipped(12)])
}

@Test func aConditionWithoutALabelIsLeftOutOfTheSummary() {
    var unfinished = route("team-a")
    unfinished.conditions = [LabelCondition(label: "", operator: .isOneOf, values: [])]

    #expect(unfinished.summary == "Every alert → team-a")
}

@Test func aVersionSaysWhoChangedIt() {
    let saved = ConfigVersion(id: 1, savedAt: .now, origin: .app, savedBy: "Ada Example")
    let outside = ConfigVersion(id: 2, savedAt: .now, origin: .outside, savedBy: nil)

    #expect(saved.author == "Saved by Ada Example")
    #expect(outside.author == "Changed outside the app")
}

private func occurrence(labels: [String: String]) -> Occurrence {
    Occurrence(
        id: 1, channel: ChannelID(instance: "example", slug: "databases"),
        source: "alertmanager",
        alert: IncomingAlert(
            sourceKey: "disk", severity: .warning, title: "Disk almost full", summary: nil,
            labels: labels, annotations: [:], startsAt: Fixture.minutes(0), links: [],
            state: .firing),
        firstReceivedAt: Fixture.minutes(0), lastReceivedAt: Fixture.minutes(0),
        lastEventAt: Fixture.minutes(0), lastEventKind: .fired, notificationCount: 1,
        remindAt: nil)
}

@Test func aRouteForAlertsLikeOneTakesItsChannelAndAlertname() throws {
    var draft = try #require(RoutingDraft(config: config(.editable(version: "7"))))

    let id = draft.add(
        like: occurrence(labels: ["alertname": "DiskFull", "pod": "db-0"]), destination: "b")

    let route = try #require(draft[id])
    #expect(draft.items.last?.id == id)
    #expect(route.enabled)
    #expect(route.name == "DiskFull")
    #expect(route.destination == "b")
    #expect(route.instances == ["example"])
    #expect(route.channels == ["databases"])
    let condition = LabelCondition(label: "alertname", operator: .isOneOf, values: ["DiskFull"])
    #expect(route.conditions == [condition])
    #expect(draft.isChanged)
}

@Test func aRouteForAnAlertWithoutAlertnameIsNamedByItsTitle() throws {
    var draft = try #require(RoutingDraft(config: config(.editable(version: "7"))))

    let route = try #require(draft[draft.add(like: occurrence(labels: [:]), destination: "a")])

    #expect(route.name == "Disk almost full")
    #expect(route.conditions.isEmpty)
}

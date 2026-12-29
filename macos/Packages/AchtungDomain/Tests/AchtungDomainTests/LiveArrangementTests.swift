import AchtungDomain
import Foundation
import Testing

/// An occurrence of the alert `key`, at minutes after the fixture's start.
private func occurrence(
    _ id: Int, _ key: String, fired: Double, resolved: Double? = nil,
    lastEvent: Double? = nil, kind: OccurrenceEvent.Kind? = nil
) -> Occurrence {
    let lastEventAt = Fixture.minutes(lastEvent ?? resolved ?? fired)
    return Occurrence(
        id: id, channel: ChannelID(instance: "onprem", slug: "infra"), source: "alertmanager",
        alert: IncomingAlert(
            sourceKey: key, severity: .critical, title: key, summary: nil, labels: [:],
            annotations: [:], startsAt: Fixture.minutes(fired), links: [],
            state: resolved.map { .resolved(endsAt: Fixture.minutes($0)) } ?? .firing),
        firstReceivedAt: Fixture.minutes(fired), lastReceivedAt: lastEventAt,
        lastEventAt: lastEventAt, lastEventKind: kind ?? (resolved == nil ? .fired : .resolved),
        notificationCount: 1)
}

/// Live with a user who looks, reads and holds cards, at any minute.
private struct Live {
    var feed = OccurrenceList()
    var readState = ReadState()
    var looks = LiveLooks()
    var setting = ResolvedInLive.hideAfterGracePeriod
    var hold = LiveHold()

    var alerts: [LiveAlert] { LiveAlert.fold(feed.occurrences, loadedSince: nil) }

    func at(_ minute: Double) -> LiveArrangement {
        LiveArrangement(
            of: alerts, readState: readState, looks: looks, resolvedAlerts: setting, hold: hold,
            at: Fixture.minutes(minute))
    }

    func titles(at minute: Double) -> [String] {
        at(minute).alerts.map(\.latest.alert.title)
    }

    mutating func receive(_ occurrences: Occurrence...) {
        feed.merge(occurrences)
    }

    /// Everything loaded is in front of the user.
    mutating func look(at minute: Double) {
        for occurrence in feed.occurrences {
            looks.look(at: occurrence, now: Fixture.minutes(minute))
        }
    }

    func identity(_ key: String) -> AlertIdentity? {
        alerts.first { $0.latest.alert.title == key }?.id
    }
}

@Test func firingAlertsComeBeforeResolvedOnesEachNewestChangeFirst() {
    var live = Live()
    live.receive(
        occurrence(1, "old firing", fired: 10), occurrence(2, "new firing", fired: 20),
        occurrence(3, "old resolved", fired: 5, resolved: 25),
        occurrence(4, "new resolved", fired: 6, resolved: 30))

    #expect(live.titles(at: 31) == ["new firing", "old firing", "new resolved", "old resolved"])
}

@Test func theNewDividerSplitsTheFiringAlerts() {
    var live = Live()
    live.readState.markSeen(upTo: Fixture.minutes(15))
    live.receive(
        occurrence(1, "earlier", fired: 10), occurrence(2, "new", fired: 20),
        occurrence(3, "resolved", fired: 5, resolved: 30))

    let arrangement = live.at(31)

    #expect(arrangement.new.map(\.latest.id) == [2])
    #expect(arrangement.earlier.map(\.latest.id) == [1])
    #expect(arrangement.resolved.map(\.latest.id) == [3])
}

@Test func anAlertSeenFiringLeavesFifteenMinutesAfterItResolved() {
    var live = Live()
    live.receive(occurrence(1, "disk", fired: 0))
    live.look(at: 1)
    live.receive(occurrence(1, "disk", fired: 0, resolved: 10))

    #expect(live.titles(at: 24.9) == ["disk"])
    #expect(live.at(24.9).nextDeparture == Fixture.minutes(25))
    #expect(live.titles(at: 25).isEmpty)
    #expect(live.at(25).nextDeparture == nil)
    #expect(live.at(25).left == 1)
}

@Test func lookingAtItAgainOnceResolvedDoesNotKeepItLonger() {
    var live = Live()
    live.receive(occurrence(1, "disk", fired: 0))
    live.look(at: 1)
    live.receive(occurrence(1, "disk", fired: 0, resolved: 10))
    live.look(at: 20)

    #expect(live.at(20).nextDeparture == Fixture.minutes(25))
}

@Test func leavingLiveLeavesTheAlertUnread() {
    var live = Live()
    live.receive(occurrence(1, "disk", fired: 0))
    live.look(at: 1)
    live.receive(occurrence(1, "disk", fired: 0, resolved: 10))

    #expect(live.titles(at: 60).isEmpty)
    #expect(!live.readState.isRead(live.feed.occurrences[0]))
}

@Test func anAlertThatFiredAndResolvedUnseenStaysUntilLookedAt() {
    var live = Live()
    live.receive(occurrence(1, "night", fired: 0, resolved: 10))

    #expect(live.titles(at: 600) == ["night"])
    #expect(live.at(600).nextDeparture == nil)

    live.look(at: 600)
    live.look(at: 610)  // The first look counts.

    #expect(live.at(601).nextDeparture == Fixture.minutes(615))
    #expect(live.titles(at: 615).isEmpty)
}

@Test func readingAnAlertWhileItFiresCountsAsSeeingIt() {
    // The app looks at whatever it marks read; the resolve then makes it unread again.
    var live = Live()
    let firing = occurrence(1, "disk", fired: 0)
    live.receive(firing)
    live.readState.markRead(firing)
    live.look(at: 1)
    live.receive(occurrence(1, "disk", fired: 0, resolved: 10))

    #expect(live.titles(at: 24) == ["disk"])
    #expect(live.titles(at: 25).isEmpty)
}

@Test func anOccurrenceThatReopenedAndResolvedUnseenStays() {
    var live = Live()
    live.receive(occurrence(1, "disk", fired: 0, resolved: 10))
    live.look(at: 11)
    // Reopened at 20 and resolved at 30 while nobody looked.
    live.receive(occurrence(1, "disk", fired: 0, resolved: 30))

    #expect(live.titles(at: 300) == ["disk"])
}

@Test func aReminderOnAResolvedAlertBringsItBackUntilLookedAt() {
    var live = Live()
    live.receive(occurrence(1, "disk", fired: 0))
    live.look(at: 1)
    live.receive(occurrence(1, "disk", fired: 0, resolved: 10))
    #expect(live.titles(at: 90).isEmpty)

    live.receive(occurrence(1, "disk", fired: 0, resolved: 10, lastEvent: 100, kind: .reminded))
    #expect(live.titles(at: 300) == ["disk"])

    live.look(at: 300)
    #expect(live.titles(at: 315).isEmpty)
}

@Test func aFlappingAlertStaysUntilLookedAtSinceItLastResolved() {
    var live = Live()
    live.receive(
        occurrence(1, "flaps", fired: 0, resolved: 5), occurrence(2, "flaps", fired: 20))
    live.look(at: 21)
    live.receive(occurrence(2, "flaps", fired: 20, resolved: 25))
    #expect(live.at(26).resolved.map(\.isFlapping) == [false])
    #expect(live.titles(at: 40).isEmpty)

    // The third within a day, seen firing: its count is news once more.
    live.receive(occurrence(3, "flaps", fired: 50))
    live.look(at: 51)
    live.receive(occurrence(3, "flaps", fired: 50, resolved: 55))
    #expect(live.at(56).resolved.map(\.isFlapping) == [true])
    #expect(live.titles(at: 500) == ["flaps"])

    live.look(at: 500)
    #expect(live.at(501).nextDeparture == Fixture.minutes(515))
}

@Test func threeOccurrencesOverMoreThanADayAreNotFlapping() {
    var live = Live()
    live.receive(
        occurrence(1, "weekly", fired: 0, resolved: 5),
        occurrence(2, "weekly", fired: 2000, resolved: 2005),
        occurrence(3, "weekly", fired: 4000, resolved: 4005))

    #expect(live.alerts.map(\.isFlapping) == [false])
}

@Test func anAlertThatLeftComesBackWithItsHistoryWhenItFiresAgain() {
    var live = Live()
    live.receive(occurrence(1, "disk", fired: 0))
    live.look(at: 1)
    live.receive(
        occurrence(1, "disk", fired: 0, resolved: 10), occurrence(9, "other", fired: 40))
    #expect(live.titles(at: 41) == ["other"])

    live.receive(occurrence(2, "disk", fired: 50))

    let arrangement = live.at(51)
    #expect(arrangement.earlier.map(\.latest.id) == [2, 9])
    #expect(arrangement.earlier[0].earlier.map(\.id) == [1])
}

@Test func keepingResolvedAlertsKeepsThemBelowTheFiringOnes() {
    var live = Live()
    live.setting = .keep
    live.receive(occurrence(1, "disk", fired: 0, resolved: 10), occurrence(2, "cpu", fired: 5))
    live.look(at: 11)

    #expect(live.titles(at: 5000) == ["cpu", "disk"])
    #expect(live.at(5000).nextDeparture == nil)
}

@Test func hidingAtOnceStillShowsWhatTheUserHasNotSeen() {
    var live = Live()
    live.setting = .hideAtOnce
    live.receive(occurrence(1, "seen", fired: 0))
    live.look(at: 1)
    live.receive(
        occurrence(1, "seen", fired: 0, resolved: 10),
        occurrence(2, "unseen", fired: 5, resolved: 8))
    #expect(live.titles(at: 10) == ["unseen"])

    // It doesn't vanish as they look at it: it gets the grace period.
    live.look(at: 30)
    #expect(live.titles(at: 44) == ["unseen"])
    #expect(live.titles(at: 45).isEmpty)
}

@Test func withReadAlertsShownNothingLeaves() {
    var live = Live()
    live.readState.setHidesRead(false, in: .allChannels)
    live.receive(occurrence(1, "disk", fired: 0, resolved: 10), occurrence(2, "cpu", fired: 5))
    live.look(at: 11)

    #expect(live.titles(at: 5000) == ["cpu", "disk"])
}

@Test(arguments: [\LiveHold.expanded, \LiveHold.selected, \LiveHold.pointed])
func aCardTheUserIsOnStaysInPlaceAndLeavesAfterwards(
    _ held: WritableKeyPath<LiveHold, AlertIdentity?> & Sendable
) {
    var live = Live()
    live.receive(
        occurrence(1, "low", fired: 0), occurrence(2, "held", fired: 1),
        occurrence(3, "top", fired: 2))
    live.look(at: 3)
    live.hold[keyPath: held] = live.identity("held")
    live.hold.notePlaces(in: live.alerts)

    live.receive(occurrence(2, "held", fired: 1, resolved: 10))
    live.hold.notePlaces(in: live.alerts)

    #expect(live.titles(at: 11) == ["top", "held", "low"])
    #expect(live.titles(at: 60) == ["top", "held", "low"])

    live.hold = LiveHold()
    #expect(live.titles(at: 11) == ["top", "low", "held"])
    #expect(live.titles(at: 60) == ["top", "low"])
}

@Test func nothingLeavesUnderThePointerWhileItIsOverAResolvedCard() {
    var live = Live()
    live.receive(occurrence(1, "first", fired: 0), occurrence(2, "second", fired: 1))
    live.look(at: 2)
    live.receive(
        occurrence(1, "first", fired: 0, resolved: 10),
        occurrence(2, "second", fired: 1, resolved: 20))
    live.hold.pointed = live.identity("first")

    #expect(live.titles(at: 60) == ["second", "first"])
    live.hold.pointed = nil
    #expect(live.titles(at: 60).isEmpty)
}

@Test func looksAtOccurrencesNoLongerLoadedAreForgottenAndTheRestSurviveSaving() throws {
    var looks = LiveLooks()
    let kept = occurrence(1, "kept", fired: 0)
    let gone = occurrence(2, "gone", fired: 0)
    looks.look(at: kept, now: Fixture.minutes(1))
    looks.look(at: gone, now: Fixture.minutes(1))

    looks.forget(allBut: [1])
    let restored = try JSONDecoder().decode(LiveLooks.self, from: JSONEncoder().encode(looks))

    #expect(restored == looks)
    let alerts = LiveAlert.fold([kept, gone], loadedSince: nil)
    #expect(alerts.filter(restored.misses).map(\.latest.id) == [2])
}

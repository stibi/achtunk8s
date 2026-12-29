import Foundation

/// Which occurrences the user has had in front of them, for when a resolved alert may leave
/// Live (`LiveArrangement`). Not read state: looking at a card reads nothing, and an alert
/// that left Live is as unread in its channel as before. Like read state it lives only on
/// this Mac, keyed on the server's `lastEventAt`; when the look happened is the Mac's time,
/// as the grace period runs on the Mac's clock.
public struct LiveLooks: Sendable, Codable, Equatable {
    private enum Saw: String, Codable {
        case firing
        /// Resolved, having seen it fire before.
        case resolvedAfterFiring
        /// Resolved, or a reminder on it: news to the user at that moment.
        case news
    }

    private struct Look: Codable, Equatable {
        /// The occurrence's `lastEventAt` as looked at.
        let event: Date
        let saw: Saw
        /// When, by the Mac's clock.
        let time: Date
    }

    /// What the user knows of an occurrence.
    enum Knowledge: Equatable {
        case unseen
        /// Known before its last change, or read: nothing they still have to be shown.
        case known
        case learned(Date)
    }

    private var looks: [Int: Look] = [:]

    public init() {}

    /// The user has `occurrence` in front of them. The first look at each change counts.
    public mutating func look(at occurrence: Occurrence, now: Date) {
        guard misses(occurrence) else { return }
        let saw: Saw =
            if occurrence.alert.isFiring {
                .firing
            } else if occurrence.lastEventKind == .resolved, looks[occurrence.id]?.saw == .firing {
                .resolvedAfterFiring
            } else {
                .news
            }
        looks[occurrence.id] = Look(event: occurrence.lastEventAt, saw: saw, time: now)
    }

    /// Whether the user has yet to look at something in `alert` as it is now.
    public func misses(_ alert: LiveAlert) -> Bool {
        alert.occurrences.contains(where: misses)
    }

    private func misses(_ occurrence: Occurrence) -> Bool {
        (looks[occurrence.id]?.event ?? .distantPast) < occurrence.lastEventAt
    }

    /// Lets go of the looks at occurrences other than these, the ones still loaded.
    public mutating func forget(allBut ids: Set<Int>) {
        looks = looks.filter { ids.contains($0.key) }
    }

    /// `asResolved` asks for a look at it since it resolved; otherwise having seen it fire
    /// is enough.
    func knowledge(of occurrence: Occurrence, asResolved: Bool, readState: ReadState) -> Knowledge {
        if readState.isRead(occurrence) { return .known }
        guard let look = looks[occurrence.id] else { return .unseen }
        if misses(occurrence) {
            // It resolved since they saw it fire. Anything else is news: a reminder that came
            // due, or a resolve after one already seen, so it fired again in between.
            let sawItFire = look.saw == .firing && occurrence.lastEventKind == .resolved
            return sawItFire && !asResolved ? .known : .unseen
        }
        return look.saw == .resolvedAfterFiring && !asResolved ? .known : .learned(look.time)
    }
}

import Foundation

/// What Live does with alerts that resolved: the user's setting.
public enum ResolvedInLive: String, Sendable, CaseIterable {
    case keep
    case hideAfterGracePeriod
    /// Only what they saw fire: what's news to them still gets the grace period.
    case hideAtOnce

    /// How long a resolved alert stays in Live, from when it resolved or, when that was news
    /// to the user, from when they first looked at it.
    public static let gracePeriod: TimeInterval = 15 * 60
}

/// The cards that stay where they are, whatever happens to their alerts, because the user
/// is on them: they neither leave Live nor move down when their alert resolves.
public struct LiveHold: Sendable, Equatable {
    /// The expanded card, listed even once read (`LiveAlert.shown`).
    public var expanded: AlertIdentity?
    /// The one ↑ and ↓ moved to.
    public var selected: AlertIdentity?
    /// The one under the pointer. Over a resolved card, no other leaves either: the ones
    /// below would move up under it.
    public var pointed: AlertIdentity?
    /// Where a held card was among the firing ones: its alert's `lastEventAt` then.
    private var places: [AlertIdentity: Date] = [:]

    public init(
        expanded: AlertIdentity? = nil, selected: AlertIdentity? = nil,
        pointed: AlertIdentity? = nil
    ) {
        self.expanded = expanded
        self.selected = selected
        self.pointed = pointed
    }

    /// Notes where the held cards are among the firing ones, for when they resolve.
    public mutating func notePlaces(in alerts: [LiveAlert]) {
        var noted: [AlertIdentity: Date] = [:]
        for alert in alerts where holds(alert.id) {
            noted[alert.id] = alert.latest.alert.isFiring ? alert.lastEventAt : places[alert.id]
        }
        places = noted
    }

    func holds(_ id: AlertIdentity) -> Bool {
        [expanded, selected, pointed].contains(id)
    }

    /// Where `alert` stands among the firing ones; nil when it's resolved and wasn't held
    /// there.
    func placeAmongFiring(_ alert: LiveAlert) -> Date? {
        if alert.latest.alert.isFiring { return alert.lastEventAt }
        return holds(alert.id) ? places[alert.id] : nil
    }
}

/// Live's cards in order at a moment: the alerts firing now, then the resolved ones, each
/// most recently changed first, without the resolved ones that have left.
///
/// A resolved alert leaves a grace period after it resolved (`ResolvedInLive`), without
/// becoming read. One the user doesn't know about stays until they have looked at it
/// (`LiveLooks`), and then for the grace period: one that fired and resolved unseen, and one
/// that is flapping (`LiveAlert.isFlapping`), whose count they must have seen since it last
/// resolved. With read alerts shown too, Live shows everything, and nothing leaves.
public struct LiveArrangement: Sendable, Equatable {
    /// Firing, changed since the user last left the app: above the "new" divider.
    public let new: [LiveAlert]
    /// The rest of the firing ones.
    public let earlier: [LiveAlert]
    public let resolved: [LiveAlert]
    /// How many alerts left Live unread.
    public let left: Int
    /// When the next card leaves if nothing else happens; nil when none will.
    public let nextDeparture: Date?

    public var alerts: [LiveAlert] { new + earlier + resolved }

    public init(
        of alerts: [LiveAlert], readState: ReadState, looks: LiveLooks,
        resolvedAlerts setting: ResolvedInLive,
        gracePeriod: TimeInterval = ResolvedInLive.gracePeriod, hold: LiveHold, at now: Date
    ) {
        var firing: [(alert: LiveAlert, place: Date)] = []
        var resolved: [LiveAlert] = []
        for alert in LiveAlert.shown(alerts, readState: readState, keeping: hold.expanded) {
            if let place = hold.placeAmongFiring(alert) {
                firing.append((alert, place))
            } else {
                resolved.append(alert)
            }
        }
        firing.sort { ($0.place, $0.alert.latest.id) > ($1.place, $1.alert.latest.id) }
        let seenUntil = readState.seenUntil ?? .distantFuture
        new = firing.filter { $0.place > seenUntil }.map(\.alert)
        earlier = firing.filter { $0.place <= seenUntil }.map(\.alert)

        // Showing everything, or with the pointer over the resolved ones, none leaves.
        let staysPut =
            !readState.hidesRead(in: .allChannels)
            || resolved.contains { $0.id == hold.pointed }
        var staying: [LiveAlert] = []
        var departures: [Date] = []
        for alert in resolved {
            guard !staysPut, !hold.holds(alert.id),
                let departure = alert.departure(
                    readState: readState, looks: looks, setting: setting, gracePeriod: gracePeriod)
            else {
                staying.append(alert)
                continue
            }
            if departure > now {
                staying.append(alert)
                departures.append(departure)
            }
        }
        self.resolved = staying
        left = resolved.count - staying.count
        nextDeparture = departures.min()
    }
}

extension LiveAlert {
    /// It keeps coming back: it fired at least three times in the 24 hours up to its latest
    /// start, as far as loaded.
    public var isFlapping: Bool {
        let dayBefore = latest.alert.startsAt.addingTimeInterval(-24 * 3600)
        return occurrences.count { $0.alert.startsAt >= dayBefore } >= 3
    }

    /// When the resolved alert leaves Live; nil while it stays.
    fileprivate func departure(
        readState: ReadState, looks: LiveLooks, setting: ResolvedInLive, gracePeriod: TimeInterval
    ) -> Date? {
        guard setting != .keep, !occurrences.contains(where: \.alert.isFiring) else { return nil }
        var learned = Date.distantPast
        for occurrence in occurrences {
            let knowledge = looks.knowledge(
                of: occurrence, asResolved: isFlapping && occurrence.id == latest.id,
                readState: readState)
            switch knowledge {
            case .unseen: return nil
            case .known: continue
            case .learned(let time): learned = max(learned, time)
            }
        }
        // From when it resolved, or from when the user learned of it if that was later.
        if learned > lastEventAt { return learned.addingTimeInterval(gracePeriod) }
        return lastEventAt.addingTimeInterval(setting == .hideAtOnce ? 0 : gracePeriod)
    }
}

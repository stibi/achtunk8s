import Foundation

// How chat notifications are going (ADR 0031): each destination's health, and what the
// routes would have posted lately.

/// How a destination is doing: its latest card and the last 24 hours.
public struct DestinationHealth: Sendable, Hashable, Identifiable {
    /// At a glance, the worst first.
    public enum State: Sendable, Hashable {
        /// A card failed for good in the last 24 hours.
        case failing
        /// An attempt failed just now; the card waits to be tried again.
        case retrying
        /// Teams asked to wait, or it had its 20 cards per 5 minutes.
        case held
        /// A card went out in the last 24 hours, and none failed.
        case healthy
        /// No card went out in the last 24 hours.
        case quiet
    }

    public let destination: NotificationDestination
    public let last: NotificationCard?
    public let sent: Int
    public let failed: Int
    public let skipped: Int
    /// Queued: due, waiting out a backoff, or being posted.
    public let pending: Int
    /// Of those, the ones whose last attempt failed, and the newest such outcome.
    public let retrying: Int
    public let retryOutcome: String?
    public let heldUntil: Date?

    public var id: String { destination.id }

    public init(
        destination: NotificationDestination, last: NotificationCard?, sent: Int, failed: Int,
        skipped: Int, pending: Int, retrying: Int, retryOutcome: String?, heldUntil: Date?
    ) {
        self.destination = destination
        self.last = last
        self.sent = sent
        self.failed = failed
        self.skipped = skipped
        self.pending = pending
        self.retrying = retrying
        self.retryOutcome = retryOutcome
        self.heldUntil = heldUntil
    }

    public var state: State {
        if failed > 0 { return .failing }
        if retrying > 0 { return .retrying }
        if heldUntil != nil { return .held }
        if sent > 0 { return .healthy }
        return .quiet
    }
}

/// What the routing would have posted for the alerts that fired lately.
public struct RoutingCheck: Sendable, Hashable {
    /// The alerts that fired or reopened in the window, as many as were looked at.
    public let firings: Int
    /// True when there were more than were looked at; the newest were.
    public let truncated: Bool
    /// One per route, in the config's order.
    public let routes: [RouteActivity]
    /// Firings each destination would have got, by its id.
    public let destinations: [String: Int]
    /// For a draft: the file a save would write. Nil for the routing in use.
    public let yaml: String?

    public init(
        firings: Int, truncated: Bool, routes: [RouteActivity],
        destinations: [String: Int], yaml: String? = nil
    ) {
        self.yaml = yaml
        self.firings = firings
        self.truncated = truncated
        self.routes = routes
        self.destinations = destinations
    }
}

/// What one route would have posted.
public struct RouteActivity: Sendable, Hashable {
    /// Firings it would have posted: it was its destination's first match.
    public let sends: Int
    /// Firings it matched that an earlier route for its destination took.
    public let shadowed: Int
    /// The latest it would have posted, newest first.
    public let latest: [PastFiring]

    public init(sends: Int, shadowed: Int, latest: [PastFiring]) {
        self.sends = sends
        self.shadowed = shadowed
        self.latest = latest
    }

    /// What to say about it in a list, e.g. "12 in 7 days", "never matched",
    /// "matched 3, all taken by an earlier route".
    public var verdict: String {
        switch (sends, shadowed) {
        case (0, 0): "never matched"
        case (0, let shadowed): "matched \(shadowed), all taken by an earlier route"
        default: "\(sends) in 7 days"
        }
    }
}

/// An alert that fired or reopened.
public struct PastFiring: Sendable, Hashable, Identifiable {
    public let occurrenceID: Int
    public let title: String
    public let severity: Severity
    public let instance: String
    public let channel: String
    public let firedAt: Date

    public var id: String { "\(occurrenceID)@\(firedAt.timeIntervalSince1970)" }

    public init(
        occurrenceID: Int, title: String, severity: Severity, instance: String, channel: String,
        firedAt: Date
    ) {
        self.occurrenceID = occurrenceID
        self.title = title
        self.severity = severity
        self.instance = instance
        self.channel = channel
        self.firedAt = firedAt
    }
}

/// The latest card a destination was finished with.
public struct NotificationCard: Sendable, Hashable {
    public enum Status: Sendable, Hashable {
        case sent
        case failed
        case skipped
    }

    public let sentAt: Date
    public let status: Status
    /// An HTTP status or a reason, e.g. "HTTP 202" or "gave up after 30 minutes".
    public let outcome: String?

    public init(sentAt: Date, status: Status, outcome: String?) {
        self.sentAt = sentAt
        self.status = status
        self.outcome = outcome
    }
}

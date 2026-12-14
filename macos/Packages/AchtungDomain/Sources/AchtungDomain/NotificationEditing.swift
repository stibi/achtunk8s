import Foundation

// Editing the notification routing in the app (ADR 0031): the routes being changed, what a
// save says, the history, and the card a format makes. The server checks and writes; the
// app only edits a copy and sends it.

/// Whether the app may save the routing now.
public enum NotificationEditability: Sendable, Hashable {
    /// A save names `version` as its base: someone else's save in between is a conflict.
    case editable(version: String)
    /// Why not, in words for the person: no ConfigMap, a change not read yet, …
    case readOnly(reason: String)

    public var version: String? {
        if case .editable(let version) = self { version } else { nil }
    }
}

/// The routes while someone edits them, each with an id that survives a move. Formats
/// aren't edited here: they travel with the routes as they were (the YAML tab edits them).
public struct RoutingDraft: Sendable, Hashable {
    public struct Item: Sendable, Hashable, Identifiable {
        public let id: UUID
        public var route: NotificationRoute

        public init(id: UUID = UUID(), route: NotificationRoute) {
            self.id = id
            self.route = route
        }
    }

    public var items: [Item]
    public let formats: [NotificationFormat]
    /// The config's version when editing began.
    public let baseVersion: String
    private let original: [NotificationRoute]

    /// A draft of `config`; nil when it can't be saved.
    public init?(config: NotificationConfig) {
        guard let version = config.editing.version else { return nil }
        items = config.routes.map { Item(route: $0) }
        formats = config.formats
        baseVersion = version
        original = config.routes
    }

    public var routes: [NotificationRoute] { items.map(\.route) }

    /// False while it is what the server had when editing began.
    public var isChanged: Bool { routes != original }

    public func index(of id: UUID) -> Int? { items.firstIndex { $0.id == id } }

    public subscript(id: UUID) -> NotificationRoute? {
        get { index(of: id).map { items[$0].route } }
        set {
            guard let newValue, let index = index(of: id) else { return }
            items[index].route = newValue
        }
    }

    /// Appends a route that takes every alert, off until it is set up; returns its id.
    @discardableResult
    public mutating func add(destination: String) -> UUID {
        let item = Item(
            route: NotificationRoute(
                name: nil, enabled: false, destination: destination, format: "default",
                severities: nil, instances: nil, channels: nil, conditions: [],
                postsResolves: true, postsResends: false))
        items.append(item)
        return item.id
    }

    /// Appends a route for alerts like `occurrence`, on: from its instance and channel, and
    /// with its alertname when it has one; returns its id. Nothing is saved until a review.
    @discardableResult
    public mutating func add(like occurrence: Occurrence, destination: String) -> UUID {
        let alertname = occurrence.alert.labels["alertname"]
        let item = Item(
            route: NotificationRoute(
                name: alertname ?? occurrence.alert.title, enabled: true,
                destination: destination, format: "default", severities: nil,
                instances: [occurrence.channel.instance], channels: [occurrence.channel.slug],
                conditions: alertname.map {
                    [LabelCondition(label: "alertname", operator: .isOneOf, values: [$0])]
                } ?? [],
                postsResolves: true, postsResends: false))
        items.append(item)
        return item.id
    }

    /// A copy right below it, off; returns its id.
    @discardableResult
    public mutating func duplicate(_ id: UUID) -> UUID? {
        guard let index = index(of: id) else { return nil }
        var route = items[index].route
        route.enabled = false
        route.name = route.name.map { "\($0) (copy)" }
        let item = Item(route: route)
        items.insert(item, at: index + 1)
        return item.id
    }

    public mutating func remove(_ id: UUID) {
        items.removeAll { $0.id == id }
    }

    public mutating func move(fromOffsets source: IndexSet, toOffset destination: Int) {
        let moving = source.sorted().map { items[$0] }
        var rest = items.enumerated().filter { !source.contains($0.offset) }.map(\.element)
        let before = source.filter { $0 < destination }.count
        rest.insert(contentsOf: moving, at: destination - before)
        items = rest
    }
}

/// What the app sends to check or save: the routes and formats, or the file's text.
public enum RoutingChange: Sendable, Hashable {
    case routing(routes: [NotificationRoute], formats: [NotificationFormat])
    case yaml(String)
}

/// How a save went, when the server answered.
public enum SaveOutcome: Sendable, Hashable {
    /// The new version, for the next save.
    case saved(version: String)
    /// Someone saved since editing began: reload and redo.
    case conflict(String)
    /// It wouldn't load: the field and why.
    case invalid(String)
    /// It can't be saved from the app, and why.
    case readOnly(String)
    /// Kubernetes refused it or couldn't be reached.
    case failed(String)
}

/// How a test card went.
public enum TestCardOutcome: Sendable, Hashable {
    /// Teams took it, e.g. "HTTP 202".
    case sent(String)
    /// The destination waits: Teams' Retry-After or its pacing.
    case held(String)
    case failed(String)
}

/// A version of the routing in the history: each save from the app, and each change the
/// server found in its file.
public struct ConfigVersion: Sendable, Hashable, Identifiable {
    public enum Origin: Sendable, Hashable {
        case app
        case outside
    }

    public let id: Int
    public let savedAt: Date
    public let origin: Origin
    /// Who saved it; nil outside the app or without sign-in.
    public let savedBy: String?

    public init(id: Int, savedAt: Date, origin: Origin, savedBy: String?) {
        self.id = id
        self.savedAt = savedAt
        self.origin = origin
        self.savedBy = savedBy
    }

    /// "Saved by Ada Example", "Changed outside the app".
    public var author: String {
        switch (origin, savedBy) {
        case (.app, let name?): "Saved by \(name)"
        case (.app, nil): "Saved in the app"
        case (.outside, _): "Changed outside the app"
        }
    }
}

/// A label of recent alerts and its most frequent values, for writing a condition.
public struct LabelSuggestion: Sendable, Hashable, Identifiable {
    public let name: String
    /// The most frequent first.
    public let values: [String]

    public var id: String { name }

    public init(name: String, values: [String]) {
        self.name = name
        self.values = values
    }
}

/// The card a format makes of an alert, as plain text, before Teams draws it.
public struct NotificationPreview: Sendable, Hashable {
    public struct Pair: Sendable, Hashable {
        public let name: String
        public let value: String

        public init(name: String, value: String) {
            self.name = name
            self.value = value
        }
    }

    public enum State: Sendable, Hashable {
        case firing
        case firingAgain
        case stillFiring
        case resolved
    }

    public let state: State
    public let severity: Severity
    public let title: String
    public let subject: String
    public let summary: String?
    public let text: String?
    public let firedInDay: Int
    /// Where it arrived, e.g. "prod / payments".
    public let place: String
    public let facts: [Pair]
    /// Button titles; their URLs stay out of the preview.
    public let links: [String]
    public let labels: [Pair]

    public init(
        state: State, severity: Severity, title: String, subject: String, summary: String?,
        text: String?, firedInDay: Int, place: String, facts: [Pair], links: [String],
        labels: [Pair]
    ) {
        self.state = state
        self.severity = severity
        self.title = title
        self.subject = subject
        self.summary = summary
        self.text = text
        self.firedInDay = firedInDay
        self.place = place
        self.facts = facts
        self.links = links
        self.labels = labels
    }
}

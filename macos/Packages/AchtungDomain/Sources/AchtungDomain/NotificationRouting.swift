import Foundation

// Chat notification routing as the server uses it (ADR 0030, 0031): which alerts are posted
// to which Teams destination, how each destination is doing, and what the routes would have
// posted lately, and whether the app may save it. A destination's URL never reaches the app.

/// The routing the server uses now, and where it comes from.
public struct NotificationConfig: Sendable, Hashable {
    public enum Source: Sendable, Hashable {
        /// NOTIFICATIONS_FILE, e.g. a ConfigMap, reread while the server runs.
        case file
        /// NOTIFICATIONS, fixed until the server restarts.
        case environment
        /// Neither is set: nothing is posted.
        case unconfigured
    }

    public let source: Source
    /// The file the routing in use came from; nil with NOTIFICATIONS or none.
    public let yaml: String?
    /// Whether the app may save now, and the version a save names.
    public let editing: NotificationEditability
    /// Why the file isn't used now: the server keeps its last good routing. Nil when it loaded.
    public let error: String?
    /// In order: for each destination, the first route that matches decides.
    public let routes: [NotificationRoute]
    public let formats: [NotificationFormat]
    public let destinations: [NotificationDestination]

    public init(
        source: Source, error: String?, routes: [NotificationRoute],
        formats: [NotificationFormat], destinations: [NotificationDestination],
        yaml: String? = nil, editing: NotificationEditability = .readOnly(reason: "")
    ) {
        self.source = source
        self.yaml = yaml
        self.editing = editing
        self.error = error
        self.routes = routes
        self.formats = formats
        self.destinations = destinations
    }
}

/// Which alerts go to a destination, in which format, and which of their events.
public struct NotificationRoute: Sendable, Hashable {
    public var name: String?
    /// False: kept in the config, but it never matches.
    public var enabled: Bool
    public var destination: String
    public var format: String
    /// Nil: any.
    public var severities: [Severity]?
    public var instances: [String]?
    public var channels: [String]?
    /// Every one must hold.
    public var conditions: [LabelCondition]
    /// Also posts the resolve, where the firing was posted.
    public var postsResolves: Bool
    /// Also posts Alertmanager's resend of an alert still firing after an hour.
    public var postsResends: Bool

    public init(
        name: String?, enabled: Bool, destination: String, format: String,
        severities: [Severity]?, instances: [String]?, channels: [String]?,
        conditions: [LabelCondition], postsResolves: Bool, postsResends: Bool
    ) {
        self.name = name
        self.enabled = enabled
        self.destination = destination
        self.format = format
        self.severities = severities
        self.instances = instances
        self.channels = channels
        self.conditions = conditions
        self.postsResolves = postsResolves
        self.postsResends = postsResends
    }

    /// What it takes, in words, each part a phrase: "arrived at onprem / devops",
    /// "severity is critical", "namespace is payments or checkout". Empty: every alert.
    public var filters: [String] {
        var parts: [String] = []
        switch (instances, channels) {
        case (let instances?, let channels?):
            parts.append("arrived at \(Self.either(instances)) / \(Self.either(channels))")
        case (let instances?, nil):
            parts.append("arrived at \(Self.either(instances))")
        case (nil, let channels?):
            parts.append("arrived at channel \(Self.either(channels))")
        case (nil, nil):
            break
        }
        if let severities {
            parts.append("severity is \(Self.either(severities.map(\.rawValue)))")
        }
        // A condition still being written, without a label, says nothing yet.
        return parts + conditions.filter { !$0.label.isEmpty }.map(\.phrase)
    }

    /// The route in one line, e.g. "Arrived at onprem / devops → teams-test", for a route
    /// without a name.
    public var summary: String {
        let what = filters.isEmpty ? "Every alert" : filters.joined(separator: ", ")
        return "\(what.prefix(1).uppercased())\(what.dropFirst()) → \(destination)"
    }

    /// The name, or the summary when it has none.
    public var title: String { name ?? summary }

    /// "a", "a or b", "a, b or c".
    static func either(_ values: [String]) -> String {
        guard let last = values.last else { return "" }
        let rest = values.dropLast()
        return rest.isEmpty ? last : "\(rest.joined(separator: ", ")) or \(last)"
    }
}

/// What one label must be for a route to apply.
public struct LabelCondition: Sendable, Hashable {
    public enum Operator: Sendable, Hashable, CaseIterable {
        /// It has one of the values.
        case isOneOf
        /// It is absent or has none of them.
        case isNoneOf
        /// It is present and its whole value matches the pattern.
        case matches
        case isPresent
        case isAbsent
    }

    public var label: String
    public var `operator`: Operator
    public var values: [String]

    public init(label: String, operator: Operator, values: [String]) {
        self.label = label
        self.operator = `operator`
        self.values = values
    }

    /// E.g. "namespace is payments or checkout", "pod matches api-.*".
    public var phrase: String {
        switch `operator` {
        case .isOneOf: "\(label) is \(NotificationRoute.either(values))"
        case .isNoneOf: "\(label) isn't \(NotificationRoute.either(values))"
        case .matches: "\(label) matches \(values.first ?? "")"
        case .isPresent: "\(label) is set"
        case .isAbsent: "\(label) isn't set"
        }
    }
}

/// How a card reads; nil fields come from the built-in default.
public struct NotificationFormat: Sendable, Hashable, Identifiable {
    public struct Fact: Sendable, Hashable {
        public let name: String
        public let value: String

        public init(name: String, value: String) {
            self.name = name
            self.value = value
        }
    }

    public let id: String
    public let title: String?
    public let subject: [String]?
    public let summary: String?
    public let text: String?
    public let facts: [Fact]?
    /// Which of the alert's links become buttons: runbook, dashboard, source.
    public let links: [String]?
    /// Whether the card has the button that unfolds every label.
    public let labels: Bool?

    public init(
        id: String, title: String?, subject: [String]?, summary: String?, text: String?,
        facts: [Fact]?, links: [String]?, labels: Bool?
    ) {
        self.id = id
        self.title = title
        self.subject = subject
        self.summary = summary
        self.text = text
        self.facts = facts
        self.links = links
        self.labels = labels
    }
}

/// Where cards go. Its URL is a credential and stays on the server.
public struct NotificationDestination: Sendable, Hashable, Identifiable {
    public let id: String
    /// E.g. teams-webhook.
    public let kind: String

    public init(id: String, kind: String) {
        self.id = id
        self.kind = kind
    }
}

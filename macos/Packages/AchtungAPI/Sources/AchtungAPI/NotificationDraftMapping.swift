import AchtungDomain
import Foundation

// The routing the app sends to check or save (ADR 0031), as the spec's request types, and
// what the server answers about it: the history, label suggestions, a card's preview.

extension RoutingChange {
    /// The body's two fields: routes and formats, or the file's text.
    var fields: (routing: Components.Schemas.NotificationRoutingDraftInput?, yaml: String?) {
        switch self {
        case .routing(let routes, let formats):
            (.init(routes: routes.map(\.input), formats: formats.map(\.input)), nil)
        case .yaml(let text):
            (nil, text)
        }
    }
}

extension NotificationRoute {
    var input: Components.Schemas.NotificationRouteInput {
        .init(
            name: name, enabled: enabled, destination: destination, format: format,
            severity: severities?.compactMap { .init(rawValue: $0.rawValue) },
            instance: instances, channel: channels, match: conditions.map(\.input),
            resolved: postsResolves, resent: postsResends)
    }
}

extension LabelCondition {
    var input: Components.Schemas.NotificationLabelConditionInput {
        let kind: Components.Schemas.NotificationLabelConditionInput.OperatorPayload =
            switch `operator` {
            case .isOneOf: ._in
            case .isNoneOf: .notIn
            case .matches: .regex
            case .isPresent: .present
            case .isAbsent: .absent
            }
        return .init(label: label, _operator: kind, values: values)
    }
}

extension NotificationFormat {
    var input: Components.Schemas.NotificationFormatInput {
        .init(
            id: id, title: title, subject: subject, summary: summary, text: text,
            facts: facts?.map { .init(name: $0.name, value: $0.value) },
            links: links?.compactMap { .init(rawValue: $0) }, labels: labels)
    }
}

extension Components.Schemas.NotificationConfigVersionSummary {
    var domain: ConfigVersion {
        ConfigVersion(
            id: id, savedAt: savedAt, origin: origin == .app ? .app : .outside,
            savedBy: savedBy)
    }
}

extension Components.Schemas.NotificationMessage {
    var domain: NotificationPreview {
        let state: NotificationPreview.State =
            switch self.state {
            case .firing: .firing
            case .firingAgain: .firingAgain
            case .stillFiring: .stillFiring
            case .resolved: .resolved
            }
        return NotificationPreview(
            state: state, severity: Severity(rawValue: severity.rawValue) ?? .unknown,
            title: title, subject: subject, summary: summary, text: text,
            firedInDay: firedInDay, place: _where,
            facts: facts.map { .init(name: $0.name, value: $0.value) },
            links: links.map(\.title),
            labels: labels.map { .init(name: $0.name, value: $0.value) })
    }
}

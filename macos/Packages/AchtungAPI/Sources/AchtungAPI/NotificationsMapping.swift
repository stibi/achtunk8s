import AchtungDomain
import Foundation

// Converts the notification routes' generated types (ADR 0031) to AchtungDomain's, like
// Mapping.swift does for occurrences. Enums are read by their raw value: each use of the
// spec's severity is its own generated type.

extension Components.Schemas.NotificationConfig {
    func domain() throws -> NotificationConfig {
        let source: NotificationConfig.Source =
            switch self.source.rawValue {
            case "file": .file
            case "env": .environment
            default: .unconfigured
            }
        return NotificationConfig(
            source: source, error: error, routes: try routes.map { try $0.domain() },
            formats: formats.map(\.domain),
            destinations: destinations.map {
                NotificationDestination(id: $0.id, kind: $0.kind.rawValue)
            },
            yaml: yaml,
            editing: editing.editable
                ? .editable(version: editing.version ?? "")
                : .readOnly(reason: editing.reason ?? "The routing can't be saved now."))
    }
}

extension Components.Schemas.NotificationRoute {
    func domain() throws -> NotificationRoute {
        NotificationRoute(
            name: name, enabled: enabled, destination: destination, format: format,
            severities: severity?.map { Severity(rawValue: $0.rawValue) ?? .unknown },
            instances: instance, channels: channel,
            conditions: try match.map { try $0.domain() }, postsResolves: resolved,
            postsResends: resent)
    }
}

extension Components.Schemas.NotificationLabelCondition {
    func domain() throws -> LabelCondition {
        let kind: LabelCondition.Operator =
            switch _operator.rawValue {
            case "in": .isOneOf
            case "notIn": .isNoneOf
            case "regex": .matches
            case "present": .isPresent
            case "absent": .isAbsent
            default: throw ServerError.invalidResponse("Unknown label condition \(_operator)")
            }
        return LabelCondition(label: label, operator: kind, values: values)
    }
}

extension Components.Schemas.NotificationFormat {
    var domain: NotificationFormat {
        NotificationFormat(
            id: id, title: title, subject: subject, summary: summary, text: text,
            facts: facts?.map { NotificationFormat.Fact(name: $0.name, value: $0.value) },
            links: links?.map(\.rawValue), labels: labels)
    }
}

extension Components.Schemas.NotificationDestinationHealth {
    func domain() throws -> DestinationHealth {
        DestinationHealth(
            destination: NotificationDestination(id: id, kind: kind.rawValue),
            last: try last.map { try $0.value1.domain() }, sent: sent, failed: failed,
            skipped: skipped, pending: pending, retrying: retrying,
            retryOutcome: retryOutcome, heldUntil: heldUntil)
    }
}

extension Components.Schemas.NotificationLastCard {
    func domain() throws -> NotificationCard {
        let state: NotificationCard.Status =
            switch status.rawValue {
            case "sent": .sent
            case "failed": .failed
            case "skipped": .skipped
            default: throw ServerError.invalidResponse("Unknown card status \(status)")
            }
        return NotificationCard(sentAt: at, status: state, outcome: outcome)
    }
}

extension Components.Schemas.NotificationCheck {
    func domain() -> RoutingCheck {
        RoutingCheck(
            firings: firings, truncated: truncated,
            routes: routes.map { activity in
                RouteActivity(
                    sends: activity.sends, shadowed: activity.shadowed,
                    latest: activity.latest.map {
                        PastFiring(
                            occurrenceID: $0.occurrenceId, title: $0.title,
                            severity: Severity(rawValue: $0.severity.rawValue) ?? .unknown,
                            instance: $0.instance,
                            channel: $0.channel, firedAt: $0.at)
                    })
            },
            destinations: Dictionary(
                destinations.map { ($0.id, $0.sends) }, uniquingKeysWith: { first, _ in first }),
            yaml: yaml)
    }
}

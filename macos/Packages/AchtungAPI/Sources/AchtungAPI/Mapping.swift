import AchtungDomain
import Foundation

// Maps the generated OpenAPI types to AchtungDomain. This is the boundary: anything the
// domain can't represent is an invalid response, not something to patch over later.

extension Components.Schemas.Channel {
    var domain: Channel {
        Channel(
            id: ChannelID(instance: instance, slug: slug), firing: firing,
            lastEventAt: lastEventAt)
    }
}

extension Components.Schemas.Occurrence {
    func domain() throws -> Occurrence {
        Occurrence(
            id: id,
            channel: ChannelID(instance: instance, slug: channel),
            source: source,
            alert: IncomingAlert(
                sourceKey: sourceKey,
                severity: severity.domain,
                title: title,
                summary: summary,
                labels: labels.additionalProperties,
                annotations: annotations.additionalProperties,
                startsAt: startsAt,
                links: try links.map { try $0.domain() },
                state: try state()),
            firstReceivedAt: firstReceivedAt,
            lastReceivedAt: lastReceivedAt,
            lastEventAt: lastEventAt,
            lastEventKind: lastEventKind.domain,
            notificationCount: notificationCount,
            silencedUntil: silencedUntil,
            remindAt: remindAt)
    }

    /// The spec promises `endsAt` is set exactly when the status is resolved.
    private func state() throws -> AlertState {
        switch (status, endsAt) {
        case (.firing, nil):
            return .firing
        case (.resolved, .some(let endsAt)):
            return .resolved(endsAt: endsAt)
        case (.firing, .some), (.resolved, nil):
            throw ServerError.invalidResponse(
                "Occurrence \(id) is \(status.rawValue) with endsAt \(String(describing: endsAt))")
        }
    }
}

extension Components.Schemas.Occurrence.SeverityPayload {
    var domain: Severity {
        switch self {
        case .critical: .critical
        case .warning: .warning
        case .info: .info
        case .unknown: .unknown
        }
    }
}

extension Components.Schemas.Occurrence.LinksPayloadPayload {
    func domain() throws -> AlertLink {
        guard let url = URL(string: url) else {
            throw ServerError.invalidResponse("Link is not a URL: \(url)")
        }
        return AlertLink(kind: kind.domain, url: url)
    }
}

extension Components.Schemas.Occurrence.LinksPayloadPayload.KindPayload {
    var domain: AlertLink.Kind {
        switch self {
        case .source: .source
        case .runbook: .runbook
        case .dashboard: .dashboard
        }
    }
}

extension Components.Schemas.Event {
    var domain: OccurrenceEvent {
        OccurrenceEvent(
            id: id, kind: kind.domain, cause: cause?.domain, recordedAt: recordedAt,
            remindAt: remindAt, silencedUntil: silencedUntil, actor: actor?.value1.domain)
    }
}

extension Components.Schemas.Event.CausePayload {
    var domain: OccurrenceEvent.Cause {
        switch self {
        case .vanished: .vanished
        }
    }
}

extension Components.Schemas.Event.KindPayload {
    var domain: OccurrenceEvent.Kind {
        switch self {
        case .fired: .fired
        case .resolved: .resolved
        case .reopened: .reopened
        case .resent: .resent
        case .reminded: .reminded
        case .reminderSet: .reminderSet
        case .reminderCancelled: .reminderCancelled
        case .silenced: .silenced
        case .silenceEnded: .silenceEnded
        }
    }
}

extension Components.Schemas.Occurrence.LastEventKindPayload {
    var domain: OccurrenceEvent.Kind {
        switch self {
        case .fired: .fired
        case .resolved: .resolved
        case .reopened: .reopened
        case .resent: .resent
        case .reminded: .reminded
        }
    }
}

extension Components.Schemas.OccurrenceDetail {
    func domain() throws -> OccurrenceDetail {
        OccurrenceDetail(
            occurrence: try occurrence.domain(),
            events: events.map(\.domain),
            otherOccurrences: try otherOccurrences.map { try $0.domain() },
            // Panels this client doesn't know yet are left out (ADR 0026).
            metricPanels: (metricPanels ?? []).compactMap(MetricPanel.init(rawValue:)),
            // Absent from a server before handovers (ADR 0022).
            actions: (actions ?? []).map(\.domain),
            handovers: try (handovers ?? []).map { try $0.domain() })
    }
}

extension OccurrencePage {
    /// Both list routes, one channel and every channel, return this shape.
    init(_ page: Components.Schemas.OccurrencePage) throws {
        self.init(
            occurrences: try page.occurrences.map { try $0.domain() }, nextCursor: page.nextCursor)
    }
}

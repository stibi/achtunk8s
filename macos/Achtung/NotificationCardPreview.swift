import AchtungAPI
import AchtungDomain
import SwiftUI

/// The card a route's format would post for an alert it took, loaded from the server
/// (which renders the format) whenever the alert or the format changes.
struct CardPreviewSection: View {
    let editor: RoutingEditor
    let firing: PastFiring
    let format: String

    @State private var preview: Result<NotificationPreview, ServerError>?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Its card for the latest").font(.headline)
            switch preview {
            case .success(let card): NotificationCardPreview(card: card)
            case .failure(let error):
                Text("No preview: \(error.detail)").foregroundStyle(.secondary)
            case nil: ProgressView().controlSize(.small)
            }
        }
        .task(id: "\(firing.occurrenceID) \(format)") {
            preview = await editor.preview(occurrenceID: firing.occurrenceID, format: format)
        }
    }
}

/// A Teams card's content, drawn the way Achtung's card lays it out: a colored edge for
/// the severity, the title, what it is about, the text, the facts and the buttons.
struct NotificationCardPreview: View {
    let card: NotificationPreview

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            Rectangle()
                .fill(card.state == .resolved ? .green : card.severity.color)
                .frame(width: 4)
            VStack(alignment: .leading, spacing: 8) {
                Text(stateLine)
                    .font(.caption.bold())
                    .foregroundStyle(card.state == .resolved ? .green : card.severity.color)
                Text(card.title).font(.headline)
                if !card.subject.isEmpty {
                    Text(card.subject).foregroundStyle(.secondary)
                }
                if let summary = card.summary { Text(summary) }
                if let text = card.text {
                    Text(text).font(.callout).foregroundStyle(.secondary)
                }
                pairs(card.facts)
                if !card.links.isEmpty {
                    HStack {
                        ForEach(card.links, id: \.self) { title in
                            Text(title)
                                .font(.callout)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 4)
                                .background(.quaternary, in: .capsule)
                        }
                    }
                }
                if !card.labels.isEmpty {
                    DisclosureGroup("Labels (\(card.labels.count))") { pairs(card.labels) }
                        .font(.callout)
                }
            }
            .padding(12)
        }
        .frame(maxWidth: 520, alignment: .leading)
        .background(.background, in: .rect(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(.quaternary))
        .textSelection(.enabled)
    }

    /// E.g. "FIRING · prod / payments · 3rd time today".
    private var stateLine: String {
        let state =
            switch card.state {
            case .firing: "FIRING"
            case .firingAgain: "FIRING AGAIN"
            case .stillFiring: "STILL FIRING"
            case .resolved: "RESOLVED"
            }
        let times = card.firedInDay > 1 ? " · \(card.firedInDay) times in 24 hours" : ""
        return "\(state) · \(card.place)\(times)"
    }

    private func pairs(_ pairs: [NotificationPreview.Pair]) -> some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 3) {
            ForEach(pairs, id: \.self) { pair in
                GridRow {
                    Text(pair.name).foregroundStyle(.secondary)
                    Text(pair.value)
                }
                .font(.callout)
            }
        }
    }
}

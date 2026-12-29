import AchtungDomain
import SwiftUI

private enum LiveRow: Identifiable {
    case card(LiveAlert)
    case newDivider(seenUntil: Date)
    case resolvedHeading

    var id: AnyHashable {
        switch self {
        case .card(let alert): alert.id
        case .newDivider: "new"
        case .resolvedHeading: "resolved"
        }
    }
}

/// Live's rows, for its `LazyVStack`: the firing alerts' cards with the "new" divider among
/// them, then a "Resolved" heading and the resolved ones (`LiveArrangement`). They are one
/// `ForEach`, so that a card whose alert resolves moves down as the same card: between two,
/// the lazy stack can go on showing it as it was.
struct LiveRows<Card: View>: View {
    let arrangement: LiveArrangement
    let seenUntil: Date?
    @ViewBuilder let card: (LiveAlert) -> Card

    private var rows: [LiveRow] {
        var rows = arrangement.new.map(LiveRow.card)
        // With only resolved ones below, their heading is divider enough.
        if let seenUntil, !arrangement.new.isEmpty,
            !arrangement.earlier.isEmpty || arrangement.resolved.isEmpty
        {
            rows.append(.newDivider(seenUntil: seenUntil))
        }
        rows += arrangement.earlier.map(LiveRow.card)
        if !arrangement.resolved.isEmpty {
            rows.append(.resolvedHeading)
            rows += arrangement.resolved.map(LiveRow.card)
        }
        return rows
    }

    var body: some View {
        ForEach(rows) { row in
            switch row {
            case .card(let alert): card(alert)
            case .newDivider(let seenUntil): NewDivider(seenUntil: seenUntil)
            case .resolvedHeading: ResolvedHeading()
            }
        }
    }
}

/// Where the firing alerts end: everything below it has resolved.
private struct ResolvedHeading: View {
    var body: some View {
        HStack(spacing: 8) {
            line
            Label("Resolved", systemImage: "checkmark")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .fixedSize()
                .accessibilityAddTraits(.isHeader)
            line
        }
        .padding(.vertical, 2)
    }

    private var line: some View {
        Rectangle().fill(.separator).frame(height: 1)
    }
}

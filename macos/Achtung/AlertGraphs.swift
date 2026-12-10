import AchtungAPI
import AchtungDomain
import SwiftUI

/// The graphs of the alert's pod (ADR 0026), under the alert's summary and actions: CPU and
/// memory side by side when the pane is wide enough, one under the other when it isn't.
/// They show the same window, mark the alert's span alike and share the hovered time. While
/// the alert fires and the app is active, they reload together every minute; each shows its
/// own answer, so one failing or empty leaves the other as it is.
struct AlertGraphs: View {
    private static let refreshInterval: Duration = .seconds(60)

    let occurrence: Occurrence
    /// The graphs the server has for it, in its order.
    let panels: [MetricPanel]
    let loads: [MetricPanel: GraphLoad]
    let reload: () async -> Void

    @State private var hovered: Date?
    @Environment(\.appearsActive) private var appearsActive

    var body: some View {
        GraphRow {
            ForEach(panels, id: \.self) { panel in
                MetricGraphCard(
                    occurrence: occurrence, panel: panel, load: loads[panel], hovered: $hovered)
            }
        }
        .task(id: [occurrence.id, occurrence.alert.isFiring, appearsActive] as [AnyHashable]) {
            // In the background, only a first load: no timer while nobody looks.
            let drawn = panels.allSatisfy {
                loads[$0]?.occurrenceID == occurrence.id && loads[$0]?.graph != nil
            }
            guard appearsActive || !drawn else { return }
            await reload()
            while occurrence.alert.isFiring, appearsActive, !Task.isCancelled {
                try? await Task.sleep(for: Self.refreshInterval)
                guard !Task.isCancelled else { return }
                await reload()
            }
        }
        .onChange(of: occurrence.id) { hovered = nil }
    }
}

/// Cards side by side when each gets at least `minWidth`, else one under the other. Side by
/// side they are as tall as the tallest, so their plots, at the cards' bottoms, line up.
private struct GraphRow: Layout {
    var minWidth: CGFloat = 340
    var spacing: CGFloat = 16

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions().width
        return CGSize(
            width: width, height: frames(width: width, subviews).map(\.maxY).max() ?? 0)
    }

    func placeSubviews(
        in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
    ) {
        for (subview, frame) in zip(subviews, frames(width: bounds.width, subviews)) {
            subview.place(
                at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                proposal: ProposedViewSize(frame.size))
        }
    }

    private func frames(width: CGFloat, _ subviews: Subviews) -> [CGRect] {
        let count = CGFloat(subviews.count)
        let column = (width - spacing * (count - 1)) / count
        if subviews.count > 1, column >= minWidth {
            let height =
                subviews.map {
                    $0.sizeThatFits(ProposedViewSize(width: column, height: nil)).height
                }
                .max() ?? 0
            return subviews.indices.map { index in
                CGRect(
                    x: CGFloat(index) * (column + spacing), y: 0, width: column, height: height)
            }
        }
        var top: CGFloat = 0
        return subviews.map { subview in
            let height = subview.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
            defer { top += height + spacing }
            return CGRect(x: 0, y: top, width: width, height: height)
        }
    }
}

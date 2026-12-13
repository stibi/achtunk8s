import AchtungAPI
import AchtungDomain
import SwiftUI

/// One graph of the alert's pod, per container, or of its disk, in a card: its title, what
/// it is of and the window, the legend, and the plot, with the alert's span shaded, the
/// container's request and limit as dashed lines (a disk's size as a line, its use and when
/// it is full at this rate under the title), and where the samples stop when the pod is
/// gone. The plot
/// keeps its height whether it's loading, empty, failed or drawn, and stays at the card's
/// bottom, so cards side by side have their plots level whatever their legends.
struct MetricGraphCard: View {
    static let plotHeight: CGFloat = 180

    let occurrence: Occurrence
    let panel: MetricPanel
    let load: GraphLoad?
    @Binding var hovered: Date?

    private var current: GraphLoad? {
        load?.occurrenceID == occurrence.id && load?.panel == panel ? load : nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            GraphHeader(occurrence: occurrence, panel: panel, load: current)
            Spacer(minLength: 12)
            plot
                .frame(height: Self.plotHeight)
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .paneCard()
    }

    @ViewBuilder private var plot: some View {
        if let graph = current?.graph {
            if graph.isEmpty {
                GraphMessage(panel.noData, systemImage: "chart.xyaxis.line")
            } else {
                MetricChart(graph: graph, alert: occurrence.alert, hovered: $hovered)
            }
        } else if let problem = current?.problem {
            GraphMessage(problem.detail, systemImage: "exclamationmark.triangle")
                .help(problem.title)
        } else {
            ProgressView()
                .controlSize(.small)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

extension MetricPanel {
    var title: String {
        switch self {
        case .podCPU: "CPU"
        case .podMemory: "Memory"
        case .filesystemSpace: "Disk space"
        case .pvcSpace: "Volume space"
        }
    }

    var systemImage: String {
        switch self {
        case .podCPU: "cpu"
        case .podMemory: "memorychip"
        case .filesystemSpace: "internaldrive"
        case .pvcSpace: "externaldrive"
        }
    }

    /// What the graph is of, from the alert's labels the server read it by: the pod, the
    /// filesystem on its host, or the claim in its namespace.
    func subject(of labels: [String: String]) -> String {
        switch self {
        case .podCPU, .podMemory:
            return labels["pod"] ?? "Pod"
        case .filesystemSpace:
            let host = labels["node"] ?? labels["instance"] ?? ""
            return "\(labels["mountpoint"] ?? "") on \(host)"
        case .pvcSpace:
            return "\(labels["namespace"] ?? "")/\(labels["persistentvolumeclaim"] ?? "")"
        }
    }

    fileprivate var noData: String {
        switch self {
        case .podCPU: "No CPU data for this pod in this window"
        case .podMemory: "No memory data for this pod in this window"
        case .filesystemSpace: "No data for this filesystem in this window"
        case .pvcSpace: "No data for this volume in this window"
        }
    }
}

/// The panel's title, what it is of and the window on the left, a disk's use under them,
/// the legend on the right; the legend wraps below when the card is narrow.
private struct GraphHeader: View {
    let occurrence: Occurrence
    let panel: MetricPanel
    let load: GraphLoad?

    private var graph: MetricGraph? { load?.graph }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 16) {
                title
                Spacer(minLength: 0)
                legend
            }
            VStack(alignment: .leading, spacing: 8) {
                title
                legend
            }
        }
    }

    private var title: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Label(panel.title, systemImage: panel.systemImage)
                    .font(.headline)
                // The graph stays; this says it's no longer current.
                if let problem = load?.problem, graph != nil {
                    Image(systemName: "exclamationmark.triangle")
                        .foregroundStyle(.secondary)
                        .help("Not updated: \(problem.detail)")
                        .accessibilityLabel("Not updated: \(problem.detail)")
                }
            }
            Text(subtitle)
                .font(.callout)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.middle)
            if let graph, let use = graph.lastDiskUse {
                DiskUseLine(use: use, fullAt: graph.fullAt)
            }
        }
    }

    private var subtitle: String {
        let subject = panel.subject(of: occurrence.alert.labels)
        guard let graph else { return subject }
        if occurrence.alert.isFiring {
            return "\(subject) · \(graph.lastSpan)"
        }
        return "\(subject) · \(timeOrDate(graph.start)) – \(timeOrDate(graph.end))"
    }

    @ViewBuilder private var legend: some View {
        if let graph, !graph.isEmpty {
            let references = graph.references(alertContainer: occurrence.alert.labels["container"])
            FlowLayout(spacing: 12) {
                if graph.capacity != nil {
                    LegendItem(name: "Used", color: ContainerPalette.color(0), dash: nil)
                }
                // A single container's name is in the subtitle's pod already.
                if graph.usage.count > 1 {
                    ForEach(Array(graph.usage.enumerated()), id: \.element.name) { index, series in
                        LegendItem(
                            name: series.name, color: ContainerPalette.color(index), dash: nil)
                    }
                }
                ForEach(references, id: \.role) { series in
                    LegendItem(
                        name: "\(series.role.referenceName) "
                            + graph.unit.value(series.points.last?.value ?? 0),
                        color: .secondary, dash: series.role.dash)
                }
                if !graph.oomKills.isEmpty {
                    HStack(spacing: 5) {
                        OOMKillSymbol()
                            .fill(.secondary)
                            .frame(width: 7, height: 7)
                            .frame(width: 14)
                        Text(
                            graph.oomKillCount == 1
                                ? "OOM-killed" : "OOM-killed \(graph.oomKillCount)×"
                        )
                        .foregroundStyle(.secondary)
                    }
                }
                if graph.truncated {
                    Text("Busiest 10 containers")
                        .foregroundStyle(.secondary)
                }
            }
            .font(.caption)
        }
    }
}

/// A disk's use at its last point, and when it is full at this rate if the server could
/// say: the estimate in the primary colour, as it is what the alert is about.
private struct DiskUseLine: View {
    let use: DiskUse
    let fullAt: Date?

    var body: some View {
        HStack(spacing: 0) {
            Text(use.summary)
                .foregroundStyle(.secondary)
            if let fullAt {
                Text(" · ")
                    .foregroundStyle(.secondary)
                Text(FullEstimate.text(fullAt: fullAt, now: .now))
                    .foregroundStyle(.primary)
                    .help("An estimate from the last 6 hours: \(timeOrDate(fullAt))")
            }
        }
        .font(.callout)
        .monospacedDigit()
        .lineLimit(1)
    }
}

private struct LegendItem: View {
    let name: String
    let color: Color
    let dash: [CGFloat]?

    var body: some View {
        HStack(spacing: 5) {
            Path { path in
                path.move(to: CGPoint(x: 0, y: 1))
                path.addLine(to: CGPoint(x: 14, y: 1))
            }
            .stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .round, dash: dash ?? []))
            .frame(width: 14, height: 2)
            Text(name)
                .foregroundStyle(.secondary)
        }
    }
}

/// A calm line in the plot's place: no data, or why it didn't load.
private struct GraphMessage: View {
    let text: String
    let systemImage: String

    init(_ text: String, systemImage: String) {
        self.text = text
        self.systemImage = systemImage
    }

    var body: some View {
        Label(text, systemImage: systemImage)
            .font(.callout)
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(.quaternary.opacity(0.4), in: .rect(cornerRadius: 8))
    }
}

/// One colour per container, in the server's order. No red or orange: those mean severity.
enum ContainerPalette {
    private static let colors: [Color] = [
        .blue, .teal, .purple, .indigo, .mint, .pink, .cyan, .brown, .green, .gray,
    ]

    static func color(_ index: Int) -> Color {
        colors[index % colors.count]
    }
}

extension MetricGraph.Role {
    /// Requests dotted, limits dashed: both quiet next to the usage. A disk's size is a
    /// plain line: its hard end.
    var dash: [CGFloat]? {
        switch self {
        case .usage, .capacity, .oomKill: nil
        case .request: [2, 3]
        case .limit: [6, 3]
        }
    }

    /// A reference line's name in the legend.
    fileprivate var referenceName: String {
        switch self {
        case .request: "Request"
        case .limit: "Limit"
        case .capacity: "Size"
        case .usage, .oomKill: ""
        }
    }
}

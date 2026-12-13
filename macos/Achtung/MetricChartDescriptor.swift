import Accessibility
import AchtungDomain
import SwiftUI

/// The graph for VoiceOver's audio graph and data table: one series per container, or a
/// disk's used space.
struct MetricChartDescriptor: AXChartDescriptorRepresentable {
    let graph: MetricGraph
    let axisTop: Double
    let subject: String

    func makeChartDescriptor() -> AXChartDescriptor {
        let time = AXNumericDataAxisDescriptor(
            title: "Time",
            range: graph.start.timeIntervalSince1970...graph.end.timeIntervalSince1970,
            gridlinePositions: []
        ) { Date(timeIntervalSince1970: $0).formatted(date: .omitted, time: .shortened) }
        let value = AXNumericDataAxisDescriptor(
            title: graph.panel.title, range: 0...axisTop, gridlinePositions: []
        ) { [unit = graph.unit] in unit.value($0) }
        let kills = graph.oomKillCount
        let summary =
            graph.lastDiskUse.map { use in
                [use.summary, graph.fullAt.map { FullEstimate.text(fullAt: $0, now: .now) }]
                    .compactMap { $0 }.joined(separator: ", ")
            } ?? (kills > 0 ? "OOM-killed \(kills) times" : nil)
        return AXChartDescriptor(
            title: graph.capacity == nil
                ? "\(graph.panel.title) per container" : "\(graph.panel.title) of \(subject)",
            summary: summary, xAxis: time, yAxis: value,
            additionalAxes: [],
            series: graph.usage.map { series in
                AXDataSeriesDescriptor(
                    name: series.name, isContinuous: true,
                    dataPoints: series.points.map {
                        AXDataPoint(x: $0.time.timeIntervalSince1970, y: $0.value)
                    })
            })
    }
}

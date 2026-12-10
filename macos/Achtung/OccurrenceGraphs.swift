import AchtungAPI
import AchtungDomain
import Foundation

/// A graph of the open alert (ADR 0026), as last loaded: the graph, or why it didn't load.
struct GraphLoad: Equatable {
    let occurrenceID: Int
    let panel: MetricPanel
    var graph: MetricGraph?
    var problem: ServerError?
}

/// The open alert's graphs, from the server, which queries the instance's metrics backend.
/// The inbox window makes one for its server, like Settings its `IgnoredAlertsModel`.
@Observable @MainActor
final class OccurrenceGraphs {
    /// Each panel's last graph loaded or loading, all of the alert in the detail pane.
    private(set) var loads: [MetricPanel: GraphLoad] = [:]

    private let server: AchtungServer

    init(baseURL: URL) {
        server = .signedIn(at: baseURL)
    }

    /// Loads `panels` of `occurrence` together. A reload of a graph keeps what it had until
    /// the answer arrives, and keeps it when the reload fails, so the view doesn't flash
    /// empty; each panel's answer is its own.
    func load(_ panels: [MetricPanel], of occurrence: Occurrence) async {
        if loads.values.contains(where: { $0.occurrenceID != occurrence.id }) {
            loads = [:]
        }
        await withTaskGroup { group in
            for panel in panels {
                group.addTask { await self.loadGraph(panel, of: occurrence) }
            }
        }
    }

    private func loadGraph(_ panel: MetricPanel, of occurrence: Occurrence) async {
        // Another alert's graph, or a cancelled load's late placeholder, gives way.
        if loads[panel]?.occurrenceID != occurrence.id {
            loads[panel] = GraphLoad(occurrenceID: occurrence.id, panel: panel)
        }
        do throws(ServerError) {
            let graph = try await server.metricGraph(occurrenceID: occurrence.id, panel: panel)
            guard !Task.isCancelled, loads[panel]?.occurrenceID == occurrence.id else { return }
            loads[panel] = GraphLoad(occurrenceID: occurrence.id, panel: panel, graph: graph)
        } catch {
            guard !Task.isCancelled, loads[panel]?.occurrenceID == occurrence.id else { return }
            loads[panel]?.problem = error
        }
    }
}

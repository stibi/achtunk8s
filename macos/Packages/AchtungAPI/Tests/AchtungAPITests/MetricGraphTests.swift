import AchtungDomain
import Foundation
import Testing

@testable import AchtungAPI

/// The graphs in an alert's details (ADR 0026).
@Test func anOccurrencesDetailListsTheGraphsThisClientKnows() async throws {
    let transport = StubTransport(routes: [
        "/api/occurrences/9": .init(status: 200, fixture: "occurrence-with-graphs")
    ])
    let detail = try await AchtungServer(baseURL: URL(filePath: "/"), transport: transport)
        .occurrence(id: 9)

    // "pod-disk" is a panel of a newer server: left out, not an error.
    #expect(detail.metricPanels == [.podCPU, .podMemory])
}

@Test func aServerBeforeGraphsListsNone() async throws {
    let transport = StubTransport(routes: [
        "/api/occurrences/9": .init(status: 200, fixture: "occurrence-9")
    ])
    let detail = try await AchtungServer(baseURL: URL(filePath: "/"), transport: transport)
        .occurrence(id: 9)

    #expect(detail.metricPanels.isEmpty)
}

private func server(
    _ status: Int, _ fixture: String, panel: String = "pod-cpu", log: RequestLog? = nil
) -> AchtungServer {
    AchtungServer(
        baseURL: URL(filePath: "/"),
        transport: StubTransport(
            routes: [
                "/api/occurrences/9/metrics/\(panel)": .init(status: status, fixture: fixture)
            ],
            log: log))
}

@Test func mapsAGraphsSeriesInTheServersOrder() async throws {
    let log = RequestLog()
    let graph = try await server(200, "metric-graph", log: log)
        .metricGraph(occurrenceID: 9, panel: .podCPU)

    #expect(await log.paths == ["/api/occurrences/9/metrics/pod-cpu"])
    #expect(graph.panel == .podCPU)
    #expect(graph.unit == .cores)
    #expect(graph.start == Date(timeIntervalSince1970: 1_794_067_200))
    #expect(graph.end == graph.start.addingTimeInterval(3 * 3600))
    #expect(graph.step == 60)
    #expect(graph.series.map(\.name) == ["api", "api", "api", "istio-proxy"])
    #expect(graph.series.map(\.role) == [.usage, .request, .limit, .usage])
    #expect(graph.series.first?.points.map(\.value) == [0.212, 0.248, 0.31])
    #expect(graph.usage.map(\.name) == ["api", "istio-proxy"])
    #expect(!graph.truncated)
}

@Test func mapsAMemoryGraphInBytesWithItsOOMKills() async throws {
    let log = RequestLog()
    let graph = try await server(200, "metric-graph-memory", panel: "pod-memory", log: log)
        .metricGraph(occurrenceID: 9, panel: .podMemory)

    #expect(await log.paths == ["/api/occurrences/9/metrics/pod-memory"])
    #expect(graph.panel == .podMemory)
    #expect(graph.unit == .bytes)
    #expect(graph.series.map(\.role) == [.usage, .request, .limit, .oomKill])
    #expect(graph.series.first?.points.map(\.value) == [300, 511, 90].map { $0 * 1_048_576 })
    #expect(graph.oomKills.map(\.time) == [graph.start.addingTimeInterval(60)])
}

@Test func anOccurrenceWithoutTheGraphIsNotFound() async {
    await #expect(throws: ServerError.notFound("The occurrence has no such graph")) {
        try await server(404, "metric-graph-none").metricGraph(occurrenceID: 9, panel: .podCPU)
    }
}

@Test func aFailedMetricsBackendIsItsOwnError() async {
    await #expect(throws: ServerError.metricsFailed("the metrics backend answered 503")) {
        try await server(502, "metric-graph-failed").metricGraph(occurrenceID: 9, panel: .podCPU)
    }
}

@Test func mapsADisksUsedSpaceItsSizeAndWhenItIsFull() async throws {
    let log = RequestLog()
    let graph = try await server(200, "metric-graph-disk", panel: "filesystem-space", log: log)
        .metricGraph(occurrenceID: 9, panel: .filesystemSpace)

    #expect(await log.paths == ["/api/occurrences/9/metrics/filesystem-space"])
    #expect(graph.panel == .filesystemSpace)
    #expect(graph.step == 600)
    #expect(graph.series.map(\.role) == [.usage, .capacity])
    #expect(graph.lastDiskUse == DiskUse(used: 86 * 1_073_741_824, size: 100 * 1_073_741_824))
    #expect(graph.fullAt == graph.end.addingTimeInterval(9 * 3600 + 20 * 60))
}

@Test func aGraphFromAServerBeforeEstimatesHasNone() async throws {
    let graph = try await server(200, "metric-graph").metricGraph(occurrenceID: 9, panel: .podCPU)

    #expect(graph.fullAt == nil)
}

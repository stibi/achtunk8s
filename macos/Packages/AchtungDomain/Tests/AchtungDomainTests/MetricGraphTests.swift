import AchtungDomain
import Foundation
import Testing

private let start = Date(timeIntervalSince1970: 1_800_000_000)

private func minutes(_ minutes: Double) -> Date {
    start.addingTimeInterval(minutes * 60)
}

private func series(
    _ name: String, _ role: MetricGraph.Role = .usage, _ values: [Double?]
) -> MetricGraph.Series {
    MetricGraph.Series(
        name: name, role: role,
        points: values.enumerated().compactMap { index, value in
            value.map { MetricGraph.Point(time: minutes(Double(index)), value: $0) }
        })
}

private func graph(_ series: [MetricGraph.Series], minutes length: Double = 180) -> MetricGraph {
    MetricGraph(
        panel: .podCPU, unit: .cores, start: start, end: minutes(length), step: 60,
        series: series, truncated: false)
}

@Test func aGapLongerThanAStepAndAHalfBreaksTheLine() {
    let api = series("api", .usage, [0.1, 0.2, nil, nil, 0.3, 0.4])
    let segments = graph([api]).segments(of: api)

    #expect(segments.map { $0.map(\.value) } == [[0.1, 0.2], [0.3, 0.4]])
}

@Test func samplesThatStopWellBeforeTheEndMeanThePodEnded() {
    let ended = graph([series("api", .usage, [0.1, 0.2, 0.3])], minutes: 10)
    let going = graph([series("api", .usage, [0.1, 0.2, 0.3])], minutes: 3)

    #expect(ended.endedAt == minutes(2))
    #expect(going.endedAt == nil)
}

@Test func referencesAreTheAlertsOwnContainersOrTheOnlyOnes() {
    let several = graph([
        series("api", .usage, [0.1]), series("api", .request, [0.25]),
        series("api", .limit, [0.5]), series("proxy", .usage, [0.01]),
        series("proxy", .limit, [0.1]),
    ])
    let one = graph([series("api", .usage, [0.1]), series("api", .request, [0.25])])

    #expect(several.references(alertContainer: "proxy").map(\.role) == [.limit])
    #expect(several.references(alertContainer: nil).isEmpty)
    #expect(several.references(alertContainer: "gone").isEmpty)
    #expect(one.references(alertContainer: nil).map(\.role) == [.request])
}

@Test func theValueAxisLeavesOutALimitFarAboveTheUsage() {
    let near = graph([series("api", .usage, [0.4]), series("api", .limit, [0.5])])
    let far = graph([series("api", .usage, [0.05]), series("api", .limit, [4])])

    #expect(abs(near.valueAxisTop(references: near.references(alertContainer: nil)) - 0.575) < 1e-9)
    #expect(abs(far.valueAxisTop(references: far.references(alertContainer: nil)) - 0.0575) < 1e-9)
    #expect(graph([]).valueAxisTop(references: []) == 0.1)
}

@Test func hoverShowsEachContainersValueNearTheTime() {
    let pod = graph([series("api", .usage, [0.1, 0.2]), series("proxy", .usage, [0.01])])

    let values = pod.values(at: minutes(1.2))

    #expect(values.map(\.name) == ["api"])
    #expect(values.map(\.value) == [0.2])
}

@Test func anEmptyGraphHasNoUsage() {
    #expect(graph([]).isEmpty)
    #expect(graph([series("api", .request, [0.1])]).isEmpty)
    #expect(!graph([series("api", .usage, [0])]).isEmpty)
}

@Test func timeTicksAreHalfHoursForThreeHoursAndWiderForADay() {
    #expect(graph([], minutes: 180).timeTickMinutes == 30)
    #expect(graph([], minutes: 240).timeTickMinutes == 30)
    #expect(graph([], minutes: 360).timeTickMinutes == 60)
    #expect(graph([], minutes: 1440).timeTickMinutes == 180)
}

@Test func cpuReadsInMillicoresBelowACoreAndInCoresAbove() {
    #expect(CPUFormat.value(0.25) == "250m")
    #expect(CPUFormat.value(1) == "1 core")
    #expect(CPUFormat.value(0.9996) == "1 core")
    #expect(CPUFormat.value(1.5) == "1.5 cores")
    #expect(CPUFormat.axisLabel(0.5, axisTop: 0.8) == "500m")
    #expect(CPUFormat.axisLabel(0.5, axisTop: 2) == "0.5")
}

@Test func timeTicksFallOnRoundTimes() throws {
    // 1_800_000_000 is 08:00 UTC; a window from 08:09 to 11:09.
    let shifted = MetricGraph(
        panel: .podCPU, unit: .cores, start: minutes(9), end: minutes(189), step: 60,
        series: [], truncated: false)

    let utc = shifted.timeTicks(in: try #require(TimeZone(identifier: "UTC")))
    #expect(utc.first == minutes(30))
    #expect(utc.last == minutes(180))
    #expect(utc.count == 6)
    // Half an hour ahead of UTC, round local half-hours are UTC's too; whole hours aren't.
    let longer = MetricGraph(
        panel: .podCPU, unit: .cores, start: minutes(9), end: minutes(369), step: 60,
        series: [], truncated: false)
    #expect(longer.timeTicks(in: try #require(TimeZone(secondsFromGMT: 1800))).first == minutes(30))
    #expect(longer.timeTicks(in: try #require(TimeZone(identifier: "UTC"))).first == minutes(60))
}

private let mebibyte = 1_048_576.0
private let gibibyte = 1024 * mebibyte

@Test func anOOMKillIsWhereTheContainersSamplesStoppedBeforeItsRestart() {
    let memory = graph([
        series("api", .usage, [300, 480, 510, nil, nil, 90, 200, 505, 120]),
        series("api", .limit, [512]),
        // The restarts as the server saw them: after a gap, and within a step.
        series("api", .oomKill, [nil, nil, nil, nil, nil, 1, nil, nil, 1]),
        series("proxy", .usage, [10, 10, 10]),
        series("gone", .oomKill, [1]),
    ])

    #expect(memory.oomKills.map(\.name) == ["api", "api"])
    #expect(memory.oomKills.map(\.time) == [minutes(2), minutes(7)])
    #expect(memory.oomKills.map(\.value) == [510, 505])
    #expect(memory.oomKills(at: minutes(6.8)).map(\.name) == ["api"])
    #expect(memory.oomKills(at: minutes(6)).isEmpty)
    #expect(memory.references(alertContainer: "api").map(\.role) == [.limit])
}

@Test func memoryReadsInBinaryUnits() {
    #expect(MemoryFormat.value(412 * mebibyte) == "412 MiB")
    #expect(MemoryFormat.value(9.77 * mebibyte) == "9.77 MiB")
    #expect(MemoryFormat.value(1.5 * gibibyte) == "1.5 GiB")
    #expect(MemoryFormat.value(512 * 1024) == "512 KiB")
    #expect(MemoryFormat.value(0) == "0 B")
}

@Test func theMemoryAxisCountsInPowersOfTwoOfOneUnit() {
    #expect(
        MemoryFormat.axisTicks(top: 600 * mebibyte)
            == [0, 128, 256, 384, 512].map { $0 * mebibyte })
    #expect(
        MemoryFormat.axisTicks(top: 1.15 * gibibyte)
            == [0, 0.25, 0.5, 0.75, 1].map { $0 * gibibyte })
    #expect(MemoryFormat.axisLabel(256 * mebibyte, axisTop: 600 * mebibyte) == "256 MiB")
    #expect(MemoryFormat.axisLabel(0.5 * gibibyte, axisTop: 1.15 * gibibyte) == "0.5 GiB")
    #expect(MemoryFormat.axisLabel(0, axisTop: 600 * mebibyte) == "0")
}

@Test func eachUnitReadsInItsOwnFormat() {
    #expect(MetricGraph.Unit.cores.value(0.25) == "250m")
    #expect(MetricGraph.Unit.bytes.value(412 * mebibyte) == "412 MiB")
    #expect(MetricGraph.Unit.cores.axisTicks(top: 1) == nil)
    #expect(MetricGraph.Unit.bytes.axisLabel(128 * mebibyte, axisTop: 600 * mebibyte) == "128 MiB")
}

@Test func killsWithoutASampleBetweenThemStayApartAndCountEveryRestart() {
    let memory = graph([
        series("api", .usage, [200, 250]),
        // Killed again and again within seconds of each start, before another sample;
        // the last step saw two restarts.
        series("api", .oomKill, [nil, nil, nil, 1, nil, 2]),
    ])

    #expect(memory.oomKills.map(\.time) == [minutes(1), minutes(5)])
    #expect(memory.oomKills.map(\.value) == [250, 250])
    #expect(memory.oomKillCount == 3)
}

private func disk(_ used: [Double?], size: Double, minutes length: Double = 1440) -> MetricGraph {
    MetricGraph(
        panel: .filesystemSpace, unit: .bytes, start: start, end: minutes(length), step: 600,
        series: [
            series("/var/lib/data", .usage, used), series("/var/lib/data", .capacity, [size]),
        ],
        truncated: false, fullAt: minutes(length + 540))
}

@Test func aDisksSizeIsItsReferenceAndAlwaysOnTheAxis() {
    let graph = disk([10 * gibibyte, 12 * gibibyte], size: 100 * gibibyte)

    #expect(graph.references(alertContainer: nil).map(\.role) == [.capacity])
    let top = graph.valueAxisTop(references: graph.references(alertContainer: nil))
    #expect(abs(top - 115 * gibibyte) < 1)
    #expect(graph.capacity(at: minutes(0)) == 100 * gibibyte)
    #expect(graph.capacity(at: minutes(30)) == nil)
}

@Test func aDisksSummaryIsItsShareUsedAndWhatIsFree() throws {
    let use = try #require(disk([50 * gibibyte, 86 * gibibyte], size: 100 * gibibyte).lastDiskUse)

    #expect(use.free == 14 * gibibyte)
    #expect(use.summary == "86% used · 14 GiB free")
    #expect(DiskUse(used: 0.999, size: 1).summary.hasPrefix("99% used"))
    #expect(DiskUse(used: 2, size: 1).free == 0)
    #expect(graph([series("api", .usage, [1])]).lastDiskUse == nil)
}

@Test func theEstimateReadsAsOne() {
    let now = start
    #expect(
        FullEstimate.text(fullAt: minutes(560), now: now) == "Full in about 9 hours at this rate")
    #expect(
        FullEstimate.text(fullAt: minutes(70), now: now) == "Full in about an hour at this rate")
    #expect(FullEstimate.text(fullAt: minutes(20), now: now) == "Full within the hour at this rate")
    #expect(FullEstimate.text(fullAt: minutes(-5), now: now) == "Could be full by now at this rate")
    #expect(
        FullEstimate.text(fullAt: minutes(5 * 1440), now: now)
            == "Full in about 5 days at this rate")
}

@Test func aDisksWindowSaysItsSpanAndTicksInDays() {
    #expect(graph([], minutes: 180).lastSpan == "last 3 hours")
    #expect(disk([], size: 1).lastSpan == "last day")
    #expect(!disk([], size: 1).spansDays)
    #expect(disk([], size: 1, minutes: 7 * 1440).timeTickMinutes == 1440)
    #expect(disk([], size: 1, minutes: 7 * 1440).spansDays)
}

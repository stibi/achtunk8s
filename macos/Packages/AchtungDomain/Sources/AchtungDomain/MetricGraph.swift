import Foundation

/// A graph the server can draw for an occurrence (ADR 0026). The server lists the ones an
/// occurrence has in its detail; ones this client doesn't know are left out.
public enum MetricPanel: String, Sendable, Hashable, CaseIterable {
    /// The CPU usage of each container of the alert's pod, with requests and limits.
    case podCPU = "pod-cpu"
    /// The memory of each container of the alert's pod, with requests, limits and OOM kills.
    case podMemory = "pod-memory"
    /// The used space and size of the node's filesystem the alert names.
    case filesystemSpace = "filesystem-space"
    /// The used space and capacity of the PersistentVolumeClaim the alert names.
    case pvcSpace = "pvc-space"
}

/// What the server answered for a panel: series over a window, oldest point first.
public struct MetricGraph: Sendable, Hashable {
    public enum Unit: Sendable, Hashable {
        case cores, bytes
    }

    /// What a series is: what was used, the request or limit to read it against, a disk's
    /// size, or the steps in which the container was restarted after an OOM kill.
    public enum Role: Sendable, Hashable {
        case usage, request, limit, capacity, oomKill
    }

    /// A container killed for using more memory than its limit, where its samples stopped.
    public struct OOMKill: Sendable, Hashable {
        public let name: String
        public let time: Date
        /// The container's usage when it was last sampled before the kill.
        public let value: Double
        /// The kills there: more than one when the server saw several restarts in a step.
        public let count: Int
    }

    public struct Point: Sendable, Hashable {
        public let time: Date
        public let value: Double

        public init(time: Date, value: Double) {
            self.time = time
            self.value = value
        }
    }

    public struct Series: Sendable, Hashable {
        /// E.g. the container's name.
        public let name: String
        public let role: Role
        /// Oldest first, only where the backend has a value.
        public let points: [Point]

        public init(name: String, role: Role, points: [Point]) {
            self.name = name
            self.role = role
            self.points = points
        }
    }

    public let panel: MetricPanel
    public let unit: Unit
    public let start: Date
    public let end: Date
    /// The time between two points.
    public let step: TimeInterval
    /// By name, then usage, request, limit.
    public let series: [Series]
    /// True when the server left series out (it sends the 10 busiest).
    public let truncated: Bool
    /// The server's estimate of when a disk is full at its steady rate; nil when it has none.
    public let fullAt: Date?

    public init(
        panel: MetricPanel, unit: Unit, start: Date, end: Date, step: TimeInterval,
        series: [Series], truncated: Bool, fullAt: Date? = nil
    ) {
        self.panel = panel
        self.unit = unit
        self.start = start
        self.end = end
        self.step = step
        self.series = series
        self.truncated = truncated
        self.fullAt = fullAt
    }

    /// The usage series, in the server's order, which gives each its colour.
    public var usage: [Series] {
        series.filter { $0.role == .usage }
    }

    /// True when there is nothing to draw: the backend has no samples for the window.
    public var isEmpty: Bool {
        usage.allSatisfy(\.points.isEmpty)
    }

    /// The request, limit and size drawn as reference lines: those of the alert's own
    /// container (its `container` label) or of the only container or disk. With several and
    /// none named, none: one line per container's request and limit would be clutter.
    public func references(alertContainer: String?) -> [Series] {
        let names = usage.map(\.name)
        let focus =
            alertContainer.flatMap { names.contains($0) ? $0 : nil }
            ?? (names.count == 1 ? names.first : nil)
        guard let focus else { return [] }
        return series.filter {
            $0.name == focus && [.request, .limit, .capacity].contains($0.role)
                && !$0.points.isEmpty
        }
    }

    /// The disk's size, for a disk's graph; nil for the others.
    public var capacity: Series? {
        series.first { $0.role == .capacity && !$0.points.isEmpty }
    }

    /// The disk's size at the point nearest `date`, within half a step.
    public func capacity(at date: Date) -> Double? {
        capacity.flatMap { nearest(in: $0, to: date) }
    }

    /// A disk's used space and size at their last points: what its summary says.
    public var lastDiskUse: DiskUse? {
        guard let used = usage.first?.points.last?.value,
            let size = capacity?.points.last?.value
        else { return nil }
        return DiskUse(used: used, size: size)
    }

    /// The OOM kills of the containers shown. The server sees a kill when the container
    /// restarts, which can be minutes later (the restart's back-off): it is drawn where the
    /// container's samples stopped before that restart, or at the restart itself when no
    /// sample came since the restart before (killed again before it was sampled).
    public var oomKills: [OOMKill] {
        series.filter { $0.role == .oomKill }.flatMap { kills in
            let points = usage.first { $0.name == kills.name }?.points ?? []
            var previous = Date.distantPast
            return kills.points.compactMap { restart -> OOMKill? in
                defer { previous = restart.time }
                guard let before = points.last(where: { $0.time < restart.time }) else {
                    return nil
                }
                let time = before.time > previous ? before.time : restart.time
                return OOMKill(
                    name: kills.name, time: time, value: before.value,
                    count: max(1, Int(restart.value.rounded())))
            }
        }
    }

    /// How many times the containers shown were OOM-killed: a step can hold several.
    public var oomKillCount: Int {
        oomKills.reduce(0) { $0 + $1.count }
    }

    /// The OOM kills at the point nearest `date`, within half a step: what the hover shows.
    public func oomKills(at date: Date) -> [OOMKill] {
        oomKills.filter { abs($0.time.timeIntervalSince(date)) <= step / 2 }
    }

    /// A series cut where the backend has no point for longer than a step and a half, so the
    /// line breaks there instead of bridging the gap (a restart, a scrape that failed).
    public func segments(of series: Series) -> [[Point]] {
        var segments: [[Point]] = []
        for point in series.points {
            if let last = segments.last?.last, point.time.timeIntervalSince(last.time) <= step * 1.5
            {
                segments[segments.count - 1].append(point)
            } else {
                segments.append([point])
            }
        }
        return segments
    }

    /// When the samples stopped, if well before the window's end: the pod is gone, which
    /// for an OOM kill or an eviction is the point of the graph. Nil while they go on.
    public var endedAt: Date? {
        guard let last = usage.compactMap(\.points.last?.time).max() else { return nil }
        return end.timeIntervalSince(last) > step * 3 ? last : nil
    }

    /// The top of the value axis: the highest usage and request, with some room above. The
    /// limit counts too unless it is far above both: a 4-core limit would flatten a pod that
    /// uses 50 millicores into the floor; its value is in the legend instead.
    public func valueAxisTop(references: [Series]) -> Double {
        let peak = usage.flatMap(\.points).map(\.value).max() ?? 0
        let request =
            references.filter { $0.role == .request }.flatMap(\.points).map(\.value)
            .max() ?? 0
        let limit =
            references.filter { $0.role == .limit }.flatMap(\.points).map(\.value)
            .max() ?? 0
        // A disk's size always counts: its graph is the used space against it.
        let size =
            references.filter { $0.role == .capacity }.flatMap(\.points).map(\.value)
            .max() ?? 0
        let shown = max(peak, request, size)
        let top = limit <= max(shown, 0.001) * 2 ? max(shown, limit) : shown
        return top > 0 ? top * 1.15 : 0.1
    }

    /// Each usage series' value at the point nearest `date`, within half a step: what the
    /// hover shows. Series without a point there are left out.
    public func values(at date: Date) -> [(name: String, value: Double)] {
        usage.compactMap { series in
            nearest(in: series, to: date).map { (series.name, $0) }
        }
    }

    private func nearest(in series: Series, to date: Date) -> Double? {
        guard
            let nearest = series.points.min(by: {
                abs($0.time.timeIntervalSince(date)) < abs($1.time.timeIntervalSince(date))
            }), abs(nearest.time.timeIntervalSince(date)) <= step / 2
        else { return nil }
        return nearest.value
    }

    /// The window as the subtitle says it while the alert fires: "last 3 hours", "last day".
    public var lastSpan: String {
        let hours = Int((end.timeIntervalSince(start) / 3600).rounded())
        switch hours {
        case 24: return "last day"
        case let hours where hours > 24 && hours % 24 == 0: return "last \(hours / 24) days"
        case 1: return "last hour"
        default: return "last \(hours) hours"
        }
    }

    /// The time axis' tick spacing for the window, in minutes: half-hours for 3 hours, wider
    /// for longer windows, up to days for a disk's week, so there are 4 to 8 labels.
    public var timeTickMinutes: Int {
        let hours = end.timeIntervalSince(start) / 3600
        return [30, 60, 120, 180, 240, 360, 720, 1440].first { hours * 60 / Double($0) <= 8 }
            ?? 1440
    }

    /// True when the window is longer than a day, so a time alone doesn't say which day.
    public var spansDays: Bool {
        end.timeIntervalSince(start) > 24 * 3600
    }
}

/// A disk's used space against its size, at one time.
public struct DiskUse: Sendable, Hashable {
    public let used: Double
    public let size: Double

    public init(used: Double, size: Double) {
        self.used = used
        self.size = size
    }

    /// What is left: what the alert measures.
    public var free: Double { max(0, size - used) }

    /// The share used, 0 to 1; 0 for a disk without a size.
    public var fraction: Double { size > 0 ? min(1, used / size) : 0 }
}

extension MetricGraph {
    /// The time axis' ticks: every `timeTickMinutes`, on round times in `timeZone` (13:00,
    /// 13:30, or 12:00, 15:00 for 3 hours) rather than counted from the window's start.
    public func timeTicks(in timeZone: TimeZone = .current) -> [Date] {
        let spacing = TimeInterval(timeTickMinutes * 60)
        let offset = TimeInterval(timeZone.secondsFromGMT(for: start))
        let local = start.timeIntervalSince1970 + offset
        let first = (local / spacing).rounded(.up) * spacing - offset
        return stride(from: first, through: end.timeIntervalSince1970, by: spacing)
            .map(Date.init(timeIntervalSince1970:))
    }
}

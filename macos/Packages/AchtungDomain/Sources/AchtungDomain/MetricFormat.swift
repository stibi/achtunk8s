import Foundation

/// How CPU values read: millicores below one core ("250m", Kubernetes' own notation),
/// cores above ("1.5").
public enum CPUFormat {
    /// A value on an axis whose top is `axisTop`, so every label uses one unit.
    public static func axisLabel(_ cores: Double, axisTop: Double) -> String {
        axisTop < 1 ? millicores(cores) : coresText(cores)
    }

    /// One value alone, e.g. in the hover or the legend, with its unit.
    public static func value(_ cores: Double) -> String {
        // Rounded first, so 0.9996 reads "1 core", not "1000m".
        let millicores = (cores * 1000).rounded()
        switch millicores {
        case ..<1000: return "\(Int(millicores))m"
        case 1000: return "1 core"
        default: return "\(coresText(cores)) cores"
        }
    }

    private static func millicores(_ cores: Double) -> String {
        "\(Int((cores * 1000).rounded()))m"
    }

    private static func coresText(_ cores: Double) -> String {
        cores.formatted(.number.precision(.fractionLength(0...2)).locale(Locale(identifier: "en")))
    }
}

extension MetricGraph.Unit {
    /// A value on an axis whose top is `axisTop`, so every label uses one unit.
    public func axisLabel(_ value: Double, axisTop: Double) -> String {
        switch self {
        case .cores: CPUFormat.axisLabel(value, axisTop: axisTop)
        case .bytes: MemoryFormat.axisLabel(value, axisTop: axisTop)
        }
    }

    /// One value alone, e.g. in the hover or the legend, with its unit.
    public func value(_ value: Double) -> String {
        switch self {
        case .cores: CPUFormat.value(value)
        case .bytes: MemoryFormat.value(value)
        }
    }

    /// The value axis' ticks up to `top`; nil for the chart's own.
    public func axisTicks(top: Double) -> [Double]? {
        switch self {
        case .cores: nil
        case .bytes: MemoryFormat.axisTicks(top: top)
        }
    }
}

/// How memory reads: in binary units, as Kubernetes counts it ("512 MiB" is a 512Mi limit).
public enum MemoryFormat {
    private static let units = ["B", "KiB", "MiB", "GiB", "TiB"]

    /// One value alone, in the largest unit it has one of: "412 MiB", "1.5 GiB".
    public static func value(_ bytes: Double) -> String {
        let exponent = exponent(of: bytes)
        return "\(number(bytes / scale(exponent))) \(units[exponent])"
    }

    /// A value on an axis whose top is `axisTop`, in the top's unit; the floor is "0".
    public static func axisLabel(_ bytes: Double, axisTop: Double) -> String {
        guard bytes > 0 else { return "0" }
        let exponent = exponent(of: axisTop)
        return "\(number(bytes / scale(exponent))) \(units[exponent])"
    }

    /// Up to 5 ticks from 0, a power of two of the top's unit apart (128 MiB, ¼ GiB), so
    /// they fall on the round sizes limits are set to.
    public static func axisTicks(top: Double) -> [Double] {
        let unit = scale(exponent(of: top))
        let spacing =
            (-3...10).lazy.map { pow(2, Double($0)) * unit }.first { top / $0 < 5 }
            ?? top / 4
        return stride(from: 0, through: top, by: spacing).map { $0 }
    }

    private static func exponent(of bytes: Double) -> Int {
        var exponent = 0
        while exponent < units.count - 1, bytes >= scale(exponent + 1) {
            exponent += 1
        }
        return exponent
    }

    private static func scale(_ exponent: Int) -> Double {
        pow(1024, Double(exponent))
    }

    /// Three significant digits at most: "9.77", "41.2", "412".
    private static func number(_ value: Double) -> String {
        let digits = value < 10 ? 2 : value < 100 ? 1 : 0
        return value.formatted(
            .number.precision(.fractionLength(0...digits)).grouping(.never)
                .locale(Locale(identifier: "en")))
    }
}

/// How a disk's estimate reads: an estimate, said as one, rounded to what it can know.
public enum FullEstimate {
    public static func text(fullAt: Date, now: Date) -> String {
        let hours = fullAt.timeIntervalSince(now) / 3600
        switch hours {
        case ..<0: return "Could be full by now at this rate"
        case ..<1: return "Full within the hour at this rate"
        case ..<1.5: return "Full in about an hour at this rate"
        case ..<48: return "Full in about \(Int(hours.rounded())) hours at this rate"
        default: return "Full in about \(Int((hours / 24).rounded())) days at this rate"
        }
    }
}

extension DiskUse {
    /// "86% used · 14 GiB free".
    public var summary: String {
        let percent = Int((fraction * 100).rounded(.down))
        return "\(percent)% used · \(MemoryFormat.value(free)) free"
    }
}

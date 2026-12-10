import AchtungDomain
import Charts
import SwiftUI

/// The hover's box: the time, then each container's value in its colour, and the
/// containers OOM-killed there.
struct MetricHoverReadout: View {
    let date: Date
    let values: [(name: String, value: Double)]
    let kills: [String]
    /// Every container in order, for the colours.
    let names: [String]
    let unit: MetricGraph.Unit

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(date.formatted(date: .omitted, time: .shortened))
                .font(.caption.weight(.semibold))
            if values.isEmpty {
                Text("No data")
                    .foregroundStyle(.secondary)
            }
            ForEach(values, id: \.name) { value in
                HStack(spacing: 6) {
                    Circle()
                        .fill(ContainerPalette.color(names.firstIndex(of: value.name) ?? 0))
                        .frame(width: 6, height: 6)
                    Text(value.name)
                    Spacer(minLength: 10)
                    Text(unit.value(value.value))
                        .monospacedDigit()
                }
            }
            ForEach(kills, id: \.self) { name in
                HStack(spacing: 6) {
                    OOMKillSymbol()
                        .fill(ContainerPalette.color(names.firstIndex(of: name) ?? 0))
                        .frame(width: 7, height: 7)
                    Text(names.count > 1 ? "\(name) OOM-killed" : "OOM-killed")
                }
            }
        }
        .font(.caption)
        .padding(8)
        .fixedSize()
        .background(.regularMaterial, in: .rect(cornerRadius: 8))
        .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(.separator, lineWidth: 0.5) }
    }
}

/// An OOM kill's mark on the line where it stopped: a cross.
struct OOMKillSymbol: ChartSymbolShape {
    var perceptualUnitRect: CGRect { CGRect(x: 0, y: 0, width: 1, height: 1) }

    func path(in rect: CGRect) -> Path {
        var cross = Path()
        cross.move(to: CGPoint(x: rect.minX, y: rect.minY))
        cross.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        cross.move(to: CGPoint(x: rect.maxX, y: rect.minY))
        cross.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        return cross.strokedPath(
            StrokeStyle(lineWidth: max(1.5, rect.width * 0.25), lineCap: .round))
    }
}

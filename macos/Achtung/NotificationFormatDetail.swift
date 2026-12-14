import AchtungDomain
import SwiftUI

/// A format's fields; a missing one comes from the default.
struct FormatDetail: View {
    let format: NotificationFormat?
    let id: String
    let routes: [(index: Int, route: NotificationRoute)]
    @Binding var selection: NotificationsSelection?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(id).font(.largeTitle.bold())
            if let format {
                Grid(alignment: .leading, horizontalSpacing: 24, verticalSpacing: 8) {
                    field("Title", format.title)
                    field("Subject", format.subject?.joined(separator: " · "))
                    field("Summary", format.summary)
                    field("Text", format.text)
                    field(
                        "Facts",
                        format.facts?.map { "\($0.name): \($0.value)" }.joined(separator: "\n"))
                    field("Buttons", format.links?.joined(separator: ", "))
                    field("Labels", format.labels.map { $0 ? "unfold" : "hidden" })
                }
                Text("Fields shown as default come from the built-in format.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                Text(
                    "The built-in card: the alert's name, what it is about, its summary and "
                        + "description, why a container stopped, and buttons for its links."
                )
                .foregroundStyle(.secondary)
            }
            Divider()
            Text("Used by").font(.headline)
            if routes.isEmpty {
                Text("No route uses it.").foregroundStyle(.secondary)
            }
            ForEach(routes, id: \.index) { item in
                Button("\(item.index + 1). \(item.route.title)") {
                    selection = .route(item.index, item.route)
                }
                .buttonStyle(.link)
            }
        }
    }

    private func field(_ name: String, _ value: String?) -> some View {
        GridRow(alignment: .firstTextBaseline) {
            Text(name).foregroundStyle(.secondary)
            Text(value ?? "default")
                .font(value == nil ? .body : .body.monospaced())
                .foregroundStyle(value == nil ? .secondary : .primary)
                .textSelection(.enabled)
        }
    }
}

import AchtungDomain
import SwiftUI

/// The right side of the Notifications window: the selected destination, route or format,
/// or an overview. An invalid config file shows above it.
struct NotificationsDetail: View {
    let app: AppModel
    let model: NotificationsModel
    @Binding var selection: NotificationsSelection?

    var body: some View {
        VStack(spacing: 0) {
            if let error = model.config?.error {
                ConfigErrorBanner(error: error)
            }
            if let problem = model.problem, model.config != nil {
                Label(
                    "Couldn't refresh: \(problem.detail)", systemImage: "wifi.exclamationmark"
                )
                .font(.callout)
                .foregroundStyle(.secondary)
                .padding(8)
            }
            ScrollView {
                content
                    .frame(maxWidth: 720, alignment: .leading)
                    .padding(24)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    @ViewBuilder private var content: some View {
        if let config = model.config {
            switch selection {
            case .route(let index, let route) where selection?.exists(in: config) == true:
                RouteDetail(
                    app: app, index: index, route: route, activity: model.activity(ofRoute: index)
                )
                // A fresh one per route, so an error opening an alert stays with its route.
                .id(index)
            case .destination(let id):
                if let destination = config.destinations.first(where: { $0.id == id }) {
                    DestinationDetail(
                        destination: destination, health: model.health[id],
                        sends: model.check?.destinations[id], routes: model.routes(to: id),
                        selection: $selection)
                }
            case .format(let id):
                FormatDetail(
                    format: config.formats.first(where: { $0.id == id }), id: id,
                    routes: model.routes(using: id), selection: $selection)
            default:
                NotificationsOverview(config: config, check: model.check)
            }
        }
    }
}

/// The server couldn't use its config file: it keeps the last good routing.
struct ConfigErrorBanner: View {
    let error: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Label(
                "The notifications file is invalid. The server keeps using the last good routing.",
                systemImage: "exclamationmark.triangle.fill"
            )
            .font(.headline)
            Text(error)
                .font(.callout.monospaced())
                .textSelection(.enabled)
        }
        .foregroundStyle(.white)
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.red.gradient)
    }
}

/// With nothing selected: what the routing does in numbers, and where it is changed.
struct NotificationsOverview: View {
    let config: NotificationConfig
    let check: RoutingCheck?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Notifications")
                .font(.largeTitle.bold())
            Text(
                "Achtung posts a card to a Teams channel when an alert fires, and when it "
                    + "resolves, for the routes below. Each destination gets a card from the "
                    + "first route that matches."
            )
            .foregroundStyle(.secondary)
            Grid(alignment: .leading, horizontalSpacing: 24, verticalSpacing: 8) {
                GridRow {
                    Text("Routes").foregroundStyle(.secondary)
                    Text(
                        "\(config.routes.filter(\.enabled).count) on, "
                            + "\(config.routes.filter { !$0.enabled }.count) off")
                }
                GridRow {
                    Text("Destinations").foregroundStyle(.secondary)
                    Text(config.destinations.map(\.id).joined(separator: ", "))
                }
                if let check {
                    GridRow {
                        Text("Last 7 days").foregroundStyle(.secondary)
                        Text(
                            "\(check.firings) alerts fired, "
                                + "\(check.destinations.values.reduce(0, +)) cards would go out"
                                + (check.truncated ? " (only the newest were counted)" : ""))
                    }
                }
            }
            Divider()
            Label(changeHint, systemImage: "pencil.slash")
                .foregroundStyle(.secondary)
        }
    }

    private var changeHint: String {
        switch config.source {
        case .file:
            "Routes are read only here for now. Change them in the server's notifications "
                + "file (NOTIFICATIONS_FILE): the server applies a change within a minute or two."
        case .environment:
            "Routes are read only here. They come from the server's NOTIFICATIONS setting and "
                + "change with a restart; NOTIFICATIONS_FILE would apply changes without one."
        case .unconfigured:
            "The server has no routing: set NOTIFICATIONS_FILE to post alerts to Teams."
        }
    }
}

/// A destination: how it is doing, what it would get, and the routes to it.
struct DestinationDetail: View {
    let destination: NotificationDestination
    let health: DestinationHealth?
    let sends: Int?
    let routes: [(index: Int, route: NotificationRoute)]
    @Binding var selection: NotificationsSelection?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Circle()
                    .fill(health?.state.color ?? .secondary)
                    .frame(width: 12, height: 12)
                Text(destination.id)
                    .font(.largeTitle.bold())
            }
            Text(
                destination.kind == "teams-webhook"
                    ? "A Microsoft Teams channel (Workflows)" : destination.kind
            )
            .foregroundStyle(.secondary)
            if let health {
                DestinationHealthGrid(health: health, sends: sends)
            }
            Divider()
            Text("Routes to it").font(.headline)
            if routes.isEmpty {
                Text("No route sends here.").foregroundStyle(.secondary)
            }
            ForEach(routes, id: \.index) { item in
                Button {
                    selection = .route(item.index, item.route)
                } label: {
                    Label(
                        "\(item.index + 1). \(item.route.title)",
                        systemImage: "arrow.turn.down.right")
                }
                .buttonStyle(.link)
            }
        }
    }
}

struct DestinationHealthGrid: View {
    let health: DestinationHealth
    let sends: Int?

    var body: some View {
        Grid(alignment: .leading, horizontalSpacing: 24, verticalSpacing: 8) {
            GridRow {
                Text("State").foregroundStyle(.secondary)
                Text(health.state.label)
            }
            GridRow {
                Text("Latest card").foregroundStyle(.secondary)
                if let last = health.last {
                    Text(
                        "\(last.status.label), \(last.outcome ?? "no outcome"), "
                            + last.sentAt.formatted(.relative(presentation: .named)))
                } else {
                    Text("None yet")
                }
            }
            GridRow {
                Text("Last 24 hours").foregroundStyle(.secondary)
                Text("\(health.sent) sent, \(health.failed) failed, \(health.skipped) skipped")
            }
            GridRow {
                Text("Queued").foregroundStyle(.secondary)
                Text(health.pending == 0 ? "Nothing" : "\(health.pending) cards")
            }
            if health.retrying > 0 {
                GridRow {
                    Text("Retrying").foregroundStyle(.secondary)
                    Text(
                        "\(health.retrying) cards, the last attempt: "
                            + (health.retryOutcome ?? "failed"))
                }
            }
            if let heldUntil = health.heldUntil {
                GridRow {
                    Text("Held until").foregroundStyle(.secondary)
                    Text(heldUntil.formatted(date: .omitted, time: .standard))
                }
            }
            if let sends {
                GridRow {
                    Text("Last 7 days").foregroundStyle(.secondary)
                    Text("Its routes would have posted \(sends) firing cards")
                }
            }
        }
    }
}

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

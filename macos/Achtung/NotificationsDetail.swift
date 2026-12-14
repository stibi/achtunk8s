import AchtungDomain
import SwiftUI

/// The right side of the Notifications window: the selected destination, route, format or
/// version, a route being edited, or an overview. An invalid config file shows above it.
struct NotificationsDetail: View {
    let app: AppModel
    let model: NotificationsModel
    @Binding var selection: NotificationsSelection?
    @Binding var review: RoutingReviewRequest?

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
            case .draftRoute(let id):
                if let editor = model.editor {
                    RouteEditor(app: app, editor: editor, id: id, config: config)
                        .id(id)
                }
            case .version(let id):
                if let version = model.versions.first(where: { $0.id == id }) {
                    VersionDetail(model: model, version: version, review: $review)
                        .id(id)
                }
            case .destination(let id):
                if let destination = config.destinations.first(where: { $0.id == id }) {
                    DestinationDetail(
                        model: model, destination: destination, health: model.health[id],
                        sends: model.check?.destinations[id], routes: model.routes(to: id),
                        selection: $selection
                    )
                    .id(id)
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
            Label(
                changeHint,
                systemImage: config.editing.version == nil ? "pencil.slash" : "pencil"
            )
            .foregroundStyle(.secondary)
        }
    }

    private var changeHint: String {
        switch (config.source, config.editing) {
        case (_, .editable):
            "Edit the routes here: Edit in the toolbar. A save takes effect at once, and the "
                + "history keeps every version."
        case (.file, .readOnly(let reason)):
            "Routes are read only here. \(reason)"
        case (.environment, _):
            "Routes are read only here. They come from the server's NOTIFICATIONS setting and "
                + "change with a restart; NOTIFICATIONS_FILE would apply changes without one."
        case (.unconfigured, _):
            "The server has no routing: set NOTIFICATIONS_FILE to post alerts to Teams."
        }
    }
}

/// A destination: how it is doing, what it would get, the routes to it, and a test card.
struct DestinationDetail: View {
    let model: NotificationsModel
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
            TestCardButton(model: model, destination: destination.id)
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

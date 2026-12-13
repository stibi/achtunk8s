import AchtungAPI
import AchtungDomain
import SwiftUI

/// The Window menu's item for the Notification Routing window.
struct NotificationRoutingCommands: Commands {
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        CommandGroup(before: .windowList) {
            Button("Notification Routing") {
                openWindow(id: AchtungApp.notificationRoutingWindowID)
            }
            Divider()
        }
    }
}

/// What the Notifications window shows on the right.
enum NotificationsSelection: Hashable {
    case destination(String)
    /// The route with its place: a file that changed may put another route there.
    case route(Int, NotificationRoute)
    case format(String)

    /// False once the server's config no longer has it, e.g. after the file changed.
    func exists(in config: NotificationConfig) -> Bool {
        switch self {
        case .destination(let id): config.destinations.contains { $0.id == id }
        case .route(let index, let route):
            config.routes.indices.contains(index) && config.routes[index] == route
        case .format(let id): id == "default" || config.formats.contains { $0.id == id }
        }
    }
}

/// The Notification Routing window (ADR 0031): where the server posts alerts in Teams, how each
/// destination is doing, and what each route would have posted in the last 7 days. Read
/// only: the routes live in the server's config (NOTIFICATIONS_FILE).
struct NotificationsWindow: View {
    let app: AppModel

    var body: some View {
        if let inbox = app.inbox {
            // A new address starts afresh, for that server.
            NotificationsView(app: app, baseURL: inbox.baseURL).id(inbox.baseURL)
        } else {
            ContentUnavailableView(
                "No Server", systemImage: "link.badge.plus",
                description: Text("Set the server's address in Settings first."))
        }
    }
}

struct NotificationsView: View {
    let app: AppModel

    @State private var model: NotificationsModel
    @State private var selection: NotificationsSelection?

    init(app: AppModel, baseURL: URL) {
        self.app = app
        _model = State(initialValue: NotificationsModel(baseURL: baseURL))
    }

    var body: some View {
        NavigationSplitView {
            NotificationsSidebar(model: model, selection: $selection)
                .navigationSplitViewColumnWidth(min: 240, ideal: 290, max: 400)
        } detail: {
            NotificationsDetail(app: app, model: model, selection: $selection)
        }
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button {
                    Task { await model.reload() }
                } label: {
                    Label("Refresh", systemImage: "arrow.clockwise")
                }
                .shortcut(.refresh)
                .disabled(model.isLoading)
                .help("Read the routing and the destinations' health again")
            }
        }
        .navigationSubtitle(subtitle)
        .onChange(of: model.config) {
            if let config = model.config, selection?.exists(in: config) == false {
                selection = nil
            }
        }
        // Reread while the window is open; the task ends with the window.
        .task {
            while !Task.isCancelled {
                await model.reload()
                try? await Task.sleep(for: NotificationsModel.refreshInterval)
            }
        }
    }

    private var subtitle: String {
        switch model.config?.source {
        case .file: "From the server's notifications file"
        case .environment: "From the server's NOTIFICATIONS setting"
        case .unconfigured: "Not configured"
        case nil: ""
        }
    }
}

/// The destinations with their health, the routes in their order, and the formats.
struct NotificationsSidebar: View {
    let model: NotificationsModel
    @Binding var selection: NotificationsSelection?

    var body: some View {
        List(selection: $selection) {
            if let config = model.config {
                Section("Destinations") {
                    ForEach(config.destinations) { destination in
                        DestinationRow(
                            destination: destination, health: model.health[destination.id]
                        )
                        .tag(NotificationsSelection.destination(destination.id))
                    }
                }
                Section("Routes") {
                    ForEach(Array(config.routes.enumerated()), id: \.offset) { index, route in
                        RouteRow(
                            index: index, route: route, activity: model.activity(ofRoute: index)
                        )
                        .tag(NotificationsSelection.route(index, route))
                    }
                }
                Section("Formats") {
                    // A format named default replaces the built-in one.
                    if !config.formats.contains(where: { $0.id == "default" }) {
                        Text("default (built in)")
                            .tag(NotificationsSelection.format("default"))
                    }
                    ForEach(config.formats) { format in
                        Text(format.id)
                            .tag(NotificationsSelection.format(format.id))
                    }
                }
            }
        }
        .overlay {
            if model.config == nil {
                if let problem = model.problem {
                    ContentUnavailableView(
                        "Couldn't Load", systemImage: "exclamationmark.triangle",
                        description: Text(problem.detail))
                } else {
                    ProgressView()
                }
            }
        }
    }
}

struct DestinationRow: View {
    let destination: NotificationDestination
    let health: DestinationHealth?

    var body: some View {
        HStack(spacing: 8) {
            Circle()
                .fill(health?.state.color ?? .secondary)
                .frame(width: 8, height: 8)
                .accessibilityLabel(health?.state.label ?? "Unknown")
            VStack(alignment: .leading, spacing: 2) {
                Text(destination.id)
                if let health {
                    Text(health.shortStatus)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}

struct RouteRow: View {
    let index: Int
    let route: NotificationRoute
    let activity: RouteActivity?

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                Text("\(index + 1).")
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
                Text(route.title)
                    .lineLimit(1)
            }
            HStack(spacing: 4) {
                Image(systemName: "arrow.right")
                Text(route.destination)
                if !route.enabled {
                    Text("· off")
                } else if let activity {
                    Text("· \(activity.verdict)")
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .opacity(route.enabled ? 1 : 0.55)
    }
}

extension DestinationHealth.State {
    var color: Color {
        switch self {
        case .failing: .red
        case .retrying: .orange
        case .held: .yellow
        case .healthy: .green
        case .quiet: .secondary
        }
    }

    var label: String {
        switch self {
        case .failing: "Failing"
        case .retrying: "Retrying"
        case .held: "Held back"
        case .healthy: "Healthy"
        case .quiet: "Quiet"
        }
    }
}

extension DestinationHealth {
    /// One line for the sidebar, e.g. "Last card 3 min ago · HTTP 202".
    var shortStatus: String {
        if retrying > 0 {
            return "Retrying \(retrying) · \(retryOutcome ?? "failed")"
        }
        if let heldUntil {
            return "Held until \(heldUntil.formatted(date: .omitted, time: .shortened))"
        }
        guard let last else { return "No cards yet" }
        let when = last.sentAt.formatted(.relative(presentation: .named))
        return "Last card \(when) · \(last.outcome ?? last.status.label)"
    }
}

extension NotificationCard.Status {
    var label: String {
        switch self {
        case .sent: "sent"
        case .failed: "failed"
        case .skipped: "skipped"
        }
    }
}

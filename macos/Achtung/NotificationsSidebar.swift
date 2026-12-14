import AchtungDomain
import SwiftUI

/// The destinations with their health, the routes in their order, the formats and the
/// history. While editing, the routes are the draft's: dragged into order, switched on and
/// off, added, copied and removed.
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
                    if let editor = model.editor {
                        DraftRouteRows(
                            editor: editor, destinations: config.destinations,
                            selection: $selection)
                    } else {
                        RouteRows(model: model, routes: config.routes)
                    }
                }
                formats(config)
                if !model.versions.isEmpty {
                    Section("History") {
                        ForEach(model.versions) { version in
                            VersionRow(version: version)
                                .tag(NotificationsSelection.version(version.id))
                        }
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

    private func formats(_ config: NotificationConfig) -> some View {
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

/// The routes in use, in order, with what each would have posted.
struct RouteRows: View {
    let model: NotificationsModel
    let routes: [NotificationRoute]

    var body: some View {
        ForEach(Array(routes.enumerated()), id: \.offset) { index, route in
            RouteRow(index: index, route: route, activity: model.activity(ofRoute: index))
                .tag(NotificationsSelection.route(index, route))
        }
    }
}

/// The draft's routes: drag to reorder, a switch to turn one off, a menu to copy or remove.
struct DraftRouteRows: View {
    let editor: RoutingEditor
    let destinations: [NotificationDestination]
    @Binding var selection: NotificationsSelection?

    var body: some View {
        ForEach(Array(editor.draft.items.enumerated()), id: \.element.id) { index, item in
            DraftRouteRow(
                index: index, route: item.route, activity: editor.activity(of: item.id),
                enabled: Binding(
                    get: { editor.draft[item.id]?.enabled ?? false },
                    set: { editor.draft[item.id]?.enabled = $0 })
            )
            .tag(NotificationsSelection.draftRoute(item.id))
            .contextMenu {
                Button("Duplicate") {
                    if let copy = editor.draft.duplicate(item.id) {
                        selection = .draftRoute(copy)
                    }
                }
                Button("Delete", role: .destructive) {
                    editor.draft.remove(item.id)
                    if selection == .draftRoute(item.id) { selection = nil }
                }
            }
        }
        .onMove { editor.draft.move(fromOffsets: $0, toOffset: $1) }
        Button {
            if let first = destinations.first {
                selection = .draftRoute(editor.draft.add(destination: first.id))
            }
        } label: {
            Label("Add Route", systemImage: "plus")
        }
        .buttonStyle(.borderless)
        .disabled(destinations.isEmpty)
        .help("A new route, off until you set it up")
    }
}

struct DraftRouteRow: View {
    let index: Int
    let route: NotificationRoute
    let activity: RouteActivity?
    @Binding var enabled: Bool

    var body: some View {
        HStack {
            RouteRow(index: index, route: route, activity: activity)
            Spacer()
            Toggle("On", isOn: $enabled)
                .labelsHidden()
                .toggleStyle(.switch)
                .controlSize(.mini)
                .help(enabled ? "Turn the route off" : "Turn the route on")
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

/// A version in the history: when, and who.
struct VersionRow: View {
    let version: ConfigVersion

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(version.savedAt, format: .dateTime.day().month().hour().minute())
            Text(version.author)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}

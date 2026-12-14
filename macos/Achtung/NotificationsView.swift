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
    /// A route of the draft being edited.
    case draftRoute(UUID)
    /// A version in the history, by its id.
    case version(Int)

    /// False once the server's config no longer has it, e.g. after the file changed.
    func exists(in config: NotificationConfig) -> Bool {
        switch self {
        case .draftRoute, .version: true
        case .destination(let id): config.destinations.contains { $0.id == id }
        case .route(let index, let route):
            config.routes.indices.contains(index) && config.routes[index] == route
        case .format(let id): id == "default" || config.formats.contains { $0.id == id }
        }
    }
}

/// The Notification Routing window (ADR 0031): where the server posts alerts in Teams, how each
/// destination is doing, what each route would have posted in the last 7 days, and the
/// routing's history. With a server that can save it, the routes are edited here: as
/// sentences or as the YAML file, reviewed as a diff before the save.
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
    @State private var review: RoutingReviewRequest?
    @State private var editingYAML: YAMLEditRequest?
    @State private var confirmingDiscard = false
    /// The draft route last selected, by position, to select it again once saved.
    @State private var editedIndex: Int?

    init(app: AppModel, baseURL: URL) {
        self.app = app
        _model = State(initialValue: NotificationsModel(baseURL: baseURL))
    }

    var body: some View {
        NavigationSplitView {
            NotificationsSidebar(model: model, selection: $selection)
                .navigationSplitViewColumnWidth(min: 240, ideal: 290, max: 400)
        } detail: {
            NotificationsDetail(app: app, model: model, selection: $selection, review: $review)
        }
        .toolbar { toolbar }
        .sheet(item: $review) { request in
            RoutingReviewSheet(model: model, request: request)
        }
        .sheet(item: $editingYAML) { request in
            RoutingYAMLSheet(
                yaml: request.yaml, baseVersion: request.baseVersion, model: model,
                review: { reviewed in
                    editingYAML = nil
                    review = reviewed
                })
        }
        .confirmationDialog(
            "Discard your changes to the routes?", isPresented: $confirmingDiscard
        ) {
            Button("Discard Changes", role: .destructive) { stopEditing() }
        }
        .navigationSubtitle(subtitle)
        .addsRequestedRoutes(
            app: app, model: model, selection: $selection,
            isBusy: review != nil || editingYAML != nil || confirmingDiscard
        )
        // Where the selected draft route is now, through reorders, for after a save.
        .onChange(of: draftIndex) { if let draftIndex { editedIndex = draftIndex } }
        .onChange(of: model.editor == nil) { selectSavedRoute() }
        .onChange(of: model.config) {
            selectSavedRoute()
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

    @ToolbarContentBuilder private var toolbar: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            if let editor = model.editor {
                Button("Discard") {
                    if editor.draft.isChanged { confirmingDiscard = true } else { stopEditing() }
                }
                .help("Stop editing without saving")
                Button("Review & Save…") {
                    review = RoutingReviewRequest(
                        change: editor.change, baseVersion: editor.draft.baseVersion,
                        title: "Save the routes")
                }
                .disabled(!editor.draft.isChanged)
                .help("See the changes to the file and to what each destination gets")
            } else {
                Menu {
                    Button("Edit as YAML…") {
                        // The file and its version as they are now: a save over a newer
                        // version must fail as a conflict.
                        if let config = model.config, let version = config.editing.version {
                            editingYAML = YAMLEditRequest(
                                yaml: config.yaml ?? "", baseVersion: version)
                        }
                    }
                } label: {
                    Label("Edit", systemImage: "pencil")
                } primaryAction: {
                    startEditing()
                }
                .disabled(model.config?.editing.version == nil)
                .help(editHelp)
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
    }

    private var editHelp: String {
        switch model.config?.editing {
        case .editable: "Edit the routes, or the file as YAML"
        case .readOnly(let reason): reason
        case nil: "Edit the routes"
        }
    }

    /// Edits a copy; the selected route stays selected, as the draft's.
    private func startEditing() {
        model.startEditing()
        if case .route(let index, _) = selection, let editor = model.editor,
            editor.draft.items.indices.contains(index)
        {
            selection = .draftRoute(editor.draft.items[index].id)
        }
    }

    private var draftIndex: Int? {
        guard case .draftRoute(let id) = selection else { return nil }
        return model.editor?.draft.index(of: id)
    }

    /// Saved: the route that was being edited, as the server now has it.
    private func selectSavedRoute() {
        guard model.editor == nil, case .draftRoute = selection, let config = model.config
        else { return }
        selection = editedIndex.flatMap { index in
            config.routes.indices.contains(index) ? .route(index, config.routes[index]) : nil
        }
    }

    private func stopEditing() {
        if case .draftRoute(let id) = selection, let editor = model.editor,
            let index = editor.draft.index(of: id), let config = model.config,
            config.routes.indices.contains(index)
        {
            selection = .route(index, config.routes[index])
        } else if case .draftRoute = selection {
            selection = nil
        }
        model.stopEditing()
    }

    private var subtitle: String {
        if model.editor != nil { return "Editing: nothing changes until you save" }
        return switch model.config?.source {
        case .file: "From the server's notifications file"
        case .environment: "From the server's NOTIFICATIONS setting"
        case .unconfigured: "Not configured"
        case nil: ""
        }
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

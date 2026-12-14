import AchtungDomain
import SwiftUI

/// "Send Alerts Like This to…" (ADR 0031): opens the Notification Routing window on a new
/// route for alerts like this one, from its instance, channel and alertname. Nothing is
/// saved until the review.
struct RouteAlertsLikeAction {
    let run: (Occurrence) -> Void

    func callAsFunction(_ occurrence: Occurrence) {
        run(occurrence)
    }
}

extension EnvironmentValues {
    /// Nil where no route can be written from here, e.g. in a preview.
    @Entry var routeAlertsLike: RouteAlertsLikeAction?
}

/// An alert the Notification Routing window adds a route for, once it has the routing.
struct RouteRequest: Identifiable {
    let id = UUID()
    let occurrence: Occurrence
    /// The server the alert came from: another server's routing never gets the route.
    let server: URL
}

extension View {
    /// Lets the views inside send alerts like one to the Notification Routing window.
    func routesAlertsLike(through app: AppModel) -> some View {
        modifier(RouteAlertsLikeProvider(app: app))
    }
}

private struct RouteAlertsLikeProvider: ViewModifier {
    let app: AppModel
    @Environment(\.openWindow) private var openWindow

    func body(content: Content) -> some View {
        content.environment(
            \.routeAlertsLike,
            RouteAlertsLikeAction { occurrence in
                guard let server = app.inbox?.baseURL else { return }
                app.routeRequest = RouteRequest(occurrence: occurrence, server: server)
                openWindow(id: AchtungApp.notificationRoutingWindowID)
            })
    }
}

/// The item in an alert row's context menu.
struct RouteAlertsLikeButton: View {
    let occurrence: Occurrence
    @Environment(\.routeAlertsLike) private var routeAlertsLike

    var body: some View {
        if let routeAlertsLike {
            Button("Send Alerts Like This to…", systemImage: "arrow.turn.up.right") {
                routeAlertsLike(occurrence)
            }
        }
    }
}

extension View {
    /// Adds the route `app` asks for to the draft, starting one, and selects it; says why
    /// when the routing can't be edited.
    func addsRequestedRoutes(
        app: AppModel, model: NotificationsModel, selection: Binding<NotificationsSelection?>,
        isBusy: Bool
    ) -> some View {
        modifier(
            RequestedRouteAdder(app: app, model: model, selection: selection, isBusy: isBusy))
    }
}

private struct RequestedRouteAdder: ViewModifier {
    let app: AppModel
    let model: NotificationsModel
    @Binding var selection: NotificationsSelection?
    /// A sheet is open: the route waits until it closes.
    let isBusy: Bool

    @State private var problem: String?

    func body(content: Content) -> some View {
        content
            .onChange(of: app.routeRequest?.id, initial: true) { add() }
            .onChange(of: model.config) { add() }
            .onChange(of: model.problem == nil) { add() }
            .onChange(of: isBusy) { add() }
            // Closed with it still waiting: it doesn't come back the next time it opens.
            .onDisappear { app.routeRequest = nil }
            .alert(
                "Can't Add a Route",
                isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } }),
                actions: { Button("OK") { problem = nil } },
                message: { Text(problem ?? "") })
    }

    /// Each request is used up once the window can answer it: added, or said why not.
    private func add() {
        guard let request = app.routeRequest, !isBusy else { return }
        guard request.server == app.inbox?.baseURL else {
            app.routeRequest = nil
            return
        }
        guard let config = model.config else {
            if let failure = model.problem {
                app.routeRequest = nil
                problem = "Couldn't read the routing: \(failure.detail)"
            }
            return
        }
        app.routeRequest = nil
        if case .readOnly(let reason) = config.editing {
            problem = reason
            return
        }
        guard let destination = config.destinations.first?.id else {
            problem = "The routing has no destinations to send to."
            return
        }
        model.startEditing()
        guard let editor = model.editor else { return }
        let id = editor.draft.add(like: request.occurrence, destination: destination)
        selection = .draftRoute(id)
    }
}

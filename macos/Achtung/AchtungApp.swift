import AppKit
import SwiftUI

@main
struct AchtungApp: App {
    static let mainWindowID = "main"
    /// Where alerts are posted in chat (ADR 0031).
    static let notificationRoutingWindowID = "notification-routing"

    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @AppStorage(ServerSetting.key) private var serverAddress = ServerSetting.defaultAddress
    /// The connection to the server, with or without a window (ADR 0013).
    @State private var app: AppModel
    /// In-app updates (ADR 0021).
    @State private var updates: UpdateController

    init() {
        let app = AppModel()
        app.connect(
            to: ServerSetting.url(
                from: UserDefaults.standard.string(forKey: ServerSetting.key)
                    ?? ServerSetting.defaultAddress))
        _app = State(initialValue: app)
        let updates = UpdateController()
        updates.start { [weak app] in app?.showWindow() }
        _updates = State(initialValue: updates)
    }

    var body: some Scene {
        // One window: notifications and the menu bar bring it back rather than opening more.
        Window("Achtung", id: Self.mainWindowID) {
            Group {
                if let inbox = app.inbox, case .needed(let reason) = app.signIn {
                    SignInView(app: app, baseURL: inbox.baseURL, reason: reason)
                } else if let inbox = app.inbox {
                    // A new address starts a fresh inbox for that server.
                    InboxView(model: inbox) { app.viewing($0, on: inbox.baseURL) }
                        .id(ObjectIdentifier(inbox))
                } else {
                    ContentUnavailableView {
                        Label("Invalid server address", systemImage: "link.badge.plus")
                    } description: {
                        Text(serverAddress)
                    } actions: {
                        SettingsLink {
                            Text("Change Server…")
                        }
                    }
                }
            }
            .frame(minWidth: 900, minHeight: 500)
            .modifier(UpdateToolbar(model: updates.model))
            .shortcutsHelp()
            .routesAlertsLike(through: app)
            .environment(updates)
        }
        .onChange(of: serverAddress) {
            app.connect(to: ServerSetting.url(from: serverAddress))
        }
        .commands {
            UpdateCommands(updates: updates)
            CommandPaletteCommands()
            ShortcutsHelpCommands()
            NotificationRoutingCommands()
        }
        Window("Notification Routing", id: Self.notificationRoutingWindowID) {
            NotificationsWindow(app: app)
                .frame(minWidth: 760, minHeight: 440)
        }
        .defaultSize(width: 1000, height: 640)
        Settings {
            SettingsView(app: app)
                .environment(updates)
        }
        MenuBarExtra {
            MenuBarMenu(app: app)
                .environment(updates)
        } label: {
            MenuBarLabel(app: app)
        }
    }
}

/// Closing the last window leaves Achtung running in the menu bar, refreshing and
/// notifying (ADR 0013).
final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        false
    }
}

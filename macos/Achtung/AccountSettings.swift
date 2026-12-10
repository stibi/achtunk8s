import AchtungAPI
import AchtungDomain
import SwiftUI

/// Settings' Account tab (ADR 0028): who this Mac is signed in as, the person's devices,
/// signing out, and invite codes for someone new or another device.
struct AccountSettings: View {
    let app: AppModel

    var body: some View {
        Group {
            switch app.signIn {
            case .unknown:
                ProgressView()
            case .notOffered:
                Text("This server has no sign-in yet: everyone who reaches it uses it as one.")
                    .foregroundStyle(.secondary)
            case .optional:
                VStack(alignment: .leading, spacing: 10) {
                    Text("Not signed in")
                        .font(.headline)
                    Text(
                        "The server lets this Mac in without signing in for now. Sign in so your "
                            + "name shows next to what you do, and your reminders are your own."
                    )
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    SignInForm(app: app)
                }
            case .needed:
                VStack(alignment: .leading, spacing: 10) {
                    Text("Sign in to use this server")
                        .font(.headline)
                    SignInForm(app: app)
                }
            case .signedIn(let account):
                if let inbox = app.inbox {
                    SignedInSettings(app: app, server: inbox.server, account: account)
                }
            }
        }
        .padding(20)
        .frame(width: 480)
    }
}

private struct SignedInSettings: View {
    let app: AppModel
    let server: AchtungServer
    let account: SignedInAs

    @State private var devices: [Device]?
    @State private var invitation: (kind: Invitation.Kind, invitation: Invitation)?
    @State private var problem: ServerError?

    var body: some View {
        Form {
            LabeledContent("Name", value: account.person.name)
            LabeledContent("This Mac", value: account.device.name)
            Section("Your devices") {
                if let devices {
                    ForEach(devices) { device in
                        deviceRow(device)
                    }
                } else {
                    ProgressView().controlSize(.small)
                }
            }
            Section("Invite") {
                HStack {
                    Button("Invite Someone…") { invite(.person) }
                    Button("Add a Device…") { invite(.device) }
                }
                if let invitation {
                    invitationView(invitation.kind, invitation.invitation)
                }
            }
            if let problem {
                Text(problem.detail)
                    .foregroundStyle(.red)
            }
            HStack {
                Spacer()
                Button("Sign Out of This Mac") {
                    Task { await app.signOut() }
                }
            }
        }
        .formStyle(.grouped)
        // The Settings window takes its height from the tab; a grouped form would collapse.
        .frame(minHeight: 600)
        .task { await loadDevices() }
    }

    private func deviceRow(_ device: Device) -> some View {
        HStack {
            VStack(alignment: .leading) {
                Text(device.id == account.device.id ? "\(device.name) (this Mac)" : device.name)
                let since = device.createdAt.formatted(date: .abbreviated, time: .omitted)
                let used = device.lastUsedAt.formatted(.relative(presentation: .named))
                Text("Signed in \(since), last used \(used)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            if device.id != account.device.id {
                Button("Revoke") { revoke(device) }
                    .help("Signs this device out: its sign-in stops working at once")
            }
        }
    }

    private func invitationView(_ kind: Invitation.Kind, _ invitation: Invitation) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(invitation.code)
                    .font(.title3.monospaced())
                    .textSelection(.enabled)
                Button("Copy") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(invitation.code, forType: .string)
                }
            }
            let until = invitation.expiresAt.formatted(date: .abbreviated, time: .shortened)
            let forWhom =
                kind == .person
                ? "For someone new: they enter it on Achtung's sign-in screen."
                : "For another device of yours: enter it there to sign in as you."
            Text("\(forWhom) Valid once, until \(until).")
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private func loadDevices() async {
        do throws(ServerError) {
            devices = try await server.devices()
        } catch {
            problem = error
        }
    }

    private func revoke(_ device: Device) {
        Task {
            do throws(ServerError) {
                devices = try await server.revoke(deviceID: device.id)
                problem = nil
            } catch {
                problem = error
            }
        }
    }

    private func invite(_ kind: Invitation.Kind) {
        Task {
            do throws(ServerError) {
                invitation = (kind, try await server.invite(kind))
                problem = nil
            } catch {
                problem = error
            }
        }
    }
}

import AchtungAPI
import AchtungDomain
import SwiftUI

/// Enrols this Mac with an invite code (ADR 0028): the code and the name to show next to
/// what the person does, prefilled with the macOS account's name, which proves nothing.
struct SignInForm: View {
    let app: AppModel

    @State private var code = ""
    @State private var name = NSFullUserName()
    @State private var problem: ServerError?
    @State private var signingIn = false

    var body: some View {
        Form {
            TextField("Invite code", text: $code, prompt: Text("XXXX-XXXX-XXXX-XXXX"))
                .onSubmit(submit)
            TextField("Your name", text: $name)
                .onSubmit(submit)
            Text(
                "The name others see next to what you do. A code for another of your devices "
                    + "keeps the name you have."
            )
            .font(.caption)
            .foregroundStyle(.secondary)
            if let problem {
                Text(problem.detail)
                    .font(.callout)
                    .foregroundStyle(.red)
            }
            HStack {
                Spacer()
                if signingIn {
                    ProgressView().controlSize(.small)
                }
                Button("Sign In", action: submit)
                    .keyboardShortcut(.defaultAction)
                    .disabled(!canSubmit)
            }
        }
    }

    private var canSubmit: Bool {
        !signingIn && InviteCode.isComplete(code)
            && !name.trimmingCharacters(in: .whitespaces).isEmpty
    }

    private func submit() {
        guard canSubmit else { return }
        signingIn = true
        problem = nil
        Task {
            do throws(ServerError) {
                try await app.signIn(code: code, name: name)
            } catch {
                problem = error
            }
            signingIn = false
        }
    }
}

/// In the main window while the server needs this Mac signed in: the inbox, the polling
/// and the change stream wait until then.
struct SignInView: View {
    let app: AppModel
    let baseURL: URL
    let reason: SignInState.Reason

    var body: some View {
        VStack(spacing: 18) {
            Image(
                systemName: reason == .signedOut
                    ? "person.crop.circle.badge.xmark" : "person.crop.circle"
            )
            .font(.system(size: 44))
            .foregroundStyle(.secondary)
            VStack(spacing: 6) {
                Text(reason == .signedOut ? "This Mac was signed out" : "Sign in to Achtung")
                    .font(.title2.weight(.semibold))
                Text(baseURL.absoluteString)
                    .foregroundStyle(.secondary)
                Text(explanation)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 420)
            }
            SignInForm(app: app)
                .frame(width: 380)
            SettingsLink {
                Text("Change Server…")
            }
            .buttonStyle(.link)
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var explanation: String {
        let howToGetACode =
            "Ask someone who is signed in for an invite code (Settings › Account), or make the "
            + "first one on the server: node src/admin.ts invite."
        return switch reason {
        case .firstTime: "This server needs you to sign in. \(howToGetACode)"
        case .signedOut:
            "The server no longer accepts this Mac's sign-in: it was signed out from another "
                + "device or on the server. \(howToGetACode)"
        }
    }
}

import AchtungAPI
import AchtungDomain
import AppKit

// Signing in to the server (ADR 0028). The token lives in `TokenStore`; every request of
// the inbox, Home and Settings sends it. A 401 anywhere shows the sign-in screen and
// stops the polling and the change stream until the person signs in again.
extension AppModel {
    /// Asks the server where this Mac stands: no sign-in, optional, or signed in as whom.
    func checkAccount(of inbox: InboxModel) async {
        do throws(ServerError) {
            let account = try await inbox.server.account()
            guard inbox === self.inbox else { return }
            signIn = .from(account)
        } catch .signedOut {
            refused(inbox)
        } catch {
            // Unreachable or odd: the inbox shows that, and the next good refresh asks again.
            print("Achtung couldn't ask the server about signing in: \(error)")
        }
    }

    /// The server refused this Mac: the sign-in screen, and quiet until then.
    func refused(_ inbox: InboxModel) {
        guard inbox === self.inbox, !signIn.needsSignIn else { return }
        signIn = .refused(hadToken: TokenStore.shared.token(for: inbox.baseURL) != nil)
        changeStream?.stop()
        changeStream = nil
        refreshing?.cancel()
        refreshing = nil
    }

    /// Enrols this Mac with an invite code and connects again with its token. Throws the
    /// server's reason, e.g. a code that was used.
    func signIn(code: String, name: String) async throws(ServerError) {
        guard let inbox else { return }
        let url = inbox.baseURL
        let deviceName = Host.current().localizedName ?? "Mac"
        let (token, signedIn) = try await inbox.server.enrol(
            code: code, name: name, deviceName: deviceName)
        TokenStore.shared.set(token, for: url)
        connect(to: url, again: true)
        signIn = .signedIn(signedIn)
    }

    /// Signs this Mac out: the server forgets its token (if it can be reached), and so
    /// does the Mac.
    func signOut() async {
        guard let inbox, case .signedIn(let account) = signIn else { return }
        let url = inbox.baseURL
        _ = try? await inbox.server.revoke(deviceID: account.device.id)
        TokenStore.shared.set(nil, for: url)
        connect(to: url, again: true)
    }
}

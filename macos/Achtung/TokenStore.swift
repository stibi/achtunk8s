import AchtungAPI
import Foundation
import Synchronization

/// This Mac's device tokens (ADR 0028), one per server, in a file only the user can read:
/// `~/Library/Application Support/Achtung/tokens.json`, mode 0600.
///
/// Not the Keychain: the app is ad-hoc signed (ADR 0021), so it can't use the
/// data-protection Keychain (that needs a team's entitlement), and a login-Keychain item
/// is tied to the exact build, so every update would ask for the user's password. With a
/// Developer ID, this moves to the Keychain.
final class TokenStore: Sendable {
    static let shared = TokenStore(
        file: URL.applicationSupportDirectory.appending(path: "Achtung/tokens.json"))

    private let file: URL
    /// Read once, then kept: every request asks for its token.
    private let tokens: Mutex<[String: String]?> = Mutex(nil)

    init(file: URL) {
        self.file = file
    }

    /// The token for the server at `url`, if this Mac is signed in there.
    func token(for url: URL) -> String? {
        tokens.withLock { tokens in
            if tokens == nil {
                tokens = load()
            }
            return tokens?[url.absoluteString]
        }
    }

    /// Keeps `token` for the server at `url`, or forgets it with nil.
    func set(_ token: String?, for url: URL) {
        tokens.withLock { tokens in
            var updated = tokens ?? load()
            updated[url.absoluteString] = token
            save(updated)
            tokens = updated
        }
    }

    private func load() -> [String: String] {
        guard let data = try? Data(contentsOf: file) else { return [:] }
        return (try? JSONDecoder().decode([String: String].self, from: data)) ?? [:]
    }

    private func save(_ tokens: [String: String]) {
        do {
            let directory = file.deletingLastPathComponent()
            try FileManager.default.createDirectory(
                at: directory, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            let data = try JSONEncoder().encode(tokens)
            // Created readable by the user only, before anything is written to it.
            if !FileManager.default.fileExists(atPath: file.path) {
                FileManager.default.createFile(
                    atPath: file.path, contents: nil, attributes: [.posixPermissions: 0o600])
            }
            // In place, not atomically: an atomic write renames a new file over this one,
            // with the default mode.
            try data.write(to: file)
            try FileManager.default.setAttributes(
                [.posixPermissions: 0o600], ofItemAtPath: file.path)
        } catch {
            // The token is still kept in memory: this launch stays signed in.
            print("Achtung couldn't save its sign-in: \(error.localizedDescription)")
        }
    }
}

extension AchtungServer {
    /// The server at `url`, sending this Mac's token for it, if any (ADR 0028).
    static func signedIn(at url: URL) -> AchtungServer {
        AchtungServer(baseURL: url) { TokenStore.shared.token(for: url) }
    }
}

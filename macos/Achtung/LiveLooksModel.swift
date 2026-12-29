import AchtungDomain
import Foundation

/// What the user has had in front of them (`LiveLooks`), for when resolved alerts leave
/// Live. Kept on this Mac per server, like the read state, but apart from it: a look never
/// marks anything read.
@Observable @MainActor
final class LiveLooksModel {
    private(set) var looks: LiveLooks
    private let defaults: UserDefaults
    private let key: String

    init(baseURL: URL, defaults: UserDefaults) {
        self.defaults = defaults
        key = "liveLooks \(baseURL.absoluteString)"
        // In an older format it starts over: what resolved then stays until looked at.
        looks =
            defaults.data(forKey: key).flatMap {
                try? JSONDecoder().decode(LiveLooks.self, from: $0)
            } ?? LiveLooks()
    }

    /// The user has these in front of them now, or marked them read.
    func look(at occurrences: [Occurrence]) {
        var looked = looks
        for occurrence in occurrences {
            looked.look(at: occurrence, now: .now)
        }
        save(looked)
    }

    /// Lets go of what is no longer loaded, so it doesn't grow without bound.
    func forget(allBut loaded: [Occurrence]) {
        var kept = looks
        kept.forget(allBut: Set(loaded.map(\.id)))
        save(kept)
    }

    private func save(_ changed: LiveLooks) {
        guard changed != looks else { return }
        looks = changed
        do {
            defaults.set(try JSONEncoder().encode(changed), forKey: key)
        } catch {
            preconditionFailure("LiveLooks is plain data and always encodes: \(error)")
        }
    }
}

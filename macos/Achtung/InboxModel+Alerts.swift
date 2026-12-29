import AchtungAPI
import AchtungDomain
import Foundation

/// What a notification or the menu bar asks the window to show.
enum OpenRequest: Equatable {
    /// The alert, selected in its channel.
    case occurrence(Occurrence)
    case list(OccurrenceScope)
}

extension InboxModel {
    /// Every channel's occurrences as the feed has loaded them, newest change first.
    var feed: [Occurrence] { lists[.allChannels]?.occurrences ?? [] }

    /// Whether the feed holds everything that can be unread: it reaches back to the baseline,
    /// not stopped at the cap or by Live's own paging.
    var isFeedComplete: Bool {
        guard hasOlder(in: .allChannels) else { return true }
        guard let oldest = feed.last?.lastEventAt, let baseline = readState.baseline else {
            return false
        }
        return oldest <= baseline
    }

    /// Firing critical alerts nobody has read on this Mac and no silence mutes, newest
    /// change first: the menu bar's count and list.
    var unreadCritical: [Occurrence] {
        let now = Date.now
        return feed.filter {
            $0.alert.isFiring && $0.alert.severity == .critical && !readState.isRead($0)
                && !$0.isSilenced(at: now)
        }
    }

    /// Silences the occurrence's alert in Alertmanager for `duration` from now (ADR 0008),
    /// or changes its own silence to end then (ADR 0015), and shows the result in every list
    /// that holds it. Returns why it failed; this doesn't touch `problem`, which is about
    /// refreshing.
    func silence(_ occurrence: Occurrence, for duration: SilenceDuration) async -> ServerError? {
        do throws(ServerError) {
            replace(try await server.silence(occurrenceID: occurrence.id, for: duration))
            return nil
        } catch {
            return error
        }
    }

    /// Ends the alert's own silences (ADR 0015) and shows the result everywhere.
    func unsilence(_ occurrence: Occurrence) async -> UnsilenceOutcome {
        do throws(ServerError) {
            let unsilenced = try await server.unsilence(occurrenceID: occurrence.id)
            replace(unsilenced)
            return unsilenced.silenceEnd(at: .now).map { .stillSilenced(until: $0) } ?? .ended
        } catch {
            return .failed(error)
        }
    }

    /// Sets the occurrence's reminder for `date`, replacing one it has (ADR 0025), and marks
    /// it read: it can wait until then, when the server makes it unread again for this
    /// person (ADR 0028).
    /// Returns the occurrence with its reminder.
    func remind(_ occurrence: Occurrence, at date: Date) async -> Result<Occurrence, ServerError> {
        do throws(ServerError) {
            let reminded = try await server.remind(occurrenceID: occurrence.id, at: date)
            replace(reminded)
            markRead(occurrence)
            return .success(reminded)
        } catch {
            return .failure(error)
        }
    }

    /// Cancels the occurrence's pending reminder, and returns the occurrence without it.
    func cancelReminder(_ occurrence: Occurrence) async -> Result<Occurrence, ServerError> {
        do throws(ServerError) {
            let cancelled = try await server.cancelReminder(occurrenceID: occurrence.id)
            replace(cancelled)
            return .success(cancelled)
        } catch {
            return .failure(error)
        }
    }

    /// The occurrence as loaded, else as the server has it now.
    func occurrence(withID id: Int) async throws(ServerError) -> Occurrence {
        for list in lists.values {
            if let found = list.occurrences.first(where: { $0.id == id }) {
                return found
            }
        }
        return try await server.occurrence(id: id).occurrence
    }

    /// A Live card: every occurrence folded into it.
    func markRead(_ alert: LiveAlert) {
        for occurrence in alert.occurrences {
            markRead(occurrence)
        }
    }

    /// Marks the occurrences with these ids read, where the feed has them unread; any it
    /// doesn't have are older than the read baseline, so read already.
    func markRead(ids: Set<Int>) {
        for occurrence in unread(ids: ids) {
            markRead(occurrence)
        }
    }

    /// The searches with a list loaded.
    var searchScopes: [OccurrenceScope] {
        lists.keys.filter { if case .search = $0 { true } else { false } }
    }

    /// What a list shows, nil until its first page arrives: with read alerts hidden, the
    /// unread ones and `kept`, the occurrence the user has open (`ReadState.shown`).
    /// `revealing` is one opened from Home, which neither the list's loaded pages nor the
    /// feed may hold, e.g. an alert firing for days.
    func shownOccurrences(
        in scope: OccurrenceScope, keeping kept: Int?, revealing: Occurrence? = nil
    ) -> [Occurrence]? {
        guard let own = lists[scope]?.occurrences else { return nil }
        let feed = (lists[.allChannels]?.occurrences ?? []) + (revealing.map { [$0] } ?? [])
        return readState.shown(own: own, feed: feed, in: scope, keeping: kept)
    }

    /// Whether anything in `scope` is unread, as the list shows it with read alerts hidden.
    func hasUnread(in scope: OccurrenceScope) -> Bool {
        !readState.unread(
            own: lists[scope]?.occurrences ?? [], feed: lists[.allChannels]?.occurrences ?? [],
            in: scope
        ).isEmpty
    }

    /// Forgets the lists of searches other than `kept`, once they're no longer shown.
    func forgetSearches(except kept: OccurrenceSearch? = nil) {
        for scope in searchScopes where scope != kept.map({ .search($0) }) {
            forget(scope)
        }
    }

    /// Those of these occurrences the feed has unread.
    func unread(ids: Set<Int>) -> [Occurrence] {
        feed.filter { ids.contains($0.id) && !readState.isRead($0) }
    }
}

/// What ending an alert's silence came to.
enum UnsilenceOutcome: Equatable {
    case ended
    /// Its own silence ended, but a broader one still mutes it until then.
    case stillSilenced(until: Date)
    case failed(ServerError)
}

import AchtungDomain
import SwiftUI

/// The rows of a list of occurrences, for a `List` to hold: what changed since the user last
/// left the app, a "new" divider, the rest, and at the end a row that loads the next older
/// page when it appears. Live's rows are alerts (`LiveRows`).
struct OccurrenceStream<Row: View>: View {
    let occurrences: [Occurrence]
    let readState: ReadState
    let hasOlder: Bool
    /// The last successful refresh; a failed page load retries after the next one.
    let lastUpdated: Date?
    let loadOlder: () async -> Void
    @ViewBuilder let row: (Occurrence) -> Row

    var body: some View {
        let order = readState.newFirst(occurrences)
        ForEach(order.new, content: row)
        if let seenUntil = readState.seenUntil, !order.new.isEmpty {
            NewDivider(seenUntil: seenUntil)
        }
        ForEach(order.earlier, content: row)
        if hasOlder {
            OlderPagesRow(
                loaded: occurrences.count, lastUpdated: lastUpdated, loadOlder: loadOlder)
        }
    }
}

/// The last row of a list with older pages, which loads the next one when it appears, and
/// again once that has arrived or, after a failed load, the next refresh has.
struct OlderPagesRow: View {
    let loaded: Int
    let lastUpdated: Date?
    let loadOlder: () async -> Void

    var body: some View {
        ProgressView()
            .frame(maxWidth: .infinity)
            .task(id: [loaded, lastUpdated] as [AnyHashable?]) {
                await loadOlder()
            }
    }
}

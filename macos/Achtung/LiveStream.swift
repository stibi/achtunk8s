import AchtungDomain
import SwiftUI

/// Live's cards (`LiveCard`), one per alert: the firing ones, then the resolved ones, dimmed,
/// until they leave (`LiveArrangement`), each most recently changed first. Of the firing ones,
/// what changed since the user last left the app sits above a "new" divider. Scrolling to the
/// end loads older pages.
///
/// Cards are collapsed. Expanding one (a click, Return or Space, or a timeline marker)
/// marks it read, every occurrence folded into it, makes it `kept`, and collapses the one
/// expanded before: at most one is. With read alerts hidden, the stream holds only cards
/// with something unread (a new occurrence, a resend), and the expanded card until another
/// is, so clicking down the stream clears it. The expanded card
/// holds still on screen while what's above it changes: a card collapsing or leaving, a new
/// alert arriving. ↑ and ↓ move the keyboard between cards. A successful silence from the
/// expanded card collapses it, as the user is done with it. Esc, or choosing Live again,
/// goes back to the latest (`showLatest`).
struct LiveStream: View {
    /// A click on a timeline marker, numbered so that each one counts, even on the same
    /// card.
    struct TimelineClick: Equatable {
        let occurrence: Occurrence
        let number: Int
    }

    static let padding: CGFloat = 24
    /// The stream's content, where cards measure where they are.
    nonisolated private static let content = "content"

    let alerts: [LiveAlert]
    let readState: ReadState
    let hasOlder: Bool
    /// The last successful refresh; a failed page load retries after the next one.
    let lastUpdated: Date?
    let loadOlder: () async -> Void
    @Binding var hidesRead: Bool
    /// The expanded card, the one the user last opened. It stays in the stream once read,
    /// until another one takes its place, the user collapses it or marks all read.
    @Binding var kept: AlertIdentity?
    let markRead: (LiveAlert) -> Void
    let looks: LiveLooks
    let look: ([LiveAlert]) -> Void
    let silence: SilenceActions
    /// Collapsed cards show their times (`LiveCard.timesWidth`).
    let showsTimes: Bool
    let timelineClick: TimelineClick?
    /// Counts requests to go back to the latest (`showLatest`): Live chosen or opened again
    /// while it's shown.
    let latestRequest: Int

    /// The card a timeline marker was clicked for, highlighted for a moment, and the
    /// marker's occurrence in the card's history when it isn't the latest.
    @State var highlighted: AlertIdentity?
    @State private var highlightedOccurrence: Int?
    /// Counts clicks, so each one restarts the highlight's two seconds, even on the same
    /// card.
    @State private var highlightRequest = 0
    /// The card to scroll to the top once the update that expands it is laid out: one
    /// shown from the timeline or opened from the keyboard.
    @State private var revealed: AlertIdentity?
    @State private var revealRequest = 0
    /// The card ↑ and ↓ moved to; nil after a click, so they go on from the expanded one.
    @State var keyboardCard: AlertIdentity?
    /// The stream takes the keyboard when a card opens, also from the timeline, so ↑, ↓
    /// and Esc work from there.
    @FocusState private var hasFocus: Bool
    /// Room above the stream for a card that left above the expanded one, when the stream
    /// can't scroll back as far as it was tall: the expanded card opens where it was, then
    /// the room eases away (`moved`).
    @State private var topSlack: CGFloat = 0
    @State var position = ScrollPosition()
    @State private var anchor = ExpandedCardAnchor()
    @State var attention = LiveAttention()
    @AppStorage(LiveSetting.resolvedKey) var resolvedAlerts = ResolvedInLive.hideAfterGracePeriod
    @Environment(\.controlActiveState) var windowState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var animation: Animation? {
        reduceMotion ? nil : .default
    }

    var body: some View {
        let arrangement = arrangement
        Group {
            if arrangement.alerts.isEmpty && hidesRead {
                CaughtUpView(coffeeBreak: true, leftUnread: arrangement.left) { hidesRead = false }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollViewReader { proxy in
                    scrolling(proxy, arrangement)
                }
            }
        }
        .modifier(
            LiveUpkeep(
                attention: attention, alerts: alerts, hold: hold,
                nextDeparture: arrangement.nextDeparture, unlooked: unlooked, look: look)
        )
        .onChange(of: timelineClick) {
            if let timelineClick { show(timelineClick.occurrence) }
        }
        .onChange(of: latestRequest) { showLatest() }
        .onChange(of: arrangement.alerts.map(\.id)) { _, ids in letGo(allBut: ids) }
        // Ends the highlight two seconds after the latest click; a new click restarts it.
        .task(id: highlightRequest) {
            guard highlighted != nil else { return }
            do {
                try await Task.sleep(for: .seconds(2))
            } catch {
                return  // Cancelled: another click, or the view went away.
            }
            withAnimation {
                highlighted = nil
                highlightedOccurrence = nil
            }
        }
    }

    private func scrolling(
        _ proxy: ScrollViewProxy, _ arrangement: LiveArrangement
    ) -> some View {
        ScrollView {
            cards(arrangement)
        }
        .scrollPosition($position)
        // As `scrollTo(y:)` takes it: from the top of the content, under the toolbar's inset.
        .onScrollGeometryChange(for: CGFloat.self) {
            $0.contentOffset.y + $0.contentInsets.top
        } action: { _, offset in
            anchor.offset = offset
        }
        .onChange(of: arrangement.alerts.map(\.id)) { _, ids in
            if let still = cardHeldStill(isScrolled: anchor.offset > 0, in: ids) {
                holdStill(still)
            }
            anchor.forget(allBut: ids)
        }
        .focusable()
        .focused($hasFocus)
        .focusEffectDisabled()
        .onKeyPress(Shortcut.selectNext.keyEquivalent) { moveKeyboard(by: 1, with: proxy) }
        .onKeyPress(Shortcut.selectPrevious.keyEquivalent) { moveKeyboard(by: -1, with: proxy) }
        .onKeyPress(keys: [Shortcut.open.keyEquivalent, Shortcut.toggleCard.keyEquivalent]) { _ in
            toggleKeyboardCard()
        }
        .onKeyPress(Shortcut.back.keyEquivalent) { escape() }
        // After the update that put a hidden card back into the stream, so it's there to
        // scroll to; on appearing too, for a click while the stream was all caught up.
        .onChange(of: revealRequest) { scrollToRevealed(with: proxy) }
        .onAppear { scrollToRevealed(with: proxy) }
        .task(id: topSlack) {
            guard topSlack > 0 else { return }
            do {
                try await Task.sleep(for: .seconds(0.4))
            } catch {
                return  // Cancelled: more room was needed, or the view went away.
            }
            withAnimation(animation) { topSlack = 0 }
        }
    }

    private func cards(_ arrangement: LiveArrangement) -> some View {
        let ids = arrangement.alerts.map(\.id)
        let holdsStill = cardHeldStill(isScrolled: anchor.offset > 0, in: ids) != nil
        return LazyVStack(alignment: .leading, spacing: 16) {
            LiveRows(arrangement: arrangement, seenUntil: readState.seenUntil) { alert in
                LiveCard(
                    alert: alert, readState: readState,
                    isExpanded: kept == alert.id,
                    isHighlighted: highlighted == alert.id,
                    highlightedOccurrence: highlighted == alert.id ? highlightedOccurrence : nil,
                    hasKeyboardFocus: keyboardCard == alert.id,
                    showsTimes: showsTimes,
                    // Silenced, the user is done with it; unless they've opened another.
                    silence: silence.whenSilenced {
                        if kept == $0.alertIdentity { collapseHandingOnKeyboard() }
                    },
                    expand: {
                        keyboardCard = nil
                        expand(alert)
                    },
                    collapse: collapse,
                    markRead: { markRead(alert) }
                )
                .id(alert.id)
                .onHover { hover(alert.id, $0) }
                .onScrollVisibilityChange(threshold: 0.5) { setOnScreen(alert.id, $0) }
                .onGeometryChange(for: CGFloat.self) {
                    $0.frame(in: .named(Self.content)).minY
                } action: { top in
                    moved(alert.id, to: top)
                }
            }
            // Older pages hold read alerts only: the feed is loaded down to the read baseline.
            if hasOlder && !hidesRead {
                OlderPagesRow(loaded: alerts.count, lastUpdated: lastUpdated, loadOlder: loadOlder)
            }
        }
        .coordinateSpace(.named(Self.content))
        .padding(Self.padding)
        .padding(.top, topSlack)
        // Not while a card is held still: what changes above it then (a new alert, one
        // leaving) lands at once, with the stream scrolled by as much (`holdStill`).
        .animation(holdsStill ? nil : animation, value: ids)
    }

    /// Expands `alert`'s card, collapsing the one expanded before, and marks it read.
    /// The card holds still on screen (`holdStill`). When the one before is above it, the
    /// change isn't animated: the stream scrolls by what it lost above in the same frame,
    /// and an animation would slide the cards above through it on the way.
    private func expand(_ alert: LiveAlert) {
        holdStill(alert.id)
        let order = order
        let isBelowExpanded =
            if let kept, let above = order.firstIndex(of: kept),
                let index = order.firstIndex(of: alert.id)
            {
                above < index
            } else {
                false
            }
        var transaction = Transaction(animation: isBelowExpanded ? nil : animation)
        transaction.disablesAnimations = isBelowExpanded
        withTransaction(transaction) {
            kept = alert.id
            markRead(alert)
        }
        hasFocus = true
    }

    /// With read alerts hidden, a read card leaves the stream as it collapses.
    func collapse() {
        withAnimation(animation) { kept = nil }
    }

    /// Before a change that can move card `id` in the stream (it expands, or one above it
    /// collapses, leaves or arrives), notes where it is on screen, so that it holds still
    /// there once the change is laid out (`moved`).
    private func holdStill(_ id: AlertIdentity) {
        guard anchor.revealing != id, let top = anchor.tops[id] else { return }
        anchor.held = ExpandedCardAnchor.Held(
            id: id, onScreen: top + topSlack - anchor.offset, until: .now + 0.5)
    }

    /// Card `id` was laid out with its top at `top`. If it's held, the stream scrolls in the
    /// same frame to keep it where it was on screen; past the top, `topSlack` does the rest.
    private func moved(_ id: AlertIdentity, to top: CGFloat) {
        anchor.tops[id] = top
        guard let held = anchor.held, held.id == id else { return }
        anchor.held = nil
        guard held.until > .now else { return }
        let target = top + topSlack - held.onScreen
        if target < 0 {
            var transaction = Transaction()
            transaction.disablesAnimations = true
            withTransaction(transaction) { topSlack -= target }
        }
        anchor.offset = max(0, target)
        position.scrollTo(y: anchor.offset)
    }

    /// Scrolls the stream to the card of `occurrence`'s alert, expands it and highlights it
    /// for two seconds: a timeline marker was clicked. An occurrence folded into the card
    /// below its latest is highlighted in the card's history too. A read card hidden from
    /// the stream comes back first. An alert with nothing loaded but a firing occurrence
    /// older than the feed has no card to show.
    private func show(_ occurrence: Occurrence) {
        guard let alert = alerts.first(where: { $0.id == occurrence.alertIdentity }) else {
            return
        }
        keyboardCard = nil
        reveal(alert)
        highlighted = alert.id
        highlightedOccurrence = occurrence.id == alert.latest.id ? nil : occurrence.id
        highlightRequest += 1
    }

    /// Expands `alert`'s card and scrolls it to the top, after the update.
    func reveal(_ alert: LiveAlert) {
        // It's scrolled to, so it isn't held where it was.
        anchor.revealing = alert.id
        revealed = alert.id
        revealRequest += 1
        expand(alert)
    }

    private func scrollToRevealed(with proxy: ScrollViewProxy) {
        guard let id = revealed else { return }
        revealed = nil
        // Once the update is laid out: a card leaving above it moves it, and one that came
        // back at the end is past where the stream could scroll before.
        Task {
            try? await Task.sleep(for: .milliseconds(50))
            withAnimation(animation) {
                proxy.scrollTo(id, anchor: .top)
            }
            anchor.revealing = nil  // Where it's scrolled to is where it's held from now on.
        }
    }
}

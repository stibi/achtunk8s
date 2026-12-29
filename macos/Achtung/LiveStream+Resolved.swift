import AchtungDomain
import CoreGraphics
import SwiftUI

// What Live does as alerts resolve: the arrangement of its cards (`LiveArrangement`), the
// clock that lets them leave, and what counts as the user having a card in front of them.
extension LiveStream {
    var arrangement: LiveArrangement {
        LiveArrangement(
            of: alerts, readState: readState, looks: looks, resolvedAlerts: resolvedAlerts,
            gracePeriod: LiveSetting.gracePeriod, hold: hold, at: attention.now)
    }

    /// The cards the user is on. The keyboard and the pointer count only while the window is
    /// the key one: they may rest on a card in a window left behind.
    var hold: LiveHold {
        var hold = attention.hold
        hold.expanded = kept
        hold.selected = windowState == .key ? keyboardCard : nil
        hold.pointed = windowState == .key ? attention.pointed : nil
        return hold
    }

    /// The card to hold still on screen while others arrive, move and leave: the expanded
    /// one, else the one under the pointer once the stream is scrolled. At the top it isn't,
    /// or a new alert would arrive out of sight above it; nor is one that moved to the top.
    func cardHeldStill(isScrolled: Bool, in ids: [AlertIdentity]) -> AlertIdentity? {
        if let kept { return kept }
        guard isScrolled, let pointed = hold.pointed, ids.contains(pointed), ids.first != pointed
        else { return nil }
        return pointed
    }

    /// Lets go of cards no longer listed: a card removed under the pointer may never say so,
    /// and one still held here would be out of its place when its alert comes back.
    func letGo(allBut ids: [AlertIdentity]) {
        let listed = Set(ids)
        if let id = keyboardCard, !listed.contains(id) { keyboardCard = nil }
        if let id = attention.pointed, !listed.contains(id) { attention.pointed = nil }
        attention.onScreen.formIntersection(listed)
    }

    func hover(_ id: AlertIdentity, _ isOver: Bool) {
        if isOver {
            attention.pointed = id
        } else if attention.pointed == id {
            attention.pointed = nil
        }
    }

    func setOnScreen(_ id: AlertIdentity, _ isVisible: Bool) {
        if isVisible {
            attention.onScreen.insert(id)
        } else {
            attention.onScreen.remove(id)
        }
    }

    /// The cards on screen in the key window with something the user hasn't looked at yet.
    var unlooked: [LiveAlert] {
        guard windowState == .key else { return [] }
        return arrangement.alerts.filter { attention.onScreen.contains($0.id) && looks.misses($0) }
    }
}

/// What the user is on in Live, and the time its cards are arranged for.
@Observable @MainActor
final class LiveAttention {
    /// Moved on when a card is due to leave (`LiveUpkeep`), not every second.
    var now = Date.now
    /// Where the held cards were (`LiveHold.notePlaces`).
    var hold = LiveHold()
    /// The card under the pointer.
    var pointed: AlertIdentity?
    /// The cards at least half in view.
    var onScreen: Set<AlertIdentity> = []
}

/// Keeps `LiveAttention` current while Live is shown, and records looks. A card counts as
/// looked at once at least half of it has been on screen for a second, in the key window,
/// while someone is using the Mac: not in a window behind others, and not while the Mac
/// sits unattended with Achtung in front.
struct LiveUpkeep: ViewModifier {
    /// Without a key press, click, scroll or pointer move for this long, nobody is looking.
    private static let unattendedAfter: TimeInterval = 120

    let attention: LiveAttention
    let alerts: [LiveAlert]
    let hold: LiveHold
    let nextDeparture: Date?
    let unlooked: [LiveAlert]
    let look: ([LiveAlert]) -> Void

    func body(content: Content) -> some View {
        content
            .onChange(of: hold, initial: true) { notePlaces() }
            .onChange(of: alerts) { notePlaces() }
            // One sleep until the next card leaves. It needs no server event, and passes
            // while the Mac sleeps.
            .task(id: nextDeparture) {
                guard let nextDeparture else { return }
                do {
                    try await Task.sleep(for: .seconds(max(nextDeparture.timeIntervalSinceNow, 0)))
                } catch {
                    return  // Cancelled: another card leaves first, or the view went away.
                }
                attention.now = max(.now, nextDeparture)
            }
            .task(id: unlooked) {
                guard !unlooked.isEmpty else { return }
                do {
                    try await Task.sleep(for: .seconds(1))
                    while Self.isUnattended { try await Task.sleep(for: .seconds(10)) }
                } catch {
                    return  // Cancelled: scrolled away, another window, or something changed.
                }
                look(unlooked)
            }
    }

    private func notePlaces() {
        var noted = hold
        noted.notePlaces(in: alerts)
        attention.hold = noted
    }

    private static var isUnattended: Bool {
        let inputs: [CGEventType] = [.mouseMoved, .leftMouseDown, .scrollWheel, .keyDown]
        return inputs.allSatisfy {
            CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: $0)
                > unattendedAfter
        }
    }
}

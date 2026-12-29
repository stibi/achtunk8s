import AchtungDomain
import SwiftUI

/// Where a firing card has its severity's icon, on a resolved one in Live: a checkmark
/// without the severity's colour, as nothing is left to do about it.
struct ResolvedIcon: View {
    var body: some View {
        Image(systemName: "checkmark")
            .font(.system(size: 20, weight: .semibold))
            .foregroundStyle(.secondary)
            .frame(width: 52, height: 52)
            .background(.quaternary.opacity(0.6), in: .rect(cornerRadius: 12))
            // The status says it.
            .accessibilityHidden(true)
    }
}

/// The line under a resolved card's title in Live: "Resolved 4 min ago · lasted 12m 30s",
/// how severe it was, and the reminders on it. No container of its own, like `AlertStatus`.
struct ResolvedStatus: View {
    let alert: IncomingAlert
    let endsAt: Date
    let resurfaced: Resurfaced?
    let remindAt: Date?

    var body: some View {
        // A resolved alert isn't resent.
        if case .reminded(let date) = resurfaced {
            RemindedPill(date: date)
        }
        if let remindAt {
            ReminderPill(date: remindAt)
        }
        TimelineView(.periodic(from: .now, by: 60)) { context in
            Text(
                "Resolved \(ago(at: context.date)) · lasted \(alert.lasted(until: endsAt)) · "
                    + alert.severity.rawValue)
        }
        .foregroundStyle(.secondary)
    }

    /// Without seconds, which would stand still until the next minute.
    private func ago(at now: Date) -> String {
        guard now.timeIntervalSince(endsAt) >= 60 else { return "just now" }
        return Duration.seconds(now.timeIntervalSince(endsAt))
            .formatted(
                .units(
                    allowed: [.days, .hours, .minutes], width: .abbreviated, maximumUnitCount: 1,
                    fractionalPart: .hide(rounded: .down))) + " ago"
    }
}

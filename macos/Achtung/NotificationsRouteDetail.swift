import AchtungDomain
import SwiftUI

/// A route as a sentence, what it does with resolves and resends, and what it would have
/// posted in the last 7 days. A past alert opens in the main window.
struct RouteDetail: View {
    let app: AppModel
    let index: Int
    let route: NotificationRoute
    let activity: RouteActivity?

    @State private var openProblem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Route \(index + 1)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text(route.title)
                    .font(.largeTitle.bold())
                if !route.enabled {
                    Label(
                        "Off: kept in the config, but it never matches", systemImage: "pause.circle"
                    )
                    .foregroundStyle(.orange)
                }
            }
            RouteSentence(route: route)
            Divider()
            activitySection
        }
    }

    @ViewBuilder private var activitySection: some View {
        Text("Last 7 days").font(.headline)
        if let activity {
            Text(activity.summary(to: route.destination))
                .foregroundStyle(activity.sends == 0 ? .orange : .primary)
            if !activity.latest.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(activity.latest) { firing in
                        PastFiringRow(firing: firing) { open(firing) }
                    }
                }
            }
            if let openProblem {
                Text(openProblem).font(.callout).foregroundStyle(.red)
            }
        } else {
            ProgressView().controlSize(.small)
        }
    }

    private func open(_ firing: PastFiring) {
        openProblem = nil
        Task { openProblem = await app.openOccurrence(id: firing.occurrenceID) }
    }
}

/// "Send alerts that arrived at onprem / devops, severity is critical, to teams-test as a
/// default card", one condition per line.
struct RouteSentence: View {
    let route: NotificationRoute

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if route.filters.isEmpty {
                Text("Send **every alert**")
            } else {
                Text("Send alerts that")
                ForEach(route.filters, id: \.self) { filter in
                    Label {
                        Text(filter).font(.body.monospaced())
                    } icon: {
                        Image(systemName: "line.3.horizontal.decrease")
                    }
                    .padding(.leading, 12)
                }
            }
            HStack(spacing: 4) {
                Text("to")
                Text(route.destination).bold()
                Text("as a")
                Text(route.format).bold()
                Text("card")
            }
            VStack(alignment: .leading, spacing: 4) {
                option(route.postsResolves, "Also posts the resolve, where the firing went")
                option(
                    route.postsResends, "Also posts Alertmanager's resend after an hour of quiet")
            }
            .font(.callout)
            .padding(.top, 4)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 10))
    }

    private func option(_ isOn: Bool, _ text: String) -> some View {
        Label(text, systemImage: isOn ? "checkmark.circle.fill" : "circle")
            .foregroundStyle(isOn ? .primary : .secondary)
    }
}

/// An alert the route would have posted; click to open it.
struct PastFiringRow: View {
    let firing: PastFiring
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            HStack(spacing: 8) {
                Image(systemName: firing.severity.symbolName)
                    .foregroundStyle(firing.severity.color)
                Text(firing.title).lineLimit(1)
                Text("\(firing.instance) · #\(firing.channel)")
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer()
                Text(firing.firedAt, format: .relative(presentation: .named))
                    .foregroundStyle(.secondary)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help("Open the alert")
    }
}

extension RouteActivity {
    /// What the route did in the last 7 days, in a sentence.
    func summary(to destination: String) -> String {
        switch (sends, shadowed) {
        case (0, 0):
            "It matched no alert. Check its conditions against the alerts' labels."
        case (0, let shadowed):
            "It matched \(shadowed) alerts, but an earlier route to \(destination) "
                + "posted each of them first."
        case (let sends, 0):
            "It would have posted \(sends) firing cards to \(destination)."
        case (let sends, let shadowed):
            "It would have posted \(sends) firing cards to \(destination). It also "
                + "matched \(shadowed) that an earlier route to \(destination) took."
        }
    }
}

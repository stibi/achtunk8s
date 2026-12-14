import AchtungDomain
import SwiftUI

/// A route of the draft, edited as the sentence it reads as (ADR 0031): where alerts
/// arrived, their severity, conditions on their labels, the destination and the card. Under
/// it, what it would have posted in the last 7 days and the card for the latest alert.
struct RouteEditor: View {
    let app: AppModel
    let editor: RoutingEditor
    let id: UUID
    let config: NotificationConfig

    var body: some View {
        if let index = editor.draft.index(of: id), let current = editor.draft[id] {
            // By id, not index: a removal while this redraws writes nothing.
            let route = Binding(
                get: { editor.draft[id] ?? current }, set: { editor.draft[id] = $0 })
            VStack(alignment: .leading, spacing: 18) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Route \(index + 1)")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    TextField("Name (what the route is for)", text: optionalText(route.name))
                        .font(.title2.bold())
                        .textFieldStyle(.plain)
                    Toggle("On", isOn: route.enabled)
                        .help("Off: kept in the file, but it never matches")
                }
                RouteSentenceEditor(route: route, editor: editor, config: config)
                if let problem = editor.problem {
                    Label(problem, systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(.red)
                        .textSelection(.enabled)
                }
                Divider()
                DraftRouteActivity(
                    app: app, editor: editor, route: route.wrappedValue,
                    activity: editor.activity(of: id))
            }
        }
    }

    /// Empty text for nil, and nil for empty text.
    private func optionalText(_ value: Binding<String?>) -> Binding<String> {
        Binding(
            get: { value.wrappedValue ?? "" },
            set: { value.wrappedValue = $0.isEmpty ? nil : $0 })
    }
}

/// "Send alerts that arrived at … with severity … whose labels … to … as a … card."
struct RouteSentenceEditor: View {
    @Binding var route: NotificationRoute
    let editor: RoutingEditor
    let config: NotificationConfig

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Send alerts that")
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 8) {
                GridRow {
                    Text("arrived at").foregroundStyle(.secondary)
                    HStack {
                        ListField(values: $route.instances, placeholder: "any instance")
                        Text("/")
                        ListField(values: $route.channels, placeholder: "any channel")
                    }
                }
                GridRow {
                    Text("have severity").foregroundStyle(.secondary)
                    SeverityPicker(severities: $route.severities)
                }
                GridRow(alignment: .top) {
                    Text("and labels").foregroundStyle(.secondary)
                    ConditionsEditor(conditions: $route.conditions, editor: editor)
                }
            }
            HStack {
                Text("to")
                Picker("Destination", selection: $route.destination) {
                    ForEach(config.destinations) { Text($0.id).tag($0.id) }
                }
                .labelsHidden()
                .fixedSize()
                Text("as a")
                Picker("Format", selection: $route.format) {
                    ForEach(formatIDs, id: \.self) { Text($0).tag($0) }
                }
                .labelsHidden()
                .fixedSize()
                Text("card")
            }
            Toggle("Also post the resolve, where the firing went", isOn: $route.postsResolves)
            Toggle("Also post Alertmanager's resend after an hour", isOn: $route.postsResends)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 10))
    }

    /// default first; a format defined as default replaces the built-in one.
    private var formatIDs: [String] {
        ["default"] + config.formats.map(\.id).filter { $0 != "default" }
    }
}

/// Achtung's severities as checkboxes; none checked takes any.
struct SeverityPicker: View {
    @Binding var severities: [Severity]?

    private static let all: [Severity] = [.critical, .warning, .info, .unknown]

    var body: some View {
        HStack(spacing: 12) {
            ForEach(Self.all, id: \.self) { severity in
                Toggle(severity.rawValue, isOn: isOn(severity))
                    .toggleStyle(.checkbox)
            }
            if severities == nil {
                Text("(any)").foregroundStyle(.secondary)
            }
        }
    }

    private func isOn(_ severity: Severity) -> Binding<Bool> {
        Binding(
            get: { severities?.contains(severity) ?? false },
            set: { isChosen in
                var chosen = Set(severities ?? [])
                if isChosen { chosen.insert(severity) } else { chosen.remove(severity) }
                let ordered = Self.all.filter(chosen.contains)
                severities = ordered.isEmpty ? nil : ordered
            })
    }
}

/// Values separated by commas, taken when Return is pressed or the field is left; empty
/// for nil (any). A menu adds a suggested value.
struct ListField: View {
    @Binding var values: [String]?
    let placeholder: String
    var suggestions: [String] = []

    @State private var text = ""

    var body: some View {
        HStack(spacing: 2) {
            // Written as typed: a toolbar click doesn't end the field's editing on macOS, so
            // waiting for Return or focus loss would leave the text out of a review.
            TextField(placeholder, text: $text)
                .onChange(of: text) { commit() }
            if !suggestions.isEmpty {
                Menu {
                    ForEach(suggestions.prefix(20), id: \.self) { value in
                        Button(value) {
                            values = (values ?? []).filter { $0 != value } + [value]
                        }
                    }
                } label: {
                    Image(systemName: "text.badge.plus")
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .help("Add a value seen on recent alerts")
            }
        }
        .onAppear { text = Self.text(values) }
        .onChange(of: values) { if Self.parse(text) != values { text = Self.text(values) } }
    }

    private func commit() {
        let parsed = Self.parse(text)
        if parsed != values { values = parsed }
    }

    private static func text(_ values: [String]?) -> String {
        values?.joined(separator: ", ") ?? ""
    }

    private static func parse(_ text: String) -> [String]? {
        let values = text.split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        return values.isEmpty ? nil : values
    }
}

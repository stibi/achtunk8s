import AchtungDomain
import SwiftUI

/// The conditions on an alert's labels, each "label operator values"; every one must hold.
/// Label names and values come with suggestions from recent alerts.
struct ConditionsEditor: View {
    @Binding var conditions: [LabelCondition]
    let editor: RoutingEditor

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if conditions.isEmpty {
                Text("(any)").foregroundStyle(.secondary)
            }
            ForEach(conditions.indices, id: \.self) { index in
                ConditionRow(
                    condition: condition(at: index), editor: editor,
                    remove: {
                        if conditions.indices.contains(index) { conditions.remove(at: index) }
                    })
            }
            Button {
                conditions.append(LabelCondition(label: "", operator: .isOneOf, values: []))
            } label: {
                Label("Add Condition", systemImage: "plus")
            }
            .buttonStyle(.borderless)
        }
    }

    /// Safe while a removal redraws the rows: a gone index reads as empty and writes nothing.
    private func condition(at index: Int) -> Binding<LabelCondition> {
        Binding(
            get: {
                conditions.indices.contains(index)
                    ? conditions[index] : LabelCondition(label: "", operator: .isOneOf, values: [])
            },
            set: { if conditions.indices.contains(index) { conditions[index] = $0 } })
    }
}

struct ConditionRow: View {
    @Binding var condition: LabelCondition
    let editor: RoutingEditor
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            HStack(spacing: 2) {
                TextField("label", text: $condition.label)
                    .frame(minWidth: 90, maxWidth: 160)
                Menu {
                    ForEach(editor.labels) { label in
                        Button(label.name) { condition.label = label.name }
                    }
                } label: {
                    Image(systemName: "chevron.down")
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .disabled(editor.labels.isEmpty)
                .help("Labels of recent alerts")
            }
            Picker("Operator", selection: operatorBinding) {
                ForEach(LabelCondition.Operator.allCases, id: \.self) { kind in
                    Text(kind.label).tag(kind)
                }
            }
            .labelsHidden()
            .fixedSize()
            values
            Button(action: remove) {
                Image(systemName: "minus.circle")
            }
            .buttonStyle(.borderless)
            .help("Remove the condition")
        }
    }

    @ViewBuilder private var values: some View {
        switch condition.operator {
        case .isOneOf, .isNoneOf:
            ListField(
                values: Binding(
                    get: { condition.values.isEmpty ? nil : condition.values },
                    set: { condition.values = $0 ?? [] }),
                placeholder: "values", suggestions: editor.values(of: condition.label))
        case .matches:
            TextField(
                "pattern, e.g. api-.*",
                text: Binding(
                    get: { condition.values.first ?? "" },
                    set: { condition.values = [$0] })
            )
            .font(.body.monospaced())
        case .isPresent, .isAbsent:
            EmptyView()
        }
    }

    /// A pattern takes one value, set and unset take none.
    private var operatorBinding: Binding<LabelCondition.Operator> {
        Binding(
            get: { condition.operator },
            set: { kind in
                switch kind {
                case .isPresent, .isAbsent: condition.values = []
                case .matches: condition.values = [condition.values.first ?? ""]
                case .isOneOf, .isNoneOf: break
                }
                condition.operator = kind
            })
    }
}

extension LabelCondition.Operator {
    var label: String {
        switch self {
        case .isOneOf: "is one of"
        case .isNoneOf: "is none of"
        case .matches: "matches"
        case .isPresent: "is set"
        case .isAbsent: "isn't set"
        }
    }
}

/// What the draft's route would have posted in the last 7 days, the alerts, and the card
/// for the latest of them.
struct DraftRouteActivity: View {
    let app: AppModel
    let editor: RoutingEditor
    let route: NotificationRoute
    let activity: RouteActivity?

    @State private var openProblem: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Last 7 days, as edited").font(.headline)
            if !route.enabled {
                Text("Off: it posts nothing until you turn it on.").foregroundStyle(.secondary)
            } else if let activity {
                Text(activity.summary(to: route.destination))
                    .foregroundStyle(activity.sends == 0 ? .orange : .primary)
                ForEach(activity.latest) { firing in
                    PastFiringRow(firing: firing) {
                        openProblem = nil
                        Task { openProblem = await app.openOccurrence(id: firing.occurrenceID) }
                    }
                }
                if let openProblem {
                    Text(openProblem).font(.callout).foregroundStyle(.red)
                }
                if let latest = activity.latest.first {
                    CardPreviewSection(editor: editor, firing: latest, format: route.format)
                }
            } else {
                ProgressView().controlSize(.small)
            }
        }
    }
}

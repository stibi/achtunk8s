import AchtungAPI
import AchtungDomain
import SwiftUI

/// A change to the routing about to be reviewed: the edited routes, a YAML file, or a
/// version being restored.
struct RoutingReviewRequest: Identifiable {
    let id = UUID()
    let change: RoutingChange
    let baseVersion: String
    let title: String
}

/// Before a save (ADR 0031): how the file changes, and how many cards each destination
/// would have got in the last 7 days, before and after. The server checks the change here,
/// so a routing that wouldn't load says why and can't be saved.
struct RoutingReviewSheet: View {
    let model: NotificationsModel
    let request: RoutingReviewRequest

    @Environment(\.dismiss) private var dismiss
    @State private var check: RoutingCheck?
    @State private var problem: String?
    @State private var conflict = false
    @State private var isSaving = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(request.title).font(.title2.bold())
            if let check {
                DestinationCountChanges(
                    destinations: model.config?.destinations ?? [],
                    before: model.check?.destinations ?? [:], after: check.destinations)
                Text("The file").font(.headline)
                FileDiff(lines: DiffLine.between(model.config?.yaml ?? "", check.yaml ?? ""))
            } else if problem == nil {
                ProgressView("Checking…").frame(maxWidth: .infinity)
            }
            if let problem {
                Label(problem, systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(.red)
                    .textSelection(.enabled)
            }
            buttons
        }
        .padding(20)
        .frame(minWidth: 720, minHeight: 560)
        .task {
            switch await model.review(request.change) {
            case .success(let result): check = result
            case .failure(let error): problem = error.detail
            }
        }
    }

    private var buttons: some View {
        HStack {
            Spacer()
            Button("Cancel", role: .cancel) { dismiss() }
                .keyboardShortcut(.cancelAction)
            if conflict {
                Button("Reload the Routing") {
                    model.stopEditing()
                    dismiss()
                    Task { await model.reload() }
                }
                .help("Your changes are dropped; make them again on the new routing")
            } else {
                Button("Save") { Task { await save() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(check == nil || isSaving)
            }
        }
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        switch await model.save(request.change, baseVersion: request.baseVersion) {
        case .success(.saved):
            dismiss()
        case .success(.conflict(let reason)):
            conflict = true
            problem = reason
        case .success(.invalid(let reason)), .success(.readOnly(let reason)),
            .success(.failed(let reason)):
            problem = reason
        case .failure(let error):
            problem = error.detail
        }
    }
}

/// Per destination, the firing cards of the last 7 days now and with the change.
struct DestinationCountChanges: View {
    let destinations: [NotificationDestination]
    let before: [String: Int]
    let after: [String: Int]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Cards in the last 7 days").font(.headline)
            Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 4) {
                ForEach(destinations) { destination in
                    let old = before[destination.id] ?? 0
                    let new = after[destination.id] ?? 0
                    GridRow {
                        Text(destination.id)
                        Text("\(old) → \(new)")
                            .monospacedDigit()
                            .foregroundStyle(old == new ? .secondary : .primary)
                            .bold(old != new)
                    }
                }
            }
        }
    }
}

/// The lines of a file, each kept, removed (red) or added (green).
struct FileDiff: View {
    let lines: [DiffLine]

    var body: some View {
        if lines.allSatisfy({ $0.change == .same }) {
            Text("The file stays the same.").foregroundStyle(.secondary)
        } else {
            ScrollView([.vertical, .horizontal]) {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(DiffLine.folded(lines).enumerated()), id: \.offset) { _, row in
                        self.row(row)
                            .font(.callout.monospaced())
                            .lineLimit(1)
                            .fixedSize()
                            // As wide as the widest line, so a change's color spans the row.
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(Self.tint(row))
                    }
                }
                .padding(6)
                .textSelection(.enabled)
            }
            .background(.quaternary.opacity(0.4), in: .rect(cornerRadius: 6))
        }
    }

    @ViewBuilder private func row(_ row: DiffRow) -> some View {
        switch row {
        case .line(let line):
            Text(Self.marker(line.change) + line.text)
        case .skipped(let count):
            Text("⋯ \(count) unchanged line\(count == 1 ? "" : "s")")
                .foregroundStyle(.secondary)
                .padding(.vertical, 2)
        }
    }

    private static func marker(_ change: DiffLine.Change) -> String {
        switch change {
        case .same: "  "
        case .added: "+ "
        case .removed: "- "
        }
    }

    private static func tint(_ row: DiffRow) -> Color {
        guard case .line(let line) = row else { return .clear }
        switch line.change {
        case .same: return .clear
        case .added: return .green.opacity(0.18)
        case .removed: return .red.opacity(0.18)
        }
    }
}

/// The routing file as text (ADR 0031), checked by the server on request and reviewed like
/// any other change. Formats are edited here; the server writes it back in its own form,
/// without comments.
/// Edit as YAML, with the file and the version it was opened on.
struct YAMLEditRequest: Identifiable {
    let id = UUID()
    let yaml: String
    let baseVersion: String
}

struct RoutingYAMLSheet: View {
    let baseVersion: String
    let model: NotificationsModel
    let review: (RoutingReviewRequest) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var verdict: (ok: Bool, text: String)?

    init(
        yaml: String, baseVersion: String, model: NotificationsModel,
        review: @escaping (RoutingReviewRequest) -> Void
    ) {
        self.baseVersion = baseVersion
        self.model = model
        self.review = review
        _text = State(initialValue: yaml)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Edit the Routing File").font(.title2.bold())
            Text("Comments aren't kept: the server writes the file in its own form.")
                .foregroundStyle(.secondary)
            TextEditor(text: $text)
                .font(.body.monospaced())
                .autocorrectionDisabled()
                .onChange(of: text) { verdict = nil }
            if let verdict {
                Label(
                    verdict.text,
                    systemImage: verdict.ok ? "checkmark.circle" : "exclamationmark.triangle.fill"
                )
                .foregroundStyle(verdict.ok ? Color.secondary : Color.red)
                .textSelection(.enabled)
            }
            HStack {
                Button("Check") { Task { await check() } }
                    .help("Ask the server whether it loads, and what it would have posted")
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button("Review…") {
                    review(
                        RoutingReviewRequest(
                            change: .yaml(text), baseVersion: baseVersion,
                            title: "Save the file"))
                }
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding(20)
        .frame(minWidth: 640, idealWidth: 760, minHeight: 480, idealHeight: 640)
    }

    private func check() async {
        switch await model.review(.yaml(text)) {
        case .success(let result):
            let cards = result.destinations.values.reduce(0, +)
            verdict = (true, "It loads: \(cards) firing cards in the last 7 days.")
        case .failure(let error):
            verdict = (false, error.detail)
        }
    }
}

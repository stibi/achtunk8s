import AchtungAPI
import AchtungDomain
import SwiftUI

/// A version of the routing (ADR 0031): who saved it and when, its file against the one in
/// use, and a restore, which is a new save reviewed like any other.
struct VersionDetail: View {
    let model: NotificationsModel
    let version: ConfigVersion
    @Binding var review: RoutingReviewRequest?

    @State private var file: Result<String, ServerError>?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Version \(version.id)")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text(version.savedAt, format: .dateTime.weekday().day().month().hour().minute())
                    .font(.largeTitle.bold())
                Text(version.author).foregroundStyle(.secondary)
            }
            switch file {
            case .success(let text): content(text)
            case .failure(let error): Text(error.detail).foregroundStyle(.red)
            case nil: ProgressView().controlSize(.small)
            }
        }
        .task { file = await model.file(of: version) }
    }

    @ViewBuilder private func content(_ text: String) -> some View {
        let current = model.config?.yaml ?? ""
        HStack {
            Text(text == current ? "This is the routing in use." : "Against the routing in use:")
                .font(.headline)
            Spacer()
            Button("Restore…") {
                if let base = model.config?.editing.version {
                    review = RoutingReviewRequest(
                        change: .yaml(text), baseVersion: base,
                        title: "Restore version \(version.id)")
                }
            }
            .disabled(
                text == current || model.config?.editing.version == nil || model.editor != nil
            )
            .help(restoreHelp(text == current))
        }
        FileDiff(lines: DiffLine.between(current, text))
            .frame(minHeight: 240)
    }

    private func restoreHelp(_ inUse: Bool) -> String {
        if inUse { return "It is the routing in use" }
        if model.editor != nil { return "Save or discard your edits first" }
        if case .readOnly(let reason) = model.config?.editing { return reason }
        return "Save this version again, after a review"
    }
}

/// Posts a made-up alert to the destination, after a confirmation, and says how it went.
struct TestCardButton: View {
    let model: NotificationsModel
    let destination: String

    @State private var confirming = false
    @State private var isSending = false
    @State private var outcome: (ok: Bool, text: String)?

    var body: some View {
        HStack(spacing: 10) {
            Button("Send Test Card…") { confirming = true }
                .disabled(isSending)
                .confirmationDialog(
                    "Post a test card to \(destination)?", isPresented: $confirming
                ) {
                    Button("Send Test Card") { Task { await send() } }
                } message: {
                    Text(
                        "Everyone in the channel sees it. It says it is a test, and who sent it.")
                }
            if isSending { ProgressView().controlSize(.small) }
            if let outcome {
                Label(
                    outcome.text,
                    systemImage: outcome.ok ? "checkmark.circle" : "exclamationmark.triangle"
                )
                .foregroundStyle(outcome.ok ? Color.green : Color.orange)
            }
        }
    }

    private func send() async {
        isSending = true
        defer { isSending = false }
        switch await model.sendTestCard(to: destination) {
        case .success(.sent(let reason)): outcome = (true, "Sent (\(reason))")
        case .success(.held(let reason)), .success(.failed(let reason)): outcome = (false, reason)
        case .failure(let error): outcome = (false, error.detail)
        }
    }
}

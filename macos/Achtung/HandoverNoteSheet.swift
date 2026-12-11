import AchtungAPI
import AchtungDomain
import SwiftUI

/// Writing a note for a handover (ADR 0022): the person's own context or wishes for the
/// handler, for the times they have some. Opened on purpose from the action's menu; a plain
/// click on the action hands the alert over without one.
struct HandoverNoteSheet: View {
    let offer: ActionOffer
    let alertTitle: String
    /// Hands the alert over with the note, trimmed and never empty. Returns why it failed.
    let handOver: @MainActor (String) async -> ServerError?

    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var isBusy = false
    /// Why the last try failed. The sheet stays open with the note, to try again or copy it.
    @State private var failure: ServerError?
    @FocusState private var isEditing: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(offer.title)
                .font(.headline)
            Text(
                "A note for \(offer.handlerName) about \(alertTitle): what you know, or what "
                    + "you want looked at. Everyone who can open the alert can read it."
            )
            .font(.callout)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            TextEditor(text: $text)
                .font(.body)
                .focused($isEditing)
                .frame(minHeight: 120)
                .scrollContentBackground(.hidden)
                .padding(6)
                .background(.quaternary.opacity(0.45), in: .rect(cornerRadius: 8))
                .accessibilityLabel("Note for \(offer.handlerName)")
            HStack {
                if let problem = HandoverNote.problem(with: text) ?? failure?.detail {
                    Text(problem)
                        .font(.callout)
                        .foregroundStyle(.orange)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer()
                Button("Cancel", role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(isBusy ? "Handing Over…" : "Hand Over", action: send)
                    // The dialog's default button. Return in the note itself is a new line.
                    .keyboardShortcut(.defaultAction)
                    .disabled(isBusy || HandoverNote.sendable(text) == nil)
            }
        }
        .padding(20)
        .frame(width: 460)
        .onAppear { isEditing = true }
    }

    /// Closes only once the server took it: a refusal keeps the note the person wrote.
    private func send() {
        guard !isBusy, let note = HandoverNote.sendable(text) else { return }
        isBusy = true
        failure = nil
        Task {
            failure = await handOver(note)
            isBusy = false
            if failure == nil {
                dismiss()
            }
        }
    }
}

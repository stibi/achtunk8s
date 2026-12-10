import AchtungDomain
import Foundation
import Testing

@Test func anInviteCodeIsCompleteHoweverItIsTyped() {
    #expect(InviteCode.isComplete("7KQ2-M9XD-4TPA-W3HN"))
    #expect(InviteCode.isComplete(" 7kq2 m9xd 4tpa w3hn "))
    // O and I read as digits, as the server reads them.
    #expect(InviteCode.isComplete("7KQ2-M9XD-4TPA-W3HO"))
    #expect(InviteCode.isComplete("7KQ2-M9XD-4TPA-W3HI"))
}

@Test func anInviteCodeOfTheWrongShapeIsNot() {
    #expect(!InviteCode.isComplete(""))
    #expect(!InviteCode.isComplete("7KQ2-M9XD-4TPA-W3H"))
    #expect(!InviteCode.isComplete("7KQ2-M9XD-4TPA-W3HNX"))
    // U isn't in Crockford's alphabet.
    #expect(!InviteCode.isComplete("7KQ2-M9XD-4TPA-W3HU"))
}

@Test func theServersAnswerSaysWhereTheDeviceStands() {
    let ada = SignedInAs(
        person: Person(name: "Ada Example"),
        device: Device(id: 3, name: "Ada's Mac", createdAt: .distantPast, lastUsedAt: .now))

    #expect(SignInState.from(.unsupported) == .notOffered)
    #expect(SignInState.from(.anonymous) == .optional)
    #expect(SignInState.from(.signedIn(ada, required: true)) == .signedIn(ada))
}

@Test func aRefusalShowsTheSignInScreenWithTheReason() {
    #expect(SignInState.refused(hadToken: false) == .needed(.firstTime))
    #expect(SignInState.refused(hadToken: true) == .needed(.signedOut))
    #expect(SignInState.refused(hadToken: true).needsSignIn)
    #expect(!SignInState.optional.needsSignIn)
    #expect(!SignInState.notOffered.needsSignIn)
}

@Test func theHistoryNamesWhoDidItAndWhoseReminderCameDue() {
    let ada = Person(name: "Ada Example")
    let silenced = OccurrenceEvent(
        id: 1, kind: .silenced, recordedAt: .now, silencedUntil: .now, actor: ada)
    let reminded = OccurrenceEvent(id: 2, kind: .reminded, recordedAt: .now, actor: ada)
    let fired = OccurrenceEvent(id: 3, kind: .fired, recordedAt: .now)

    #expect(silenced.attribution == "By Ada Example")
    #expect(reminded.attribution == "For Ada Example")
    #expect(fired.attribution == nil)
}

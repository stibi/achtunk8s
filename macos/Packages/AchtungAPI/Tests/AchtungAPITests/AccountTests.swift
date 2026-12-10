import AchtungDomain
import Foundation
import Testing

@testable import AchtungAPI

// Signing in (ADR 0028).

private func server(
    _ routes: [String: StubTransport.Route], token: String? = nil, log: RequestLog? = nil
) -> AchtungServer {
    AchtungServer(
        baseURL: URL(filePath: "/"), transport: StubTransport(routes: routes, log: log),
        token: { token })
}

@Test func sendsTheDeviceTokenWithEveryRequest() async throws {
    let log = RequestLog()
    let signedIn = server(
        ["/api/channels": .init(status: 200, fixture: "channels")], token: "achtung_abc", log: log)
    let anonymous = server(["/api/channels": .init(status: 200, fixture: "channels")], log: log)

    _ = try await signedIn.channels()
    _ = try await anonymous.channels()

    #expect(await log.authorizations == ["Bearer achtung_abc", nil])
}

@Test func aRefusalOnAnyRouteIsSignedOutWithTheServersReason() async {
    let refused = server(["/api/channels": .init(status: 401, fixture: "signed-out")])

    await #expect(throws: ServerError.signedOut("This device is signed out: sign in again")) {
        try await refused.channels()
    }
}

@Test func tellsTheThreeKindsOfServerApart() async throws {
    let ada = SignedInAs(
        person: Person(name: "Ada Example"),
        device: Device(
            id: 3, name: "Ada's Mac", createdAt: Date(timeIntervalSince1970: 1_795_334_400),
            lastUsedAt: Date(timeIntervalSince1970: 1_795_339_800)))

    let old = try await server(["/api/me": .init(status: 404, fixture: "not-found")]).account()
    let optional = try await server(["/api/me": .init(status: 200, fixture: "me-anonymous")])
        .account()
    let signedIn = try await server(["/api/me": .init(status: 200, fixture: "me-signed-in")])
        .account()

    #expect(old == .unsupported)
    #expect(optional == .anonymous)
    #expect(signedIn == .signedIn(ada, required: true))
}

@Test func enrollingReturnsTheTokenAndWhoSignedIn() async throws {
    let log = RequestLog()
    let (token, signedIn) = try await server(
        ["/api/enrol": .init(status: 200, fixture: "enrolment")], log: log
    ).enrol(code: "7kq2 m9xd 4tpa w3hn", name: "Grace Example", deviceName: "Grace's Mac")

    #expect(token == "achtung_test-token-made-up-for-the-fixture-0000000")
    #expect(signedIn.person == Person(name: "Grace Example"))
    #expect(signedIn.device.name == "Grace's Mac")
    let sent = try #require(await log.bodies.first)
    #expect(sent.contains("\"code\" : \"7kq2 m9xd 4tpa w3hn\""))
}

@Test func aRefusedCodeIsRejectedWithTheReason() async {
    let refused = server(["/api/enrol": .init(status: 400, fixture: "enrolment-refused")])

    await #expect(throws: ServerError.rejected("This code is not valid (any more)")) {
        try await refused.enrol(code: "x", name: "Grace", deviceName: "Mac")
    }
}

@Test func listsAndRevokesDevicesAndMakesInvitations() async throws {
    let account = server([
        "/api/me/devices": .init(status: 200, fixture: "devices"),
        "/api/me/devices/4": .init(status: 200, fixture: "devices"),
        "/api/invites": .init(status: 200, fixture: "invite"),
    ])

    let devices = try await account.devices()
    let invitation = try await account.invite(.device)

    #expect(devices.map(\.name) == ["Ada's Mac", "Ada's laptop"])
    #expect(try await account.revoke(deviceID: 4).count == 2)
    #expect(invitation.code == "7KQ2-M9XD-4TPA-W3HN")
    #expect(invitation.expiresAt == Date(timeIntervalSince1970: 1_795_428_000))
}

/// Who did it (ADR 0028): the actor of each event, nil for notifications and older events.
@Test func mapsWhoDidWhatInTheHistory() async throws {
    let detail = try await server([
        "/api/occurrences/9": .init(status: 200, fixture: "occurrence-attributed")
    ])
    .occurrence(id: 9)

    #expect(
        detail.events.map(\.kind) == [
            .fired, .reminderSet, .reminderCancelled, .reminderSet, .resolved, .silenced,
            .silenceEnded, .reminded,
        ])
    #expect(
        detail.events.map(\.actor?.name) == [
            nil, "Ada Example", nil, nil, nil, "Grace Example", "Grace Example", "Ada Example",
        ])
    #expect(detail.events[5].silencedUntil == Date(timeIntervalSince1970: 1_794_106_800))
}

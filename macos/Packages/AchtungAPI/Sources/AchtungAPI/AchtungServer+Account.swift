import AchtungDomain
import Foundation

// Signing in (ADR 0028): enrolling with an invite code, who this device is, its owner's
// devices, and invitations.

extension AchtungServer {
    /// What the server says about signing in. A server from before sign-in is
    /// `.unsupported`. Throws `.signedOut` when the server needs a sign-in this device
    /// doesn't have.
    public func account() async throws(ServerError) -> ServerAccount {
        try await call {
            switch try await client.getMe() {
            case .ok(let response):
                let body = try response.body.json
                guard let signedIn = body.me else { return .anonymous }
                return .signedIn(signedIn.value1.domain, required: body.signIn == .required)
            case .undocumented(404, _):
                return .unsupported
            case .undocumented(let status, _):
                throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// Exchanges an invite code for this device's token. `.rejected` says why it can't,
    /// e.g. a code that was used or has expired.
    public func enrol(code: String, name: String, deviceName: String)
        async throws(ServerError) -> (token: String, signedIn: SignedInAs)
    {
        try await call {
            let output = try await client.enrol(
                body: .json(.init(code: code, name: name, deviceName: deviceName)))
            switch output {
            case .ok(let response):
                let enrolment = try response.body.json
                return (enrolment.token, enrolment.me.domain)
            case .badRequest(let response):
                throw ServerError.rejected(try response.body.json.error)
            case .tooManyRequests(let response):
                throw ServerError.rejected(try response.body.json.error)
            case .undocumented(404, _):
                throw ServerError.notFound("This server has no sign-in.")
            case .undocumented(let status, _):
                throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// The signed-in person's devices, the oldest first.
    public func devices() async throws(ServerError) -> [Device] {
        try await call {
            switch try await client.listMyDevices() {
            case .ok(let response):
                return try response.body.json.devices.map(\.domain)
            case .undocumented(let status, _):
                throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// Signs one of the person's devices out, this one included, and returns the rest.
    public func revoke(deviceID id: Int) async throws(ServerError) -> [Device] {
        try await call {
            switch try await client.revokeMyDevice(path: .init(id: id)) {
            case .ok(let response):
                return try response.body.json.devices.map(\.domain)
            case .notFound(let response):
                throw ServerError.notFound(try response.body.json.error)
            case .undocumented(let status, _):
                throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }

    /// A one-time code for someone new, or for another device of this person.
    public func invite(_ kind: Invitation.Kind) async throws(ServerError) -> Invitation {
        try await call {
            let output = try await client.createInvite(
                body: .json(.init(kind: kind == .person ? .person : .device)))
            switch output {
            case .ok(let response):
                let invite = try response.body.json
                return Invitation(code: invite.code, expiresAt: invite.expiresAt)
            case .undocumented(let status, _):
                throw ServerError.invalidResponse("HTTP \(status)")
            }
        }
    }
}

extension Components.Schemas.Device {
    var domain: Device {
        Device(id: id, name: name, createdAt: createdAt, lastUsedAt: lastUsedAt)
    }
}

extension Components.Schemas.Actor {
    var domain: Person { Person(name: name) }
}

extension Components.Schemas.SignedIn {
    var domain: SignedInAs { SignedInAs(person: actor.domain, device: device.domain) }
}

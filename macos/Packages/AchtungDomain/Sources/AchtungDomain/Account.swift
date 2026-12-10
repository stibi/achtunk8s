import Foundation

// Signing in to a server (ADR 0028). Identity lives on the server; a device enrols once
// with an invite code and then sends the token it got. Platform-free, so other clients
// can copy the flow.

/// Someone who did something on the server, as it names them.
public struct Person: Sendable, Hashable {
    public let name: String

    public init(name: String) {
        self.name = name
    }
}

/// One signed-in device of a person: this Mac, or another of theirs.
public struct Device: Sendable, Hashable, Identifiable {
    public let id: Int
    public let name: String
    public let createdAt: Date
    /// Accurate to a minute.
    public let lastUsedAt: Date

    public init(id: Int, name: String, createdAt: Date, lastUsedAt: Date) {
        self.id = id
        self.name = name
        self.createdAt = createdAt
        self.lastUsedAt = lastUsedAt
    }
}

/// Who this device is signed in as.
public struct SignedInAs: Sendable, Hashable {
    public let person: Person
    public let device: Device

    public init(person: Person, device: Device) {
        self.person = person
        self.device = device
    }
}

/// What the server says about signing in (`GET /api/me`).
public enum ServerAccount: Sendable, Hashable {
    /// A server from before sign-in: everything works without it.
    case unsupported
    /// Sign-in is offered but not required yet (the rollout), and this device isn't.
    case anonymous
    /// This device is signed in; `required` says whether the server insists on it.
    case signedIn(SignedInAs, required: Bool)
}

/// A one-time code from an invitation, as the person types it.
public enum InviteCode {
    /// Crockford's base32, as the server makes them.
    private static let alphabet = Set("0123456789ABCDEFGHJKMNPQRSTVWXYZ")

    /// Whether `typed` has the shape of a code: 16 characters once spaces and dashes are
    /// gone, ignoring case, O read as 0 and I or L as 1, as the server reads it. It says
    /// nothing about whether the server knows the code.
    public static func isComplete(_ typed: String) -> Bool {
        let characters = typed.uppercased()
            .filter { !$0.isWhitespace && $0 != "-" }
            .map { character -> Character in
                switch character {
                case "O": "0"
                case "I", "L": "1"
                default: character
                }
            }
        return characters.count == 16 && characters.allSatisfy(alphabet.contains)
    }
}

/// Where this device stands with the server, which decides what the window shows.
public enum SignInState: Sendable, Hashable {
    /// Not known yet: the first answer will tell.
    case unknown
    /// The server has no sign-in: everything as before.
    case notOffered
    /// The server offers sign-in but doesn't require it yet; the inbox works anonymously.
    case optional
    case signedIn(SignedInAs)
    /// The server refused this device: the sign-in screen, and no polling until then.
    case needed(Reason)

    public enum Reason: Sendable, Hashable {
        /// Never signed in here.
        case firstTime
        /// It was, and the server no longer accepts its token: revoked, or the server's
        /// database was reset.
        case signedOut
    }

    /// Whether the window shows the sign-in screen instead of the inbox.
    public var needsSignIn: Bool {
        if case .needed = self { true } else { false }
    }

    /// After the server answered `GET /api/me`.
    public static func from(_ account: ServerAccount) -> Self {
        switch account {
        case .unsupported: .notOffered
        case .anonymous: .optional
        case .signedIn(let signedIn, _): .signedIn(signedIn)
        }
    }

    /// After the server refused a request (401), with or without a token sent.
    public static func refused(hadToken: Bool) -> Self {
        .needed(hadToken ? .signedOut : .firstTime)
    }
}

/// A one-time code someone made to let a person or a device join; shown once.
public struct Invitation: Sendable, Hashable {
    public enum Kind: Sendable, Hashable {
        /// Someone new joins.
        case person
        /// Another device of the person who made it signs in as them.
        case device
    }

    public let code: String
    public let expiresAt: Date

    public init(code: String, expiresAt: Date) {
        self.code = code
        self.expiresAt = expiresAt
    }
}

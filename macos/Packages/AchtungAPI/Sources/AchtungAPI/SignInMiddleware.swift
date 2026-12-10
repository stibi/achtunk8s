import Foundation
import HTTPTypes
import OpenAPIRuntime

/// Sends the device token with every request (ADR 0028), the change stream included, and
/// turns the server's 401 into `SignedOut`, so no route has to know about signing in. The
/// spec declares 401 on the security scheme, not per route.
struct SignInMiddleware: ClientMiddleware {
    let token: @Sendable () -> String?

    func intercept(
        _ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String,
        next: (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
    ) async throws -> (HTTPResponse, HTTPBody?) {
        var request = request
        if let token = token() {
            request.headerFields[.authorization] = "Bearer \(token)"
        }
        let (response, responseBody) = try await next(request, body, baseURL)
        guard response.status.code == 401 else {
            return (response, responseBody)
        }
        throw SignedOut(message: await Self.message(in: responseBody))
    }

    private struct ErrorBody: Decodable {
        let error: String
    }

    /// The server's `{ "error": … }`, or a plain one.
    private static func message(in body: HTTPBody?) async -> String {
        guard let body, let data = try? await Data(collecting: body, upTo: 1 << 14),
            let decoded = try? JSONDecoder().decode(ErrorBody.self, from: data)
        else {
            return "Sign in to use this server"
        }
        return decoded.error
    }
}

/// A 401, carried through the generated client to `AchtungServer.call`.
struct SignedOut: Error {
    let message: String
}

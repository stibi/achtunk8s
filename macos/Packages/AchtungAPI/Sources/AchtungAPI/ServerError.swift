/// Why a request to the server failed. Each case carries a message for the UI.
public enum ServerError: Error, Equatable, Sendable {
    /// No answer: the server is down, unreachable, or the connection broke.
    case unreachable(String)
    /// The server answered with something that doesn't match `api/openapi.yaml`.
    case invalidResponse(String)
    /// 404: the channel or occurrence doesn't exist (any more).
    case notFound(String)
    /// 400: the server rejected the request, e.g. a cursor it never issued.
    case rejected(String)
    /// 409 or 502 on a silence: the alert can't be silenced (no Alertmanager configured,
    /// or not an Alertmanager alert), or its Alertmanager was unreachable or refused.
    case silenceFailed(String)
    /// 502 on a graph: the instance's metrics backend was unreachable or refused the query.
    case metricsFailed(String)
    /// 401: the server needs this device signed in, or no longer accepts its token
    /// (ADR 0028). Sign in again; retrying won't help.
    case signedOut(String)
}

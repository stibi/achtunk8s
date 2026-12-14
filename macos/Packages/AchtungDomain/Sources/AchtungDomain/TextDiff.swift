import Foundation

// Comparing two versions of the routing file, line by line (ADR 0031).

/// One line of a diff between two texts.
public struct DiffLine: Sendable, Hashable {
    public enum Change: Sendable, Hashable {
        case same
        case added
        case removed
    }

    public let change: Change
    public let text: String

    public init(_ change: Change, _ text: String) {
        self.change = change
        self.text = text
    }

    /// The lines of `old` and `new`, each kept, removed or added, in order: the longest
    /// common subsequence of lines, removals before additions where they meet.
    public static func between(_ old: String, _ new: String) -> [DiffLine] {
        let before = lines(old)
        let after = lines(new)
        // common[old][new]: the longest common run of before[old...] and after[new...].
        var common = Array(
            repeating: Array(repeating: 0, count: after.count + 1), count: before.count + 1)
        for old in stride(from: before.count - 1, through: 0, by: -1) {
            for new in stride(from: after.count - 1, through: 0, by: -1) {
                common[old][new] =
                    before[old] == after[new]
                    ? common[old + 1][new + 1] + 1
                    : max(common[old + 1][new], common[old][new + 1])
            }
        }
        var result: [DiffLine] = []
        var (old, new) = (0, 0)
        while old < before.count || new < after.count {
            if old < before.count, new < after.count, before[old] == after[new] {
                result.append(DiffLine(.same, before[old]))
                (old, new) = (old + 1, new + 1)
            } else if old < before.count,
                new == after.count || common[old + 1][new] >= common[old][new + 1]
            {
                result.append(DiffLine(.removed, before[old]))
                old += 1
            } else {
                result.append(DiffLine(.added, after[new]))
                new += 1
            }
        }
        return result
    }

    /// The diff as a reader wants it, like `git diff`: each change with up to `context`
    /// unchanged lines around it, and the unchanged runs between them folded into a count.
    public static func folded(_ lines: [DiffLine], context: Int = 3) -> [DiffRow] {
        let changed = lines.indices.filter { lines[$0].change != .same }
        var shown = Set<Int>()
        for index in changed {
            shown.formUnion(max(0, index - context)...min(lines.count - 1, index + context))
        }
        var rows: [DiffRow] = []
        var skipped = 0
        for (index, line) in lines.enumerated() {
            if shown.contains(index) {
                if skipped > 0 { rows.append(.skipped(skipped)) }
                skipped = 0
                rows.append(.line(line))
            } else {
                skipped += 1
            }
        }
        if skipped > 0 { rows.append(.skipped(skipped)) }
        return rows
    }

    private static func lines(_ text: String) -> [String] {
        var lines = text.components(separatedBy: "\n")
        if lines.last == "" { lines.removeLast() }
        return lines
    }
}

/// A row of a folded diff: a line, or a run of unchanged lines left out.
public enum DiffRow: Sendable, Hashable {
    case line(DiffLine)
    case skipped(Int)
}

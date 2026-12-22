import Foundation
import SwiftUI

enum MarkdownColumnAlignment: Hashable, Sendable {
    case leading
    case center
    case trailing

    var horizontalAlignment: HorizontalAlignment {
        switch self {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }

    var textAlignment: TextAlignment {
        switch self {
        case .leading: .leading
        case .center: .center
        case .trailing: .trailing
        }
    }

    var frameAlignment: Alignment {
        switch self {
        case .leading: .topLeading
        case .center: .top
        case .trailing: .topTrailing
        }
    }
}

struct MarkdownListItem: Identifiable, Hashable, Sendable {
    let id: Int
    let taskChecked: Bool?
    let inline: String?
    let blocks: [MarkdownBlock]?
}

indirect enum MarkdownBlock: Identifiable, Hashable, Sendable {
    case paragraph(id: Int, text: String)
    case heading(id: Int, level: Int, text: String)
    case code(id: Int, language: String, code: String)
    case blockquote(id: Int, blocks: [MarkdownBlock])
    case list(id: Int, ordered: Bool, start: Int, items: [MarkdownListItem])
    case table(id: Int, headers: [String], alignments: [MarkdownColumnAlignment], rows: [[String]])
    case thematicBreak(id: Int)

    var id: Int {
        switch self {
        case .paragraph(let id, _): id
        case .heading(let id, _, _): id
        case .code(let id, _, _): id
        case .blockquote(let id, _): id
        case .list(let id, _, _, _): id
        case .table(let id, _, _, _): id
        case .thematicBreak(let id): id
        }
    }
}

enum SummonMarkdown {
    private static let maxBlockDepth = 8

    // MARK: - Block Parsing

    static func parseBlocks(_ raw: String, depth: Int = 0) -> [MarkdownBlock] {
        let normalized = raw
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var blocks: [MarkdownBlock] = []
        var i = 0
        var nextID = 0

        while i < lines.count {
            let line = lines[i]

            if isBlank(line) {
                i += 1
                continue
            }

            if let fence = parseFenceOpen(line) {
                blocks.append(readFence(fence, lines: lines, index: &i, id: nextID))
                nextID += 1
                continue
            }

            if let heading = parseHeading(line) {
                blocks.append(.heading(id: nextID, level: heading.level, text: heading.text))
                nextID += 1
                i += 1
                continue
            }

            if isThematicBreak(line) {
                blocks.append(.thematicBreak(id: nextID))
                nextID += 1
                i += 1
                continue
            }

            if parseBlockquoteLine(line) != nil {
                blocks.append(readQuote(lines, index: &i, depth: depth, id: nextID))
                nextID += 1
                continue
            }

            if i + 1 < lines.count, let tableHead = parseTableHeader(headerLine: line, separatorLine: lines[i + 1]) {
                let rows = readTableRows(lines, index: &i, columns: tableHead.alignments.count)
                blocks.append(.table(id: nextID, headers: tableHead.headers, alignments: tableHead.alignments, rows: rows))
                nextID += 1
                continue
            }

            if matchListItem(line) != nil {
                let parsed = parseListBlock(lines: lines, startIdx: i, depth: depth, blockID: nextID)
                blocks.append(parsed.block)
                nextID += 1
                i = parsed.nextIdx
                continue
            }

            var paraLines = [line]
            i += 1
            while i < lines.count && !isBlank(lines[i]) && !isBlockStart(lines: lines, idx: i) {
                paraLines.append(lines[i])
                i += 1
            }
            blocks.append(.paragraph(id: nextID, text: paraLines.joined(separator: "\n")))
            nextID += 1
        }

        return blocks
    }

    private static func readFence(_ fence: (char: Character, length: Int, language: String),
                                  lines: [String], index i: inout Int, id: Int) -> MarkdownBlock {
        var codeLines: [String] = []
        i += 1
        while i < lines.count && !isFenceClose(lines[i], char: fence.char, minLength: fence.length) {
            codeLines.append(lines[i])
            i += 1
        }
        if i < lines.count && isFenceClose(lines[i], char: fence.char, minLength: fence.length) {
            i += 1
        }
        return .code(id: id, language: fence.language, code: codeLines.joined(separator: "\n"))
    }

    private static func readQuote(_ lines: [String], index i: inout Int, depth: Int, id: Int) -> MarkdownBlock {
        var quoteLines: [String] = []
        while i < lines.count, let inner = parseBlockquoteLine(lines[i]) {
            quoteLines.append(inner)
            i += 1
        }
        let innerJoined = quoteLines.joined(separator: "\n")
        let innerBlocks = depth < maxBlockDepth
            ? parseBlocks(innerJoined, depth: depth + 1)
            : [.paragraph(id: 0, text: innerJoined)]
        return .blockquote(id: id, blocks: innerBlocks)
    }

    private static func readTableRows(_ lines: [String], index i: inout Int, columns colCount: Int) -> [[String]] {
        var rows: [[String]] = []
        i += 2
        while i < lines.count {
            let rowLine = lines[i]
            if isBlank(rowLine) || !rowLine.contains("|") { break }
            if parseFenceOpen(rowLine) != nil || parseHeading(rowLine) != nil || isThematicBreak(rowLine) || parseBlockquoteLine(rowLine) != nil {
                break
            }
            var cells = splitTableRow(rowLine)
            if cells.count < colCount {
                cells.append(contentsOf: Array(repeating: "", count: colCount - cells.count))
            } else if cells.count > colCount {
                let overflow = cells[(colCount - 1)...].joined(separator: " | ")
                cells = Array(cells.prefix(colCount - 1)) + [overflow]
            }
            rows.append(cells)
            i += 1
        }
        return rows
    }

    // MARK: - Block Helpers

    private static func isBlank(_ line: String) -> Bool {
        line.allSatisfy { $0 == " " || $0 == "\t" }
    }

    private static func countLeadingSpaces(_ line: String) -> Int {
        var count = 0
        for ch in line {
            if ch == " " { count += 1 } else { break }
        }
        return count
    }

    private static func parseFenceOpen(_ line: String) -> (char: Character, length: Int, language: String)? {
        let spaces = countLeadingSpaces(line)
        guard spaces <= 3 else { return nil }
        let rest = line.dropFirst(spaces)
        guard let first = rest.first, first == "`" || first == "~" else { return nil }
        let fenceLen = rest.prefix(while: { $0 == first }).count
        guard fenceLen >= 3 else { return nil }
        let info = String(rest.dropFirst(fenceLen))
        if first == "`" && info.contains("`") { return nil }
        let lang = info.trimmingCharacters(in: .whitespaces).split(whereSeparator: \.isWhitespace).first.map(String.init) ?? ""
        return (first, fenceLen, lang)
    }

    private static func isFenceClose(_ line: String, char: Character, minLength: Int) -> Bool {
        let spaces = countLeadingSpaces(line)
        guard spaces <= 3 else { return false }
        let rest = line.dropFirst(spaces)
        let run = rest.prefix(while: { $0 == char }).count
        guard run >= minLength else { return false }
        return rest.dropFirst(run).allSatisfy { $0 == " " || $0 == "\t" }
    }

    private static func parseHeading(_ line: String) -> (level: Int, text: String)? {
        let spaces = countLeadingSpaces(line)
        guard spaces <= 3 else { return nil }
        let rest = line.dropFirst(spaces)
        let hashes = rest.prefix(while: { $0 == "#" }).count
        guard hashes >= 1 && hashes <= 6 else { return nil }
        let afterHashes = rest.dropFirst(hashes)
        guard let next = afterHashes.first, next == " " || next == "\t" else { return nil }
        var text = String(afterHashes).trimmingCharacters(in: .whitespaces)
        // Strip optional closing ### preceded by whitespace.
        var end = text.endIndex
        while end > text.startIndex && text[text.index(before: end)] == "#" {
            end = text.index(before: end)
        }
        if end < text.endIndex && (end == text.startIndex || text[text.index(before: end)] == " " || text[text.index(before: end)] == "\t") {
            text = String(text[..<end]).trimmingCharacters(in: .whitespaces)
        }
        guard !text.isEmpty else { return nil }
        return (hashes, text)
    }

    private static func isThematicBreak(_ line: String) -> Bool {
        let spaces = countLeadingSpaces(line)
        guard spaces <= 3 else { return false }
        let rest = line.dropFirst(spaces).filter { $0 != " " && $0 != "\t" }
        guard rest.count >= 3, let first = rest.first, first == "-" || first == "*" || first == "_" else { return false }
        return rest.allSatisfy { $0 == first }
    }

    private static func parseBlockquoteLine(_ line: String) -> String? {
        let spaces = countLeadingSpaces(line)
        guard spaces <= 3 else { return nil }
        let rest = line.dropFirst(spaces)
        guard rest.first == ">" else { return nil }
        let after = rest.dropFirst()
        if after.first == " " { return String(after.dropFirst()) }
        return String(after)
    }

    private static func splitTableRow(_ line: String) -> [String] {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return [] }
        let chars = Array(trimmed)
        let n = chars.count
        var cells: [String] = []
        var current = ""
        var i = 0
        while i < n {
            let ch = chars[i]
            if ch == "\\" && i + 1 < n && chars[i + 1] == "|" {
                current.append("|")
                i += 2
                continue
            }
            if ch == "`" {
                var run = 1
                while i + run < n && chars[i + run] == "`" { run += 1 }
                if let close = MarkdownInlineScanner.findClosingBackticks(chars, start: i + run, count: run) {
                    current.append(String(chars[i..<(close + run)]))
                    i = close + run
                    continue
                }
                current.append(String(chars[i..<(i + run)]))
                i += run
                continue
            }
            if ch == "|" {
                cells.append(current)
                current.removeAll(keepingCapacity: true)
                i += 1
                continue
            }
            current.append(ch)
            i += 1
        }
        cells.append(current)
        if trimmed.hasPrefix("|") && !cells.isEmpty { cells.removeFirst() }
        if trimmed.hasSuffix("|") && !trimmed.hasSuffix("\\|") && !cells.isEmpty { cells.removeLast() }
        return cells.map { $0.trimmingCharacters(in: .whitespaces) }
    }

    private static func parseTableHeader(headerLine: String, separatorLine: String) -> (headers: [String], alignments: [MarkdownColumnAlignment])? {
        guard headerLine.contains("|") && separatorLine.contains("|") else { return nil }
        let headers = splitTableRow(headerLine)
        let sepCells = splitTableRow(separatorLine)
        guard !headers.isEmpty && headers.count == sepCells.count else { return nil }
        var alignments: [MarkdownColumnAlignment] = []
        for cell in sepCells {
            guard !cell.isEmpty else { return nil }
            let left = cell.hasPrefix(":")
            let right = cell.hasSuffix(":")
            let coreStart = left ? cell.index(after: cell.startIndex) : cell.startIndex
            let coreEnd = right && coreStart < cell.endIndex ? cell.index(before: cell.endIndex) : cell.endIndex
            guard coreStart < coreEnd else { return nil }
            let core = cell[coreStart..<coreEnd]
            guard core.allSatisfy({ $0 == "-" }) else { return nil }
            if left && right { alignments.append(.center) }
            else if right { alignments.append(.trailing) }
            else { alignments.append(.leading) }
        }
        return (headers, alignments)
    }

    private struct ListItemMatch {
        let ordered: Bool
        let indent: Int
        let contentIndent: Int
        let start: Int
        let text: String
    }

    private static func matchListItem(_ line: String) -> ListItemMatch? {
        if isThematicBreak(line) { return nil }
        let indent = countLeadingSpaces(line)
        let rest = line.dropFirst(indent)
        guard let first = rest.first else { return nil }

        if first == "-" || first == "*" || first == "+" {
            let afterMarker = rest.dropFirst()
            guard let sp = afterMarker.first, sp == " " || sp == "\t" else { return nil }
            let text = String(afterMarker.drop(while: { $0 == " " || $0 == "\t" }))
            return ListItemMatch(ordered: false, indent: indent, contentIndent: indent + 2, start: 1, text: text)
        }

        if first.isASCII && first.isNumber {
            let digits = rest.prefix(while: { $0.isASCII && $0.isNumber })
            guard digits.count >= 1 && digits.count <= 9 else { return nil }
            let afterDigits = rest.dropFirst(digits.count)
            guard let punct = afterDigits.first, punct == "." || punct == ")" else { return nil }
            let afterPunct = afterDigits.dropFirst()
            guard let sp = afterPunct.first, sp == " " || sp == "\t" else { return nil }
            let text = String(afterPunct.drop(while: { $0 == " " || $0 == "\t" }))
            return ListItemMatch(
                ordered: true,
                indent: indent,
                contentIndent: indent + digits.count + 2,
                start: Int(digits) ?? 1,
                text: text
            )
        }
        return nil
    }

    private static func isBlockStart(lines: [String], idx: Int) -> Bool {
        let line = lines[idx]
        if isBlank(line) { return false }
        if parseFenceOpen(line) != nil { return true }
        if parseHeading(line) != nil { return true }
        if isThematicBreak(line) { return true }
        if parseBlockquoteLine(line) != nil { return true }
        if idx + 1 < lines.count && parseTableHeader(headerLine: line, separatorLine: lines[idx + 1]) != nil { return true }
        if matchListItem(line) != nil { return true }
        return false
    }

    private static func parseListBlock(
        lines: [String],
        startIdx: Int,
        depth: Int,
        blockID: Int
    ) -> (block: MarkdownBlock, nextIdx: Int) {
        let first = matchListItem(lines[startIdx])!
        let ordered = first.ordered
        let baseIndent = first.indent
        let start = first.start
        var items: [MarkdownListItem] = []
        var i = startIdx
        var itemID = 0

        while i < lines.count {
            guard let itemMatch = matchListItem(lines[i]),
                  itemMatch.ordered == ordered,
                  itemMatch.indent >= baseIndent && itemMatch.indent <= baseIndent + 1 else {
                break
            }
            var itemLines = readListItem(lines, index: &i, match: itemMatch, ordered: ordered, baseIndent: baseIndent)

            var taskChecked: Bool? = nil
            if !ordered, let firstLine = itemLines.first {
                if firstLine.hasPrefix("[ ] ") || firstLine.hasPrefix("[ ]\t") {
                    taskChecked = false
                    itemLines[0] = String(firstLine.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                } else if firstLine.hasPrefix("[x] ") || firstLine.hasPrefix("[X] ") || firstLine.hasPrefix("[x]\t") || firstLine.hasPrefix("[X]\t") {
                    taskChecked = true
                    itemLines[0] = String(firstLine.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                }
            }

            let hasSubStructure = isBlockStart(lines: itemLines, idx: 0) || (
                itemLines.count > 1 && (
                    itemLines.contains(where: isBlank) ||
                    (1..<itemLines.count).contains { isBlockStart(lines: itemLines, idx: $0) }
                )
            )
            if hasSubStructure && depth < maxBlockDepth {
                items.append(MarkdownListItem(
                    id: itemID,
                    taskChecked: taskChecked,
                    inline: nil,
                    blocks: parseBlocks(itemLines.joined(separator: "\n"), depth: depth + 1)
                ))
            } else {
                items.append(MarkdownListItem(
                    id: itemID,
                    taskChecked: taskChecked,
                    inline: itemLines.joined(separator: "\n"),
                    blocks: nil
                ))
            }
            itemID += 1
        }

        return (.list(id: blockID, ordered: ordered, start: start, items: items), i)
    }

    private static func readListItem(_ lines: [String], index i: inout Int, match itemMatch: ListItemMatch,
                                     ordered: Bool, baseIndent: Int) -> [String] {
        let contentIndent = itemMatch.contentIndent
        var itemLines = [itemMatch.text]
        i += 1

        while i < lines.count {
            let line = lines[i]
            if isBlank(line) {
                var next = i + 1
                while next < lines.count && isBlank(lines[next]) { next += 1 }
                if next >= lines.count {
                    i = next
                    break
                }
                let nextLine = lines[next]
                let nextIndent = countLeadingSpaces(nextLine)
                if let sibling = matchListItem(nextLine),
                   sibling.ordered == ordered,
                   sibling.indent >= baseIndent && sibling.indent <= baseIndent + 1 {
                    i = next
                    break
                }
                if nextIndent >= baseIndent + 2 {
                    itemLines.append("")
                    i += 1
                    continue
                }
                i = next
                break
            }

            let indent = countLeadingSpaces(line)
            if indent >= baseIndent + 2 {
                let strip = min(indent, contentIndent)
                itemLines.append(String(line.dropFirst(strip)))
                i += 1
                continue
            }

            if isBlockStart(lines: lines, idx: i) { break }
            itemLines.append(String(line.drop(while: { $0 == " " || $0 == "\t" })))
            i += 1
        }
        return itemLines
    }
}

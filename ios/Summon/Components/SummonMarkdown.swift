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
    private static let escapablePunct: Set<Character> = Set("\\`*_{}[]()#+-.!|>~")
    private static let maxBlockDepth = 8
    private static let trailingPunctChars: Set<Character> = Set(".,;:!?。，；：！？）】》")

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
                var codeLines: [String] = []
                i += 1
                while i < lines.count && !isFenceClose(lines[i], char: fence.char, minLength: fence.length) {
                    codeLines.append(lines[i])
                    i += 1
                }
                if i < lines.count && isFenceClose(lines[i], char: fence.char, minLength: fence.length) {
                    i += 1
                }
                blocks.append(.code(id: nextID, language: fence.language, code: codeLines.joined(separator: "\n")))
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
                var quoteLines: [String] = []
                while i < lines.count, let inner = parseBlockquoteLine(lines[i]) {
                    quoteLines.append(inner)
                    i += 1
                }
                let innerJoined = quoteLines.joined(separator: "\n")
                let innerBlocks = depth < maxBlockDepth
                    ? parseBlocks(innerJoined, depth: depth + 1)
                    : [.paragraph(id: 0, text: innerJoined)]
                blocks.append(.blockquote(id: nextID, blocks: innerBlocks))
                nextID += 1
                continue
            }

            if i + 1 < lines.count, let tableHead = parseTableHeader(headerLine: line, separatorLine: lines[i + 1]) {
                let colCount = tableHead.alignments.count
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

    // MARK: - Plain Text / Preview Stripping

    static func stripMarkdown(_ raw: String, singleLine: Bool = true) -> String {
        guard !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return "" }
        let blocks = parseBlocks(raw)
        let lines = blocksToPlainLines(blocks, singleLine: singleLine)
        if singleLine {
            return collapseWhitespace(lines.joined(separator: " "))
        }
        var joined = lines.joined(separator: "\n")
        while joined.contains("\n\n\n") {
            joined = joined.replacingOccurrences(of: "\n\n\n", with: "\n\n")
        }
        return joined.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func blocksToPlainLines(_ blocks: [MarkdownBlock], singleLine: Bool) -> [String] {
        var result: [String] = []
        for block in blocks {
            switch block {
            case .paragraph(_, let text):
                let parts = text
                    .split(separator: "\n", omittingEmptySubsequences: false)
                    .map { stripInline(String($0)).trimmingCharacters(in: .whitespacesAndNewlines) }
                    .filter { !$0.isEmpty }
                if !parts.isEmpty {
                    result.append(parts.joined(separator: singleLine ? " " : "\n"))
                }
            case .heading(_, _, let text):
                let clean = stripInline(text).trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty { result.append(clean) }
            case .thematicBreak:
                break
            case .code(_, let language, let code):
                let clean = code.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty {
                    result.append(singleLine ? collapseWhitespace(clean) : clean)
                } else if !language.isEmpty {
                    result.append("[\(language)]")
                }
            case .blockquote(_, let innerBlocks):
                let inner = blocksToPlainLines(innerBlocks, singleLine: singleLine)
                if !inner.isEmpty {
                    result.append(inner.joined(separator: singleLine ? " " : "\n"))
                }
            case .table(_, let headers, _, let rows):
                let head = headers.map { stripInline($0).trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: " · ")
                if !head.isEmpty { result.append(head) }
                for row in rows {
                    let rowText = row.map { stripInline($0).trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: " · ")
                    if !rowText.isEmpty { result.append(rowText) }
                }
            case .list(_, let ordered, let start, let items):
                var num = start
                for item in items {
                    let body: String
                    if let nested = item.blocks {
                        body = blocksToPlainLines(nested, singleLine: singleLine).joined(separator: singleLine ? " " : "\n")
                    } else {
                        body = collapseWhitespace(stripInline(item.inline ?? ""))
                    }
                    let prefix: String
                    if let checked = item.taskChecked {
                        prefix = checked ? "☑ " : "☐ "
                    } else if ordered {
                        prefix = "\(num). "
                        num += 1
                    } else {
                        prefix = singleLine ? "" : "• "
                    }
                    if !body.isEmpty {
                        result.append(prefix + body)
                    }
                }
            }
        }
        return result
    }

    static func stripInline(_ text: String) -> String {
        let chars = Array(text)
        let n = chars.count
        var out = ""
        var i = 0

        while i < n {
            let ch = chars[i]
            if ch == "\\" && i + 1 < n && escapablePunct.contains(chars[i + 1]) {
                out.append(chars[i + 1])
                i += 2
                continue
            }

            if ch == "`" {
                var run = 1
                while i + run < n && chars[i + run] == "`" { run += 1 }
                if let close = findClosingBackticks(chars, start: i + run, count: run) {
                    var code = String(chars[(i + run)..<close])
                    if code.count >= 2 && code.hasPrefix(" ") && code.hasSuffix(" ") && !code.trimmingCharacters(in: .whitespaces).isEmpty {
                        code = String(code.dropFirst().dropLast())
                    }
                    out.append(code)
                    i = close + run
                    continue
                }
                i += run
                continue
            }

            if ch == "!" && i + 1 < n && chars[i + 1] == "[" {
                if let closeBracket = findMatchingBracket(chars, openIdx: i + 1),
                   closeBracket + 1 < n && chars[closeBracket + 1] == "(",
                   let dest = parseLinkDestination(chars, openParenIdx: closeBracket + 1) {
                    let alt = String(chars[(i + 2)..<closeBracket]).trimmingCharacters(in: .whitespacesAndNewlines)
                    out.append(alt.isEmpty ? "[图片]" : alt)
                    i = dest.endIdx + 1
                    continue
                }
            }

            if ch == "[" {
                if let closeBracket = findMatchingBracket(chars, openIdx: i),
                   closeBracket + 1 < n && chars[closeBracket + 1] == "(",
                   let dest = parseLinkDestination(chars, openParenIdx: closeBracket + 1) {
                    let label = String(chars[(i + 1)..<closeBracket])
                    out.append(stripInline(label.isEmpty ? dest.url : label))
                    i = dest.endIdx + 1
                    continue
                }
            }

            if ch == "~" && i + 1 < n && chars[i + 1] == "~" && i + 2 < n && !isSpace(chars[i + 2]) {
                if let close = findClosingDelimiter(chars, start: i + 2, delim: ["~", "~"], intrawordGuard: false, requireTightClose: true) {
                    out.append(stripInline(String(chars[(i + 2)..<close])))
                    i = close + 2
                    continue
                }
            }

            if ch == "*" || ch == "_" {
                let prev: Character? = i > 0 ? chars[i - 1] : nil
                let isUnderscore = ch == "_"
                if !isUnderscore || !isWordChar(prev) {
                    if i + 3 < n && chars[i + 1] == ch && chars[i + 2] == ch && !isSpace(chars[i + 3]) {
                        if let close3 = findClosingDelimiter(chars, start: i + 3, delim: [ch, ch, ch], intrawordGuard: isUnderscore, requireTightClose: false) {
                            out.append(stripInline(String(chars[(i + 3)..<close3])))
                            i = close3 + 3
                            continue
                        }
                    }
                    if i + 2 < n && chars[i + 1] == ch && chars[i + 2] != ch && !isSpace(chars[i + 2]) {
                        if let close2 = findClosingDelimiter(chars, start: i + 2, delim: [ch, ch], intrawordGuard: isUnderscore, requireTightClose: false) {
                            out.append(stripInline(String(chars[(i + 2)..<close2])))
                            i = close2 + 2
                            continue
                        }
                    }
                    if i + 1 < n && chars[i + 1] != ch && !isSpace(chars[i + 1]) {
                        if let close1 = findClosingDelimiter(chars, start: i + 1, delim: [ch], intrawordGuard: isUnderscore, requireTightClose: true) {
                            out.append(stripInline(String(chars[(i + 1)..<close1])))
                            i = close1 + 1
                            continue
                        }
                    }
                    if !isUnderscore && i + 1 < n && chars[i + 1] == "*" {
                        var run = 2
                        while i + run < n && chars[i + run] == "*" { run += 1 }
                        i += run
                        continue
                    }
                }
            }

            out.append(ch)
            i += 1
        }
        return out
    }

    // MARK: - Inline AttributedString Rendering

    static func attributedInline(
        _ source: String,
        isOwn: Bool,
        codeBackground: Color,
        linkColor: Color
    ) -> AttributedString {
        var result = AttributedString()
        appendInline(
            source,
            into: &result,
            intent: [],
            inLink: false,
            codeBackground: codeBackground,
            linkColor: linkColor,
            isOwn: isOwn
        )
        return result
    }

    private static func appendInline(
        _ text: String,
        into out: inout AttributedString,
        intent: InlinePresentationIntent,
        inLink: Bool,
        codeBackground: Color,
        linkColor: Color,
        isOwn: Bool
    ) {
        let chars = Array(text)
        let n = chars.count
        var i = 0
        var buffer = ""

        func flushBuffer() {
            guard !buffer.isEmpty else { return }
            var piece = AttributedString(buffer)
            if !intent.isEmpty {
                piece.inlinePresentationIntent = intent
            }
            out.append(piece)
            buffer.removeAll(keepingCapacity: true)
        }

        while i < n {
            let ch = chars[i]

            if ch == "\\" && i + 1 < n && escapablePunct.contains(chars[i + 1]) {
                buffer.append(chars[i + 1])
                i += 2
                continue
            }

            if ch == "`" {
                var run = 1
                while i + run < n && chars[i + run] == "`" { run += 1 }
                if let close = findClosingBackticks(chars, start: i + run, count: run) {
                    flushBuffer()
                    var code = String(chars[(i + run)..<close])
                    if code.count >= 2 && code.hasPrefix(" ") && code.hasSuffix(" ") && !code.trimmingCharacters(in: .whitespaces).isEmpty {
                        code = String(code.dropFirst().dropLast())
                    }
                    var piece = AttributedString(" \(code) ")
                    var codeIntent = intent
                    codeIntent.insert(.code)
                    piece.inlinePresentationIntent = codeIntent
                    piece.backgroundColor = codeBackground
                    out.append(piece)
                    i = close + run
                    continue
                }
                buffer.append(String(repeating: "`", count: run))
                i += run
                continue
            }

            if !inLink && ch == "!" && i + 1 < n && chars[i + 1] == "[" {
                if let closeBracket = findMatchingBracket(chars, openIdx: i + 1),
                   closeBracket + 1 < n && chars[closeBracket + 1] == "(",
                   let dest = parseLinkDestination(chars, openParenIdx: closeBracket + 1),
                   let url = safeURL(dest.url) {
                    flushBuffer()
                    let alt = String(chars[(i + 2)..<closeBracket]).trimmingCharacters(in: .whitespacesAndNewlines)
                    var piece = AttributedString(alt.isEmpty ? "查看图片" : alt)
                    if !intent.isEmpty { piece.inlinePresentationIntent = intent }
                    piece.link = url
                    piece.foregroundColor = linkColor
                    piece.underlineStyle = .single
                    out.append(piece)
                    i = dest.endIdx + 1
                    continue
                }
            }

            if !inLink && ch == "[" {
                if let closeBracket = findMatchingBracket(chars, openIdx: i),
                   closeBracket + 1 < n && chars[closeBracket + 1] == "(",
                   let dest = parseLinkDestination(chars, openParenIdx: closeBracket + 1),
                   let url = safeURL(dest.url) {
                    flushBuffer()
                    let label = String(chars[(i + 1)..<closeBracket])
                    var linkPiece = AttributedString()
                    appendInline(
                        label.isEmpty ? dest.url : label,
                        into: &linkPiece,
                        intent: intent,
                        inLink: true,
                        codeBackground: codeBackground,
                        linkColor: linkColor,
                        isOwn: isOwn
                    )
                    linkPiece.link = url
                    linkPiece.foregroundColor = linkColor
                    linkPiece.underlineStyle = .single
                    out.append(linkPiece)
                    i = dest.endIdx + 1
                    continue
                }
            }

            if !inLink && ch == "<" {
                if let closeAngle = chars[(i + 1)...].firstIndex(of: ">"), closeAngle - i <= 2050 {
                    let candidate = String(chars[(i + 1)..<closeAngle])
                    if let url = safeURL(candidate), candidate.lowercased().hasPrefix("http") {
                        flushBuffer()
                        var piece = AttributedString(candidate)
                        if !intent.isEmpty { piece.inlinePresentationIntent = intent }
                        piece.link = url
                        piece.foregroundColor = linkColor
                        piece.underlineStyle = .single
                        out.append(piece)
                        i = closeAngle + 1
                        continue
                    }
                }
            }

            if !inLink && (ch == "h" || ch == "H") {
                if let bare = matchBareURL(chars, start: i), let url = safeURL(bare.url) {
                    flushBuffer()
                    var piece = AttributedString(bare.url)
                    if !intent.isEmpty { piece.inlinePresentationIntent = intent }
                    piece.link = url
                    piece.foregroundColor = linkColor
                    piece.underlineStyle = .single
                    out.append(piece)
                    if !bare.trailing.isEmpty {
                        buffer.append(bare.trailing)
                    }
                    i += bare.totalConsumed
                    continue
                }
            }

            if ch == "~" && i + 1 < n && chars[i + 1] == "~" && i + 2 < n && !isSpace(chars[i + 2]) {
                if let close = findClosingDelimiter(chars, start: i + 2, delim: ["~", "~"], intrawordGuard: false, requireTightClose: true) {
                    flushBuffer()
                    var nextIntent = intent
                    nextIntent.insert(.strikethrough)
                    appendInline(
                        String(chars[(i + 2)..<close]),
                        into: &out,
                        intent: nextIntent,
                        inLink: inLink,
                        codeBackground: codeBackground,
                        linkColor: linkColor,
                        isOwn: isOwn
                    )
                    i = close + 2
                    continue
                }
            }

            if ch == "*" || ch == "_" {
                let prev: Character? = i > 0 ? chars[i - 1] : nil
                let isUnderscore = ch == "_"
                if !isUnderscore || !isWordChar(prev) {
                    if i + 3 < n && chars[i + 1] == ch && chars[i + 2] == ch && !isSpace(chars[i + 3]) {
                        if let close3 = findClosingDelimiter(chars, start: i + 3, delim: [ch, ch, ch], intrawordGuard: isUnderscore, requireTightClose: false) {
                            flushBuffer()
                            var nextIntent = intent
                            nextIntent.insert(.stronglyEmphasized)
                            nextIntent.insert(.emphasized)
                            appendInline(
                                String(chars[(i + 3)..<close3]),
                                into: &out,
                                intent: nextIntent,
                                inLink: inLink,
                                codeBackground: codeBackground,
                                linkColor: linkColor,
                                isOwn: isOwn
                            )
                            i = close3 + 3
                            continue
                        }
                        let close2 = findClosingDelimiter(chars, start: i + 2, delim: [ch, ch], intrawordGuard: isUnderscore, requireTightClose: false)
                        let close1 = findClosingDelimiter(chars, start: i + 1, delim: [ch], intrawordGuard: isUnderscore, requireTightClose: true)
                        if let c2 = close2, close1 == nil || c2 > close1! {
                            flushBuffer()
                            var nextIntent = intent
                            nextIntent.insert(.stronglyEmphasized)
                            appendInline(
                                String(chars[(i + 2)..<c2]),
                                into: &out,
                                intent: nextIntent,
                                inLink: inLink,
                                codeBackground: codeBackground,
                                linkColor: linkColor,
                                isOwn: isOwn
                            )
                            i = c2 + 2
                            continue
                        }
                        if let c1 = close1 {
                            flushBuffer()
                            var nextIntent = intent
                            nextIntent.insert(.emphasized)
                            appendInline(
                                String(chars[(i + 1)..<c1]),
                                into: &out,
                                intent: nextIntent,
                                inLink: inLink,
                                codeBackground: codeBackground,
                                linkColor: linkColor,
                                isOwn: isOwn
                            )
                            i = c1 + 1
                            continue
                        }
                    }

                    if i + 2 < n && chars[i + 1] == ch && chars[i + 2] != ch && !isSpace(chars[i + 2]) {
                        if let close2 = findClosingDelimiter(chars, start: i + 2, delim: [ch, ch], intrawordGuard: isUnderscore, requireTightClose: false) {
                            flushBuffer()
                            var nextIntent = intent
                            nextIntent.insert(.stronglyEmphasized)
                            appendInline(
                                String(chars[(i + 2)..<close2]),
                                into: &out,
                                intent: nextIntent,
                                inLink: inLink,
                                codeBackground: codeBackground,
                                linkColor: linkColor,
                                isOwn: isOwn
                            )
                            i = close2 + 2
                            continue
                        }
                    }

                    if i + 1 < n && chars[i + 1] != ch && !isSpace(chars[i + 1]) {
                        if let close1 = findClosingDelimiter(chars, start: i + 1, delim: [ch], intrawordGuard: isUnderscore, requireTightClose: true) {
                            flushBuffer()
                            var nextIntent = intent
                            nextIntent.insert(.emphasized)
                            appendInline(
                                String(chars[(i + 1)..<close1]),
                                into: &out,
                                intent: nextIntent,
                                inLink: inLink,
                                codeBackground: codeBackground,
                                linkColor: linkColor,
                                isOwn: isOwn
                            )
                            i = close1 + 1
                            continue
                        }
                    }
                }
            }

            buffer.append(ch)
            i += 1
        }
        flushBuffer()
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
                if let close = findClosingBackticks(chars, start: i + run, count: run) {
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

    // MARK: - Inline Scanner Helpers

    private static func isSpace(_ ch: Character) -> Bool {
        ch.isWhitespace || ch.isNewline
    }

    private static func isWordChar(_ ch: Character?) -> Bool {
        guard let ch else { return false }
        return (ch.isASCII && (ch.isLetter || ch.isNumber)) || ch == "_"
    }

    private static func findClosingBackticks(_ chars: [Character], start: Int, count: Int) -> Int? {
        var i = start
        while i < chars.count {
            if chars[i] == "`" {
                var end = i
                while end < chars.count && chars[end] == "`" { end += 1 }
                if end - i == count { return i }
                i = end
            } else {
                i += 1
            }
        }
        return nil
    }

    private static func findMatchingBracket(_ chars: [Character], openIdx: Int) -> Int? {
        var depth = 0
        var i = openIdx
        while i < chars.count {
            let ch = chars[i]
            if ch == "\\" && i + 1 < chars.count {
                i += 2
                continue
            }
            if ch == "`" {
                var run = 1
                while i + run < chars.count && chars[i + run] == "`" { run += 1 }
                if let close = findClosingBackticks(chars, start: i + run, count: run) {
                    i = close + run
                    continue
                }
                i += run
                continue
            }
            if ch == "[" { depth += 1 }
            else if ch == "]" {
                depth -= 1
                if depth == 0 { return i }
            }
            i += 1
        }
        return nil
    }

    private static func parseLinkDestination(_ chars: [Character], openParenIdx: Int) -> (url: String, endIdx: Int)? {
        let n = chars.count
        var i = openParenIdx + 1
        while i < n && (chars[i] == " " || chars[i] == "\t") { i += 1 }
        guard i < n else { return nil }

        if chars[i] == "<" {
            guard let endAngle = chars[(i + 1)...].firstIndex(of: ">") else { return nil }
            let url = String(chars[(i + 1)..<endAngle]).trimmingCharacters(in: .whitespaces)
            var close = endAngle + 1
            while close < n && chars[close] != ")" {
                if chars[close] == "\n" { return nil }
                close += 1
            }
            guard close < n && chars[close] == ")" else { return nil }
            return (url, close)
        }

        var depth = 0
        let urlStart = i
        var urlEnd: Int? = nil
        while i < n {
            let ch = chars[i]
            if ch == "\\" && i + 1 < n {
                i += 2
                continue
            }
            if ch == "\n" { return nil }
            if ch == "(" { depth += 1 }
            else if ch == ")" {
                if depth == 0 {
                    urlEnd = i
                    break
                }
                depth -= 1
            } else if (ch == " " || ch == "\t") && depth == 0 {
                urlEnd = i
                while i < n && chars[i] != ")" {
                    if chars[i] == "\\" && i + 1 < n { i += 2; continue }
                    if chars[i] == "\n" { return nil }
                    i += 1
                }
                guard i < n && chars[i] == ")" else { return nil }
                return (String(chars[urlStart..<urlEnd!]).trimmingCharacters(in: .whitespaces), i)
            }
            i += 1
        }
        guard let end = urlEnd, i < n && chars[i] == ")" else { return nil }
        return (String(chars[urlStart..<end]).trimmingCharacters(in: .whitespaces), i)
    }

    private static func findClosingDelimiter(
        _ chars: [Character],
        start: Int,
        delim: [Character],
        intrawordGuard: Bool,
        requireTightClose: Bool
    ) -> Int? {
        let len = delim.count
        let firstChar = delim[0]
        var i = start
        while i <= chars.count - len {
            let ch = chars[i]
            if ch == "\\" && i + 1 < chars.count {
                i += 2
                continue
            }
            if ch == "`" {
                var run = 1
                while i + run < chars.count && chars[i + run] == "`" { run += 1 }
                if let close = findClosingBackticks(chars, start: i + run, count: run) {
                    i = close + run
                    continue
                }
                i += run
                continue
            }
            var matched = true
            for offset in 0..<len where chars[i + offset] != delim[offset] {
                matched = false
                break
            }
            if matched {
                let prev: Character? = i > 0 ? chars[i - 1] : nil
                let next: Character? = i + len < chars.count ? chars[i + len] : nil
                let insideLonger = (len == 1 && (prev == firstChar || next == firstChar))
                if !insideLonger {
                    let hasContent = chars[start..<i].contains { !isSpace($0) }
                    let tightOk = !requireTightClose || (prev.map { !isSpace($0) } ?? false)
                    let wordOk = !intrawordGuard || !isWordChar(next)
                    if hasContent && tightOk && wordOk { return i }
                }
            }
            i += 1
        }
        return nil
    }

    private static func safeURL(_ raw: String) -> URL? {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return nil }
        let lower = value.lowercased()
        guard lower.hasPrefix("https://") || lower.hasPrefix("http://") else { return nil }
        return URL(string: value)
    }

    private static func matchBareURL(_ chars: [Character], start: Int) -> (url: String, trailing: String, totalConsumed: Int)? {
        let n = chars.count
        guard start + 8 <= n else { return nil }
        let prefix = String(chars[start..<min(start + 8, n)]).lowercased()
        guard prefix.hasPrefix("https://") || prefix.hasPrefix("http://") else { return nil }
        var end = start
        while end < n {
            let c = chars[end]
            if c.isWhitespace || c.isNewline || c == "<" || c == ">" || c == "\"" || c == "'" { break }
            end += 1
        }
        var urlChars = Array(chars[start..<end])
        var trailing = ""
        while let last = urlChars.last, trailingPunctChars.contains(last) {
            trailing.insert(last, at: trailing.startIndex)
            urlChars.removeLast()
        }
        while urlChars.last == ")" {
            let opens = urlChars.filter { $0 == "(" }.count
            let closes = urlChars.filter { $0 == ")" }.count
            if closes > opens {
                trailing.insert(")", at: trailing.startIndex)
                urlChars.removeLast()
            } else {
                break
            }
        }
        let url = String(urlChars)
        guard url.count > 8 else { return nil }
        return (url, trailing, end - start)
    }

    private static func collapseWhitespace(_ value: String) -> String {
        value.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(separator: " ")
    }
}

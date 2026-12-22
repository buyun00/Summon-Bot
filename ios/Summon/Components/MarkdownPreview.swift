import Foundation
import SwiftUI

extension SummonMarkdown {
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
            if ch == "\\" && i + 1 < n && MarkdownInlineScanner.escapablePunct.contains(chars[i + 1]) {
                out.append(chars[i + 1])
                i += 2
                continue
            }

            if ch == "`" {
                var run = 1
                while i + run < n && chars[i + run] == "`" { run += 1 }
                if let close = MarkdownInlineScanner.findClosingBackticks(chars, start: i + run, count: run) {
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
                if let closeBracket = MarkdownInlineScanner.findMatchingBracket(chars, openIdx: i + 1),
                   closeBracket + 1 < n && chars[closeBracket + 1] == "(",
                   let dest = MarkdownInlineScanner.parseLinkDestination(chars, openParenIdx: closeBracket + 1) {
                    let alt = String(chars[(i + 2)..<closeBracket]).trimmingCharacters(in: .whitespacesAndNewlines)
                    out.append(alt.isEmpty ? "[图片]" : alt)
                    i = dest.endIdx + 1
                    continue
                }
            }

            if ch == "[" {
                if let closeBracket = MarkdownInlineScanner.findMatchingBracket(chars, openIdx: i),
                   closeBracket + 1 < n && chars[closeBracket + 1] == "(",
                   let dest = MarkdownInlineScanner.parseLinkDestination(chars, openParenIdx: closeBracket + 1) {
                    let label = String(chars[(i + 1)..<closeBracket])
                    out.append(stripInline(label.isEmpty ? dest.url : label))
                    i = dest.endIdx + 1
                    continue
                }
            }

            if ch == "~" && i + 1 < n && chars[i + 1] == "~" && i + 2 < n && !MarkdownInlineScanner.isSpace(chars[i + 2]) {
                if let close = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 2, delim: ["~", "~"], intrawordGuard: false, requireTightClose: true) {
                    out.append(stripInline(String(chars[(i + 2)..<close])))
                    i = close + 2
                    continue
                }
            }

            if consumePlainEmphasis(chars, index: &i, into: &out) { continue }

            out.append(ch)
            i += 1
        }
        return out
    }

    private static func consumePlainEmphasis(_ chars: [Character], index i: inout Int, into out: inout String) -> Bool {
        let ch = chars[i]
        let n = chars.count
        if ch == "*" || ch == "_" {
            let prev: Character? = i > 0 ? chars[i - 1] : nil
            let isUnderscore = ch == "_"
            if !isUnderscore || !MarkdownInlineScanner.isWordChar(prev) {
                if i + 3 < n && chars[i + 1] == ch && chars[i + 2] == ch && !MarkdownInlineScanner.isSpace(chars[i + 3]) {
                    if let close3 = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 3, delim: [ch, ch, ch], intrawordGuard: isUnderscore, requireTightClose: false) {
                        out.append(stripInline(String(chars[(i + 3)..<close3])))
                        i = close3 + 3
                        return true
                    }
                }
                if i + 2 < n && chars[i + 1] == ch && chars[i + 2] != ch && !MarkdownInlineScanner.isSpace(chars[i + 2]) {
                    if let close2 = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 2, delim: [ch, ch], intrawordGuard: isUnderscore, requireTightClose: false) {
                        out.append(stripInline(String(chars[(i + 2)..<close2])))
                        i = close2 + 2
                        return true
                    }
                }
                if i + 1 < n && chars[i + 1] != ch && !MarkdownInlineScanner.isSpace(chars[i + 1]) {
                    if let close1 = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 1, delim: [ch], intrawordGuard: isUnderscore, requireTightClose: true) {
                        out.append(stripInline(String(chars[(i + 1)..<close1])))
                        i = close1 + 1
                        return true
                    }
                }
                if !isUnderscore && i + 1 < n && chars[i + 1] == "*" {
                    var run = 2
                    while i + run < n && chars[i + run] == "*" { run += 1 }
                    i += run
                    return true
                }
            }
        }
        return false
    }

    private static func collapseWhitespace(_ value: String) -> String {
        value.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(separator: " ")
    }
}

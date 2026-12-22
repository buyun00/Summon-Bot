import Foundation
import SwiftUI

extension SummonMarkdown {
    static func attributedInline(
        _ source: String,
        isOwn: Bool,
        codeBackground: Color,
        linkColor: Color
    ) -> AttributedString {
        var result = AttributedString()
        MarkdownRenderer.appendInline(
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
}

private struct MarkdownRenderer {
    let chars: [Character]
    let intent: InlinePresentationIntent
    let inLink: Bool
    let codeBackground: Color
    let linkColor: Color
    let isOwn: Bool
    var i = 0
    var buffer = ""
    var n: Int { chars.count }

    static func appendInline(
        _ text: String,
        into out: inout AttributedString,
        intent: InlinePresentationIntent,
        inLink: Bool,
        codeBackground: Color,
        linkColor: Color,
        isOwn: Bool
    ) {
        var renderer = MarkdownRenderer(chars: Array(text), intent: intent, inLink: inLink,
                                        codeBackground: codeBackground, linkColor: linkColor, isOwn: isOwn)
        renderer.render(into: &out)
    }

    private mutating func flushBuffer(_ out: inout AttributedString) {
        guard !buffer.isEmpty else { return }
        var piece = AttributedString(buffer)
        if !intent.isEmpty {
            piece.inlinePresentationIntent = intent
        }
        out.append(piece)
        buffer.removeAll(keepingCapacity: true)
    }

    private mutating func render(into out: inout AttributedString) {
        while i < n {
            let ch = chars[i]

            if ch == "\\" && i + 1 < n && MarkdownInlineScanner.escapablePunct.contains(chars[i + 1]) {
                buffer.append(chars[i + 1])
                i += 2
                continue
            }

            if ch == "`" {
                var run = 1
                while i + run < n && chars[i + run] == "`" { run += 1 }
                if let close = MarkdownInlineScanner.findClosingBackticks(chars, start: i + run, count: run) {
                    flushBuffer(&out)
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

            if !inLink && (consumeLink(ch, into: &out) || consumeURL(ch, into: &out)) { continue }
            if consumeStyle(ch, into: &out) { continue }

            buffer.append(ch)
            i += 1
        }
        flushBuffer(&out)
    }

    private mutating func consumeLink(_ ch: Character, into out: inout AttributedString) -> Bool {
        if ch == "!" && i + 1 < n && chars[i + 1] == "[" {
            if let closeBracket = MarkdownInlineScanner.findMatchingBracket(chars, openIdx: i + 1),
               closeBracket + 1 < n && chars[closeBracket + 1] == "(",
               let dest = MarkdownInlineScanner.parseLinkDestination(chars, openParenIdx: closeBracket + 1),
               let url = MarkdownInlineScanner.safeURL(dest.url) {
                flushBuffer(&out)
                let alt = String(chars[(i + 2)..<closeBracket]).trimmingCharacters(in: .whitespacesAndNewlines)
                var piece = AttributedString(alt.isEmpty ? "查看图片" : alt)
                if !intent.isEmpty { piece.inlinePresentationIntent = intent }
                piece.link = url
                piece.foregroundColor = linkColor
                piece.underlineStyle = .single
                out.append(piece)
                i = dest.endIdx + 1
                return true
            }
        }

        if ch == "[" {
            if let closeBracket = MarkdownInlineScanner.findMatchingBracket(chars, openIdx: i),
               closeBracket + 1 < n && chars[closeBracket + 1] == "(",
               let dest = MarkdownInlineScanner.parseLinkDestination(chars, openParenIdx: closeBracket + 1),
               let url = MarkdownInlineScanner.safeURL(dest.url) {
                flushBuffer(&out)
                let label = String(chars[(i + 1)..<closeBracket])
                var linkPiece = AttributedString()
                Self.appendInline(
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
                return true
            }
        }
        return false
    }

    private mutating func consumeURL(_ ch: Character, into out: inout AttributedString) -> Bool {
        if ch == "<" {
            if let closeAngle = chars[(i + 1)...].firstIndex(of: ">"), closeAngle - i <= 2050 {
                let candidate = String(chars[(i + 1)..<closeAngle])
                if let url = MarkdownInlineScanner.safeURL(candidate), candidate.lowercased().hasPrefix("http") {
                    flushBuffer(&out)
                    var piece = AttributedString(candidate)
                    if !intent.isEmpty { piece.inlinePresentationIntent = intent }
                    piece.link = url
                    piece.foregroundColor = linkColor
                    piece.underlineStyle = .single
                    out.append(piece)
                    i = closeAngle + 1
                    return true
                }
            }
        }

        if (ch == "h" || ch == "H") {
            if let bare = MarkdownInlineScanner.matchBareURL(chars, start: i), let url = MarkdownInlineScanner.safeURL(bare.url) {
                flushBuffer(&out)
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
                return true
            }
        }
        return false
    }

    private mutating func appendStyled(through close: Int, width: Int, adding style: InlinePresentationIntent,
                                       into out: inout AttributedString) {
        flushBuffer(&out)
        Self.appendInline(String(chars[(i + width)..<close]), into: &out, intent: intent.union(style),
                          inLink: inLink, codeBackground: codeBackground, linkColor: linkColor, isOwn: isOwn)
        i = close + width
    }

    private mutating func consumeStyle(_ ch: Character, into out: inout AttributedString) -> Bool {
        if ch == "~" && i + 1 < n && chars[i + 1] == "~" && i + 2 < n && !MarkdownInlineScanner.isSpace(chars[i + 2]) {
            if let close = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 2, delim: ["~", "~"], intrawordGuard: false, requireTightClose: true) {
                appendStyled(through: close, width: 2, adding: .strikethrough, into: &out)
                return true
            }
        }

        if ch == "*" || ch == "_" {
            let prev: Character? = i > 0 ? chars[i - 1] : nil
            let isUnderscore = ch == "_"
            if !isUnderscore || !MarkdownInlineScanner.isWordChar(prev) {
                if i + 3 < n && chars[i + 1] == ch && chars[i + 2] == ch && !MarkdownInlineScanner.isSpace(chars[i + 3]) {
                    if let close3 = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 3, delim: [ch, ch, ch], intrawordGuard: isUnderscore, requireTightClose: false) {
                        appendStyled(through: close3, width: 3, adding: [.stronglyEmphasized, .emphasized], into: &out)
                        return true
                    }
                    let close2 = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 2, delim: [ch, ch], intrawordGuard: isUnderscore, requireTightClose: false)
                    let close1 = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 1, delim: [ch], intrawordGuard: isUnderscore, requireTightClose: true)
                    if let c2 = close2, close1 == nil || c2 > close1! {
                        appendStyled(through: c2, width: 2, adding: .stronglyEmphasized, into: &out)
                        return true
                    }
                    if let c1 = close1 {
                        appendStyled(through: c1, width: 1, adding: .emphasized, into: &out)
                        return true
                    }
                }

                if i + 2 < n && chars[i + 1] == ch && chars[i + 2] != ch && !MarkdownInlineScanner.isSpace(chars[i + 2]) {
                    if let close2 = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 2, delim: [ch, ch], intrawordGuard: isUnderscore, requireTightClose: false) {
                        appendStyled(through: close2, width: 2, adding: .stronglyEmphasized, into: &out)
                        return true
                    }
                }

                if i + 1 < n && chars[i + 1] != ch && !MarkdownInlineScanner.isSpace(chars[i + 1]) {
                    if let close1 = MarkdownInlineScanner.findClosingDelimiter(chars, start: i + 1, delim: [ch], intrawordGuard: isUnderscore, requireTightClose: true) {
                        appendStyled(through: close1, width: 1, adding: .emphasized, into: &out)
                        return true
                    }
                }
            }
        }
        return false
    }
}

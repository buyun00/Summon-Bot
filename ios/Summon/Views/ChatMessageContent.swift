import SwiftUI
import UIKit

private enum MessageSegment: Identifiable {
    case text(id: Int, value: String)
    case code(id: Int, language: String, code: String)

    var id: Int {
        switch self {
        case .text(let id, _): id
        case .code(let id, _, _): id
        }
    }

    static func parse(_ source: String) -> [MessageSegment] {
        let lines = source.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        var segments: [MessageSegment] = []
        var textLines: [String] = []
        var codeLines: [String] = []
        var inCode = false
        var language = ""
        var nextID = 0

        func flushText() {
            let joined = textLines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty {
                segments.append(.text(id: nextID, value: joined))
                nextID += 1
            }
            textLines.removeAll()
        }

        for line in lines {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("```") {
                if inCode {
                    segments.append(.code(id: nextID, language: language, code: codeLines.joined(separator: "\n")))
                    nextID += 1
                    codeLines.removeAll()
                    language = ""
                    inCode = false
                } else {
                    flushText()
                    language = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                    inCode = true
                }
            } else if inCode {
                codeLines.append(line)
            } else {
                textLines.append(line)
            }
        }
        if inCode {
            segments.append(.code(id: nextID, language: language, code: codeLines.joined(separator: "\n")))
        } else {
            flushText()
        }
        return segments.isEmpty ? [.text(id: 0, value: source)] : segments
    }
}

@MainActor
private enum MessageContentCache {
    private static var segmentCache: [String: [MessageSegment]] = [:]
    private static var markdownCache: [String: AttributedString] = [:]

    static func segments(for text: String) -> [MessageSegment] {
        if let cached = segmentCache[text] { return cached }
        let parsed = MessageSegment.parse(text)
        if segmentCache.count > 240 { segmentCache.removeAll(keepingCapacity: true) }
        segmentCache[text] = parsed
        return parsed
    }

    static func markdown(for value: String) -> AttributedString? {
        if let cached = markdownCache[value] { return cached }
        guard let parsed = try? AttributedString(
            markdown: value,
            options: AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) else { return nil }
        if markdownCache.count > 240 { markdownCache.removeAll(keepingCapacity: true) }
        markdownCache[value] = parsed
        return parsed
    }
}

struct MessageContentView: View, Equatable {
    let text: String
    let isOwn: Bool
    var mentionTargets: [SummonMentionParser.Target] = []

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.text == rhs.text && lhs.isOwn == rhs.isOwn && lhs.mentionTargets == rhs.mentionTargets
    }

    var body: some View {
        let segments = MessageContentCache.segments(for: text)
        VStack(alignment: .leading, spacing: 10) {
            ForEach(segments) { segment in
                switch segment {
                case .text(_, let value):
                    markdownText(value)
                        .foregroundStyle(isOwn ? SummonTheme.userBubbleText : Color.primary)
                        .textSelection(.enabled)
                case .code(_, let language, let code):
                    CodeBlockCard(language: language, code: code)
                }
            }
        }
    }

    @ViewBuilder
    private func markdownText(_ value: String) -> some View {
        let base = MessageContentCache.markdown(for: value) ?? AttributedString(value)
        if !mentionTargets.isEmpty && (value.contains("@") || value.contains("＠")) {
            Text(highlightMentions(in: base))
        } else {
            Text(base)
        }
    }

    private func highlightMentions(in source: AttributedString) -> AttributedString {
        var result = source
        let plain = String(result.characters)
        let matches = SummonMentionParser.findMatches(in: plain, targets: mentionTargets)
        guard !matches.isEmpty else { return result }
        for match in matches {
            guard let stringRange = Range(match.range, in: plain) else { continue }
            let startOffset = plain.distance(from: plain.startIndex, to: stringRange.lowerBound)
            let charCount = plain.distance(from: stringRange.lowerBound, to: stringRange.upperBound)
            let lower = result.index(result.startIndex, offsetByCharacters: startOffset)
            let upper = result.index(lower, offsetByCharacters: charCount)
            let attrRange = lower..<upper
            if isOwn {
                result[attrRange].foregroundColor = Color.white
                result[attrRange].backgroundColor = Color.white.opacity(0.18)
            } else {
                result[attrRange].foregroundColor = Color(summonHex: match.colorHex)
            }
            result[attrRange].inlinePresentationIntent = .stronglyEmphasized
        }
        return result
    }
}

private struct CodeBlockCard: View {
    let language: String
    let code: String
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(language.isEmpty ? "代码" : language.uppercased())
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    UIPasteboard.general.string = code
                    copied = true
                    Task {
                        try? await Task.sleep(for: .milliseconds(1400))
                        copied = false
                    }
                } label: {
                    Label(copied ? "已复制" : "复制", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(copied ? SummonTheme.ok : .secondary)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .overlay(alignment: .bottom) {
                Rectangle().fill(SummonTheme.hairline).frame(height: 0.6)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(.system(size: 13, design: .monospaced))
                    .foregroundStyle(.primary)
                    .textSelection(.enabled)
                    .padding(12)
            }
        }
        .background(SummonTheme.codeBackground, in: RoundedRectangle(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
    }
}

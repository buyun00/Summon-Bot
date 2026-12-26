import SwiftUI
import UIKit

@MainActor
private enum MessageContentCache {
    private static var blockCache: [String: [MarkdownBlock]] = [:]

    static func blocks(for text: String) -> [MarkdownBlock] {
        if let cached = blockCache[text] { return cached }
        let parsed = SummonMarkdown.parseBlocks(text)
        let resolved = parsed.isEmpty ? [.paragraph(id: 0, text: text)] : parsed
        if blockCache.count > 240 { blockCache.removeAll(keepingCapacity: true) }
        blockCache[text] = resolved
        return resolved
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
        let blocks = MessageContentCache.blocks(for: text)
        MarkdownBlocksView(blocks: blocks, isOwn: isOwn, mentionTargets: mentionTargets, listDepth: 0)
    }
}

private struct MarkdownBlocksView: View {
    let blocks: [MarkdownBlock]
    let isOwn: Bool
    let mentionTargets: [SummonMentionParser.Target]
    let listDepth: Int

    private var foregroundColor: Color {
        isOwn ? SummonTheme.userBubbleText : Color.primary
    }

    private var secondaryColor: Color {
        isOwn ? SummonTheme.userBubbleText.opacity(0.75) : Color.secondary
    }

    private var inlineCodeBg: Color {
        isOwn ? Color.white.opacity(0.14) : Color.primary.opacity(0.07)
    }

    private var linkColor: Color {
        isOwn ? SummonTheme.userBubbleText : Color.accentColor
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(blocks) { block in
                blockView(block)
            }
        }
    }

    @ViewBuilder
    private func blockView(_ block: MarkdownBlock) -> some View {
        switch block {
        case .paragraph(_, let value):
            inlineText(value)
                .foregroundStyle(foregroundColor)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)

        case .heading(_, let level, let value):
            VStack(alignment: .leading, spacing: 4) {
                inlineText(value)
                    .summonFont(headingStyle(level), weight: .semibold)
                    .foregroundStyle(level >= 5 ? secondaryColor : foregroundColor)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                if level <= 2 {
                    Rectangle()
                        .fill(isOwn ? Color.white.opacity(0.18) : SummonTheme.hairline)
                        .frame(height: 0.7)
                }
            }
            .padding(.top, level <= 2 ? 4 : 2)

        case .code(_, let language, let code):
            CodeBlockCard(language: language, code: code)

        case .blockquote(_, let inner):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(isOwn ? Color.white.opacity(0.45) : Color.secondary.opacity(0.5))
                    .frame(width: 3)
                MarkdownBlocksView(blocks: inner, isOwn: isOwn, mentionTargets: mentionTargets, listDepth: listDepth)
                    .opacity(0.9)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(
                isOwn ? Color.white.opacity(0.08) : SummonTheme.quoteBackground,
                in: RoundedRectangle(cornerRadius: 8)
            )

        case .list(_, let ordered, let start, let items):
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        listMarker(ordered: ordered, number: start + idx, taskChecked: item.taskChecked)
                        if let nested = item.blocks {
                            MarkdownBlocksView(
                                blocks: nested,
                                isOwn: isOwn,
                                mentionTargets: mentionTargets,
                                listDepth: listDepth + 1
                            )
                        } else {
                            inlineText(item.inline ?? "")
                                .foregroundStyle(foregroundColor)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                        }
                    }
                }
            }
            .padding(.leading, listDepth > 0 ? 4 : 0)

        case .table(_, let headers, let alignments, let rows):
            MarkdownTableView(
                headers: headers,
                alignments: alignments,
                rows: rows,
                isOwn: isOwn,
                mentionTargets: mentionTargets
            )

        case .thematicBreak:
            Rectangle()
                .fill(isOwn ? Color.white.opacity(0.22) : SummonTheme.hairline)
                .frame(height: 1)
                .padding(.vertical, 3)
        }
    }

    @ViewBuilder
    private func listMarker(ordered: Bool, number: Int, taskChecked: Bool?) -> some View {
        if let checked = taskChecked {
            Image(systemName: checked ? "checkmark.square.fill" : "square")
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(checked ? SummonTheme.ok : secondaryColor)
                .frame(width: 18, alignment: .center)
        } else if ordered {
            Text("\(number).")
                .font(.body.monospacedDigit())
                .foregroundStyle(secondaryColor)
                .frame(minWidth: 20, alignment: .trailing)
        } else {
            let bullet = listDepth == 0 ? "•" : (listDepth == 1 ? "◦" : "▪")
            Text(bullet)
                .foregroundStyle(secondaryColor)
                .frame(width: 14, alignment: .center)
        }
    }

    private func headingStyle(_ level: Int) -> Font.TextStyle {
        switch level {
        case 1: .title3
        case 2: .headline
        case 3: .callout
        case 4: .subheadline
        default: .footnote
        }
    }

    private func inlineText(_ value: String) -> Text {
        let base = SummonMarkdown.attributedInline(
            value,
            isOwn: isOwn,
            codeBackground: inlineCodeBg,
            linkColor: linkColor
        )
        if !mentionTargets.isEmpty && (value.contains("@") || value.contains("＠")) {
            return Text(highlightMentions(in: base, isOwn: isOwn, mentionTargets: mentionTargets))
        }
        return Text(base)
    }
}

private struct MarkdownTableView: View {
    let headers: [String]
    let alignments: [MarkdownColumnAlignment]
    let rows: [[String]]
    let isOwn: Bool
    let mentionTargets: [SummonMentionParser.Target]

    private var borderColor: Color {
        isOwn ? Color.white.opacity(0.18) : SummonTheme.bubbleStroke
    }

    private var headerBg: Color {
        isOwn ? Color.white.opacity(0.10) : Color.primary.opacity(0.05)
    }

    private var stripeBg: Color {
        isOwn ? Color.white.opacity(0.04) : Color.primary.opacity(0.022)
    }

    private var cardBg: Color {
        isOwn ? Color.white.opacity(0.05) : SummonTheme.surfaceElevated.opacity(0.55)
    }

    private var textColor: Color {
        isOwn ? SummonTheme.userBubbleText : Color.primary
    }

    private var inlineCodeBg: Color {
        isOwn ? Color.white.opacity(0.14) : Color.primary.opacity(0.07)
    }

    private var linkColor: Color {
        isOwn ? SummonTheme.userBubbleText : Color.accentColor
    }

    private var columnWidths: [CGFloat] {
        let colCount = max(headers.count, rows.map(\.count).max() ?? 0)
        guard colCount > 0 else { return [] }
        return (0..<colCount).map { col in
            var maxUnits: CGFloat = 6
            let samples = [col < headers.count ? headers[col] : ""] + rows.map { col < $0.count ? $0[col] : "" }
            for sample in samples {
                var units: CGFloat = 0
                for scalar in sample.unicodeScalars {
                    units += scalar.value > 0x7F ? 1.85 : 1.0
                }
                if units > maxUnits { maxUnits = units }
            }
            return min(230, max(84, maxUnits * 7.6 + 24))
        }
    }

    var body: some View {
        let widths = columnWidths
        ScrollView(.horizontal, showsIndicators: true) {
            Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
                GridRow {
                    ForEach(Array(headers.enumerated()), id: \.offset) { col, cell in
                        let align = col < alignments.count ? alignments[col] : .leading
                        let width = col < widths.count ? widths[col] : 120
                        cellView(cell, isHeader: true, alignment: align, width: width)
                            .overlay(alignment: .trailing) {
                                if col < headers.count - 1 {
                                    Rectangle().fill(borderColor).frame(width: 0.6)
                                }
                            }
                    }
                }
                .background(headerBg)

                ForEach(Array(rows.enumerated()), id: \.offset) { rowIdx, row in
                    Rectangle()
                        .fill(borderColor)
                        .frame(height: 0.6)
                        .gridCellUnsizedAxes(.horizontal)
                    GridRow {
                        ForEach(Array(row.enumerated()), id: \.offset) { col, cell in
                            let align = col < alignments.count ? alignments[col] : .leading
                            let width = col < widths.count ? widths[col] : 120
                            cellView(cell, isHeader: false, alignment: align, width: width)
                                .overlay(alignment: .trailing) {
                                    if col < row.count - 1 {
                                        Rectangle().fill(borderColor).frame(width: 0.6)
                                    }
                                }
                        }
                    }
                    .background(rowIdx % 2 == 1 ? stripeBg : Color.clear)
                }
            }
        }
        .background(cardBg, in: RoundedRectangle(cornerRadius: 11))
        .clipShape(RoundedRectangle(cornerRadius: 11))
        .overlay {
            RoundedRectangle(cornerRadius: 11).stroke(borderColor, lineWidth: 0.7)
        }
    }

    private func cellView(_ value: String, isHeader: Bool, alignment: MarkdownColumnAlignment, width: CGFloat) -> some View {
        let base = SummonMarkdown.attributedInline(
            value,
            isOwn: isOwn,
            codeBackground: inlineCodeBg,
            linkColor: linkColor
        )
        let styled = (!mentionTargets.isEmpty && (value.contains("@") || value.contains("＠")))
            ? highlightMentions(in: base, isOwn: isOwn, mentionTargets: mentionTargets)
            : base
        return Text(styled)
            .summonFont(.footnote, weight: isHeader ? .semibold : .regular)
            .foregroundStyle(textColor)
            .multilineTextAlignment(alignment.textAlignment)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .frame(width: width, alignment: alignment.frameAlignment)
            .clipped()
            .textSelection(.enabled)
    }
}

private func highlightMentions(
    in source: AttributedString,
    isOwn: Bool,
    mentionTargets: [SummonMentionParser.Target]
) -> AttributedString {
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
        if result[attrRange].link != nil || result[attrRange].inlinePresentationIntent?.contains(.code) == true {
            continue
        }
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

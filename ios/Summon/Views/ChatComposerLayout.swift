import SwiftUI
import UIKit

struct ComposerShellLayout: Layout {
    let expanded: Bool

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard subviews.count >= 3 else { return .zero }
        let width = proposal.width ?? 320
        let input = subviews[0]
        let leading = subviews[1]
        let send = subviews[2]
        let dismiss = subviews.count > 3 ? subviews[3] : nil

        let leadingSize = leading.sizeThatFits(.unspecified)
        let sendSize = send.sizeThatFits(.unspecified)
        let dismissSize = dismiss?.sizeThatFits(.unspecified) ?? .zero

        if expanded {
            let inputWidth = max(40, width - 16)
            let inputSize = input.sizeThatFits(ProposedViewSize(width: inputWidth, height: nil))
            let row2Height = max(leadingSize.height, max(sendSize.height, dismissSize.height))
            return CGSize(width: width, height: 3 + inputSize.height + 6 + row2Height)
        } else {
            let gap: CGFloat = 8
            let inputWidth = max(40, width - leadingSize.width - sendSize.width - gap * 2)
            let inputSize = input.sizeThatFits(ProposedViewSize(width: inputWidth, height: nil))
            let height = max(leadingSize.height, max(sendSize.height, inputSize.height))
            return CGSize(width: width, height: height)
        }
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count >= 3 else { return }
        let input = subviews[0]
        let leading = subviews[1]
        let send = subviews[2]
        let dismiss = subviews.count > 3 ? subviews[3] : nil

        let leadingSize = leading.sizeThatFits(.unspecified)
        let sendSize = send.sizeThatFits(.unspecified)
        let dismissSize = dismiss?.sizeThatFits(.unspecified) ?? .zero

        if expanded {
            let inputWidth = max(40, bounds.width - 16)
            let inputSize = input.sizeThatFits(ProposedViewSize(width: inputWidth, height: nil))
            input.place(
                at: CGPoint(x: bounds.minX + 8, y: bounds.minY + 3),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: inputWidth, height: inputSize.height)
            )
            let row2Y = bounds.minY + 3 + inputSize.height + 6
            let row2Height = max(leadingSize.height, max(sendSize.height, dismissSize.height))
            leading.place(
                at: CGPoint(x: bounds.minX, y: row2Y + (row2Height - leadingSize.height) / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(leadingSize)
            )
            send.place(
                at: CGPoint(x: bounds.maxX - sendSize.width, y: row2Y + (row2Height - sendSize.height) / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(sendSize)
            )
            if let dismiss, dismissSize.width > 0 {
                dismiss.place(
                    at: CGPoint(x: bounds.maxX - sendSize.width - 8 - dismissSize.width, y: row2Y + (row2Height - dismissSize.height) / 2),
                    anchor: .topLeading,
                    proposal: ProposedViewSize(dismissSize)
                )
            }
        } else {
            let gap: CGFloat = 8
            let inputWidth = max(40, bounds.width - leadingSize.width - sendSize.width - gap * 2)
            let inputSize = input.sizeThatFits(ProposedViewSize(width: inputWidth, height: nil))
            leading.place(
                at: CGPoint(x: bounds.minX, y: bounds.midY - leadingSize.height / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(leadingSize)
            )
            input.place(
                at: CGPoint(x: bounds.minX + leadingSize.width + gap, y: bounds.midY - inputSize.height / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(width: inputWidth, height: inputSize.height)
            )
            send.place(
                at: CGPoint(x: bounds.maxX - sendSize.width, y: bounds.midY - sendSize.height / 2),
                anchor: .topLeading,
                proposal: ProposedViewSize(sendSize)
            )
            if let dismiss {
                dismiss.place(at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .topLeading, proposal: ProposedViewSize(width: 0, height: 0))
            }
        }
    }
}

struct InlineMentionTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var isFocused: Bool
    let isExpanded: Bool
    let placeholder: String
    let mentionTargets: [SummonMentionParser.Target]
    let onMentionQueryChange: @MainActor (SummonMentionParser.ActiveQuery?) -> Void
    let onOverflowChange: @MainActor (Bool) -> Void
    let pendingInsert: ChatView.PendingMentionInsert?
    let onPendingInsertHandled: @MainActor () -> Void

    final class MentionUITextView: UITextView {
        let placeholderLabel = UILabel()

        override init(frame: CGRect, textContainer: NSTextContainer?) {
            super.init(frame: frame, textContainer: textContainer)
            placeholderLabel.numberOfLines = 1
            placeholderLabel.lineBreakMode = .byTruncatingTail
            placeholderLabel.textColor = .tertiaryLabel
            placeholderLabel.isUserInteractionEnabled = false
            addSubview(placeholderLabel)
        }

        required init?(coder: NSCoder) {
            fatalError("init(coder:) has not been implemented")
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            let inset = textContainerInset
            let width = max(0, bounds.width - inset.left - inset.right)
            let height = (font?.lineHeight ?? 21) + 2
            placeholderLabel.frame = CGRect(x: inset.left, y: inset.top, width: width, height: height)
        }
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> MentionUITextView {
        let tv = MentionUITextView()
        tv.delegate = context.coordinator
        tv.backgroundColor = .clear
        tv.isScrollEnabled = false
        tv.showsVerticalScrollIndicator = false
        tv.textContainerInset = UIEdgeInsets(top: 4, left: 0, bottom: 4, right: 0)
        tv.textContainer.lineFragmentPadding = 0
        tv.adjustsFontForContentSizeCategory = true
        let baseFont = UIFont.preferredFont(forTextStyle: .body)
        tv.font = baseFont
        tv.textColor = .label
        tv.placeholderLabel.font = baseFont
        tv.placeholderLabel.text = placeholder
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.text = text
        tv.placeholderLabel.isHidden = !text.isEmpty
        context.coordinator.applyMentionStyling(to: tv)
        return tv
    }

    func updateUIView(_ uiView: MentionUITextView, context: Context) {
        context.coordinator.parent = self
        if uiView.placeholderLabel.text != placeholder {
            uiView.placeholderLabel.text = placeholder
        }
        let baseFont = UIFont.preferredFont(forTextStyle: .body)
        if uiView.font != baseFont {
            uiView.font = baseFont
            uiView.placeholderLabel.font = baseFont
        }
        if let pending = pendingInsert, context.coordinator.lastHandledInsertID != pending.id {
            context.coordinator.lastHandledInsertID = pending.id
            let current = (uiView.text ?? "") as NSString
            let loc = min(max(0, pending.replaceRange.location), current.length)
            var len = min(max(0, pending.replaceRange.length), current.length - loc)
            if loc + len < current.length, current.character(at: loc + len) == 32 {
                len += 1
            }
            let insertion = "@\(pending.botName) "
            let updated = current.replacingCharacters(in: NSRange(location: loc, length: len), with: insertion)
            let nextCaret = loc + (insertion as NSString).length
            uiView.text = updated
            uiView.selectedRange = NSRange(location: nextCaret, length: 0)
            uiView.placeholderLabel.isHidden = !updated.isEmpty
            context.coordinator.applyMentionStyling(to: uiView, force: true)
            context.coordinator.checkOverflow(in: uiView)
            let coordinator = context.coordinator
            let syncText = updated
            Task { @MainActor in
                coordinator.parent.text = syncText
                coordinator.parent.onMentionQueryChange(nil)
                coordinator.parent.onPendingInsertHandled()
            }
        } else if uiView.markedTextRange == nil {
            if uiView.text != text {
                uiView.text = text
                uiView.placeholderLabel.isHidden = !text.isEmpty
                context.coordinator.applyMentionStyling(to: uiView, force: true)
                context.coordinator.checkOverflow(in: uiView)
                if text.isEmpty {
                    let coordinator = context.coordinator
                    Task { @MainActor in coordinator.parent.onMentionQueryChange(nil) }
                }
            } else {
                uiView.placeholderLabel.isHidden = !text.isEmpty
                context.coordinator.applyMentionStyling(to: uiView, force: false)
            }
        }
        if context.coordinator.lastDesiredFocus != isFocused {
            context.coordinator.lastDesiredFocus = isFocused
            if isFocused, !uiView.isFirstResponder, uiView.window != nil {
                uiView.becomeFirstResponder()
            } else if !isFocused, uiView.isFirstResponder {
                uiView.resignFirstResponder()
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: MentionUITextView, context: Context) -> CGSize? {
        let width = proposal.width ?? 280
        let compactWidth = isExpanded ? max(80, width - 68) : width
        context.coordinator.checkOverflow(in: uiView, compactWidth: compactWidth)
        let fitting = uiView.sizeThatFits(CGSize(width: max(width, 40), height: .greatestFiniteMagnitude))
        let lineHeight = uiView.font?.lineHeight ?? 21
        let minHeight = ceil(lineHeight + 8)
        let maxHeight = ceil(lineHeight * 6 + 10)
        let clamped = min(max(fitting.height, minHeight), maxHeight)
        let shouldScroll = fitting.height > maxHeight + 1
        if uiView.isScrollEnabled != shouldScroll {
            uiView.isScrollEnabled = shouldScroll
            uiView.showsVerticalScrollIndicator = shouldScroll
        }
        return CGSize(width: width, height: clamped)
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: InlineMentionTextView
        var lastHandledInsertID: UUID?
        var lastDesiredFocus = false
        private var lastCompactWidth: CGFloat = 0
        private var lastReportedOverflow = false
        private var lastStyledText = ""
        private var lastStyledTargets: [SummonMentionParser.Target] = []

        init(parent: InlineMentionTextView) {
            self.parent = parent
        }

        private func reportOverflow(_ overflows: Bool) {
            guard overflows != lastReportedOverflow else { return }
            lastReportedOverflow = overflows
            let coordinator = self
            Task { @MainActor in
                coordinator.parent.onOverflowChange(overflows)
            }
        }

        func checkOverflow(in textView: UITextView, compactWidth: CGFloat? = nil) {
            if let compactWidth, compactWidth > 40 {
                lastCompactWidth = compactWidth
            }
            let raw = textView.text ?? ""
            if raw.isEmpty {
                reportOverflow(false)
                return
            }
            if raw.contains("\n") {
                reportOverflow(true)
                return
            }
            let measureW = lastCompactWidth - 4
            guard measureW > 40 else { return }
            let size = textView.sizeThatFits(CGSize(width: measureW, height: .greatestFiniteMagnitude))
            let lineHeight = textView.font?.lineHeight ?? 21
            let insetH = textView.textContainerInset.top + textView.textContainerInset.bottom
            reportOverflow(size.height > (lineHeight * 1.45 + insetH))
        }

        func applyMentionStyling(to textView: UITextView, force: Bool = false) {
            guard textView.markedTextRange == nil else { return }
            let raw = textView.text ?? ""
            if !force && raw == lastStyledText && parent.mentionTargets == lastStyledTargets {
                return
            }
            lastStyledText = raw
            lastStyledTargets = parent.mentionTargets
            let baseFont = UIFont.preferredFont(forTextStyle: .body)
            let mentionFont = UIFont.systemFont(ofSize: baseFont.pointSize, weight: .semibold)
            let selected = textView.selectedRange
            let fullRange = NSRange(location: 0, length: textView.textStorage.length)
            textView.textStorage.beginEditing()
            textView.textStorage.addAttributes([.font: baseFont, .foregroundColor: UIColor.label], range: fullRange)
            for match in SummonMentionParser.findMatches(in: raw, targets: parent.mentionTargets) {
                if NSMaxRange(match.range) <= textView.textStorage.length {
                    let color = UIColor(Color(summonHex: match.colorHex))
                    textView.textStorage.addAttributes([.font: mentionFont, .foregroundColor: color], range: match.range)
                }
            }
            textView.textStorage.endEditing()
            textView.typingAttributes = [.font: baseFont, .foregroundColor: UIColor.label]
            if selected.location <= textView.textStorage.length {
                let clampedLen = min(selected.length, textView.textStorage.length - selected.location)
                let nextSel = NSRange(location: selected.location, length: clampedLen)
                if textView.selectedRange != nextSel {
                    textView.selectedRange = nextSel
                }
            }
        }

        func textView(_ textView: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            if text.isEmpty, range.length == 1, textView.markedTextRange == nil {
                let raw = textView.text ?? ""
                let matches = SummonMentionParser.findMatches(in: raw, targets: parent.mentionTargets)
                if let hit = matches.first(where: { NSMaxRange($0.range) == NSMaxRange(range) }) {
                    let ns = raw as NSString
                    let updated = ns.replacingCharacters(in: hit.range, with: "")
                    textView.text = updated
                    textView.selectedRange = NSRange(location: hit.range.location, length: 0)
                    textViewDidChange(textView)
                    return false
                }
            }
            return true
        }

        func textViewDidChange(_ textView: UITextView) {
            let raw = textView.text ?? ""
            if let mentionTV = textView as? MentionUITextView {
                mentionTV.placeholderLabel.isHidden = !raw.isEmpty
            }
            if parent.text != raw {
                parent.text = raw
            }
            if textView.markedTextRange == nil {
                applyMentionStyling(to: textView, force: true)
                let query = SummonMentionParser.detectQuery(in: raw, caretLocation: textView.selectedRange.location)
                parent.onMentionQueryChange(query)
            }
            checkOverflow(in: textView)
        }

        func textViewDidChangeSelection(_ textView: UITextView) {
            guard textView.markedTextRange == nil else { return }
            let raw = textView.text ?? ""
            let query = SummonMentionParser.detectQuery(in: raw, caretLocation: textView.selectedRange.location)
            Task { @MainActor in
                self.parent.onMentionQueryChange(query)
            }
        }

        func textViewDidBeginEditing(_ textView: UITextView) {
            lastDesiredFocus = true
            if !parent.isFocused {
                Task { @MainActor in self.parent.isFocused = true }
            }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            lastDesiredFocus = false
            Task { @MainActor in
                if self.parent.isFocused { self.parent.isFocused = false }
                self.parent.onMentionQueryChange(nil)
            }
        }
    }
}

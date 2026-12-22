import Foundation

enum MarkdownInlineScanner {
    static let escapablePunct: Set<Character> = Set("\\`*_{}[]()#+-.!|>~")
    private static let trailingPunctChars: Set<Character> = Set(".,;:!?。，；：！？）】》")

    static func isSpace(_ ch: Character) -> Bool {
        ch.isWhitespace || ch.isNewline
    }

    static func isWordChar(_ ch: Character?) -> Bool {
        guard let ch else { return false }
        return (ch.isASCII && (ch.isLetter || ch.isNumber)) || ch == "_"
    }

    static func findClosingBackticks(_ chars: [Character], start: Int, count: Int) -> Int? {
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

    static func findMatchingBracket(_ chars: [Character], openIdx: Int) -> Int? {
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

    static func parseLinkDestination(_ chars: [Character], openParenIdx: Int) -> (url: String, endIdx: Int)? {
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

    static func findClosingDelimiter(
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

    static func safeURL(_ raw: String) -> URL? {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return nil }
        let lower = value.lowercased()
        guard lower.hasPrefix("https://") || lower.hasPrefix("http://") else { return nil }
        return URL(string: value)
    }

    static func matchBareURL(_ chars: [Character], start: Int) -> (url: String, trailing: String, totalConsumed: Int)? {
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
}

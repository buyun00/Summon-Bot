import Foundation

enum SummonMentionParser {
    struct Target: Equatable, Sendable {
        let id: String
        let name: String
        let colorHex: String
    }

    struct Match: Equatable, Sendable {
        let botID: String
        let name: String
        let colorHex: String
        let range: NSRange
    }

    struct ActiveQuery: Equatable, Sendable {
        let query: String
        let range: NSRange
    }

    private static func isASCIIWord(_ unit: unichar) -> Bool {
        (unit >= 48 && unit <= 57) || (unit >= 65 && unit <= 90) || (unit >= 97 && unit <= 122) || unit == 95
    }

    private static func isASCIIBeforeAt(_ unit: unichar) -> Bool {
        isASCIIWord(unit) || unit == 46 || unit == 45 // . or -
    }

    private static func isBoundaryAfter(name: String, nextUnit: unichar?) -> Bool {
        guard let nextUnit else { return true }
        if nextUnit == 32 || nextUnit == 9 || nextUnit == 10 || nextUnit == 13 || nextUnit == 0x3000 { return true }
        if let last = name.utf16.last, isASCIIWord(last), isASCIIWord(nextUnit) {
            return false
        }
        return true
    }

    static func findMatches(in text: String, targets: [Target]) -> [Match] {
        guard !text.isEmpty, !targets.isEmpty else { return [] }
        let sorted = targets.filter { !$0.name.isEmpty }.sorted { $0.name.utf16.count > $1.name.utf16.count }
        guard !sorted.isEmpty else { return [] }
        let ns = text as NSString
        let total = ns.length
        var results: [Match] = []
        var i = 0
        while i < total {
            let ch = ns.character(at: i)
            if ch == 0x0040 || ch == 0xFF20 {
                let validBefore = (i == 0) || !isASCIIBeforeAt(ns.character(at: i - 1))
                if validBefore {
                    var matchedTarget: Target?
                    var matchedLen = 0
                    for target in sorted {
                        let nameLen = (target.name as NSString).length
                        if i + 1 + nameLen <= total {
                            let candidateRange = NSRange(location: i + 1, length: nameLen)
                            if ns.substring(with: candidateRange) == target.name {
                                let nextUnit: unichar? = (i + 1 + nameLen < total) ? ns.character(at: i + 1 + nameLen) : nil
                                if isBoundaryAfter(name: target.name, nextUnit: nextUnit) {
                                    matchedTarget = target
                                    matchedLen = nameLen
                                    break
                                }
                            }
                        }
                    }
                    if let target = matchedTarget {
                        results.append(Match(
                            botID: target.id,
                            name: target.name,
                            colorHex: target.colorHex,
                            range: NSRange(location: i, length: 1 + matchedLen)
                        ))
                        i += 1 + matchedLen
                        continue
                    }
                }
            }
            i += 1
        }
        return results
    }

    static func extractMentionIDs(from text: String, targets: [Target]) -> [String] {
        var ids: [String] = []
        for match in findMatches(in: text, targets: targets) {
            if !ids.contains(match.botID) {
                ids.append(match.botID)
            }
        }
        return ids
    }

    static func detectQuery(in text: String, caretLocation: Int) -> ActiveQuery? {
        let ns = text as NSString
        let caret = min(max(0, caretLocation), ns.length)
        guard caret > 0 else { return nil }
        let lowerBound = max(0, caret - 25)
        var i = caret - 1
        while i >= lowerBound {
            let ch = ns.character(at: i)
            if ch == 32 || ch == 9 || ch == 10 || ch == 13 || ch == 0x3000 {
                return nil
            }
            if ch == 0x0040 || ch == 0xFF20 {
                if i > 0 && isASCIIBeforeAt(ns.character(at: i - 1)) {
                    return nil
                }
                let qRange = NSRange(location: i + 1, length: caret - i - 1)
                let query = ns.substring(with: qRange)
                return ActiveQuery(query: query, range: NSRange(location: i, length: caret - i))
            }
            i -= 1
        }
        return nil
    }
}

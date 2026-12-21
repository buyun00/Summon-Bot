import Foundation
import Observation
import UIKit

struct SummonLatestRelease: Sendable, Equatable {
    let version: String
    let buildNumber: Int
}

private struct SummonReleaseManifest: Decodable, Sendable {
    let version: String
    let buildNumber: Int
}

@MainActor
@Observable
final class SummonAppUpdater {
    nonisolated static let githubRepository = "buyun00/Summon-Bot"
    nonisolated static let testFlightURL = URL(string: "https://testflight.apple.com/join/quWXakuV")!

    private(set) var checking = false
    private(set) var checked = false
    private(set) var latest: SummonLatestRelease?
    private(set) var error: String?

    @ObservationIgnored private var lastCheckAt: Date?
    @ObservationIgnored private var checkTask: Task<Void, Never>?
    @ObservationIgnored private let session: URLSession

    var currentVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
    }

    var currentBuildRaw: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
    }

    var currentBuildNumber: Int {
        currentBuildRaw.split(separator: ".").first.flatMap { Int($0) } ?? 0
    }

    var hasUpdate: Bool {
        latest != nil
    }

    init() {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 20
        self.session = URLSession(configuration: config)
    }

    func check(manual: Bool = false) {
        if checking { return }
        if !manual, let lastCheckAt, Date().timeIntervalSince(lastCheckAt) < 4 * 60 * 60 {
            return
        }
        checking = true
        error = nil
        let urlSession = session
        let installedBuild = currentBuildNumber
        let installedVersion = currentVersion
        checkTask?.cancel()
        checkTask = Task { [weak self] in
            do {
                let manifest = try await Self.fetchLatestManifest(session: urlSession)
                guard !Task.isCancelled, let self else { return }
                self.lastCheckAt = Date()
                self.checking = false
                self.checked = true
                if let manifest, Self.isNewer(
                    remoteVersion: manifest.version,
                    remoteBuild: manifest.buildNumber,
                    currentVersion: installedVersion,
                    currentBuild: installedBuild
                ) {
                    self.latest = SummonLatestRelease(version: manifest.version, buildNumber: manifest.buildNumber)
                } else {
                    self.latest = nil
                }
                self.error = nil
            } catch {
                if error is CancellationError { return }
                guard !Task.isCancelled, let self else { return }
                self.checking = false
                if manual {
                    self.error = "暂时无法检查更新，请稍后重试。"
                }
            }
        }
    }

    func openTestFlight() {
        UIApplication.shared.open(Self.testFlightURL, options: [:], completionHandler: nil)
    }

    private nonisolated static func fetchLatestManifest(session: URLSession) async throws -> SummonReleaseManifest? {
        guard let url = URL(string: "https://github.com/\(githubRepository)/releases/latest/download/latest-android-universal.json") else {
            throw URLError(.badURL)
        }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw URLError(.badServerResponse)
        }
        if http.statusCode == 404 {
            return nil
        }
        guard (200..<300).contains(http.statusCode) else {
            throw URLError(.badServerResponse)
        }
        let decoded = try JSONDecoder().decode(SummonReleaseManifest.self, from: data)
        let trimmedVersion = decoded.version.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedVersion.isEmpty, decoded.buildNumber > 0 else {
            throw URLError(.cannotParseResponse)
        }
        return SummonReleaseManifest(version: trimmedVersion, buildNumber: decoded.buildNumber)
    }

    private nonisolated static func isNewer(
        remoteVersion: String,
        remoteBuild: Int,
        currentVersion: String,
        currentBuild: Int
    ) -> Bool {
        if currentBuild > 0 && remoteBuild != currentBuild {
            return remoteBuild > currentBuild
        }
        return compareVersion(remoteVersion, currentVersion) > 0
    }

    private nonisolated static func compareVersion(_ left: String, _ right: String) -> Int {
        let leftParts = left.split(separator: ".").map { Int($0) ?? 0 }
        let rightParts = right.split(separator: ".").map { Int($0) ?? 0 }
        let count = max(leftParts.count, rightParts.count)
        for index in 0..<count {
            let l = index < leftParts.count ? leftParts[index] : 0
            let r = index < rightParts.count ? rightParts[index] : 0
            if l != r { return l - r }
        }
        return 0
    }
}

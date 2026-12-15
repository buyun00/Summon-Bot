import Foundation

let defaultFolderID = "__default__"

struct HomeFolder: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var name: String
    var keys: [String]
}

struct HomeOrganization: Codable, Equatable, Sendable {
    var pinnedKeys: [String] = []
    var hiddenKeys: [String] = []
    var folders: [HomeFolder] = []
    var collapsedFolderIDs: [String] = []

    private static let storagePrefix = "SummonNative.homeOrg.v1."

    init(pinnedKeys: [String] = [], hiddenKeys: [String] = [], folders: [HomeFolder] = [], collapsedFolderIDs: [String] = []) {
        self.pinnedKeys = pinnedKeys
        self.hiddenKeys = hiddenKeys
        self.folders = folders
        self.collapsedFolderIDs = collapsedFolderIDs
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pinnedKeys = try c.decodeIfPresent([String].self, forKey: .pinnedKeys) ?? []
        hiddenKeys = try c.decodeIfPresent([String].self, forKey: .hiddenKeys) ?? []
        folders = try c.decodeIfPresent([HomeFolder].self, forKey: .folders) ?? []
        collapsedFolderIDs = try c.decodeIfPresent([String].self, forKey: .collapsedFolderIDs) ?? []
    }

    static func load(for endpoint: String) -> HomeOrganization {
        let key = storagePrefix + (endpoint.isEmpty ? "default" : endpoint)
        guard let data = UserDefaults.standard.data(forKey: key),
              var saved = try? JSONDecoder().decode(HomeOrganization.self, from: data) else {
            return HomeOrganization()
        }
        saved.collapsedFolderIDs.removeAll { $0 == defaultFolderID }
        return saved
    }

    func save(for endpoint: String) {
        let key = Self.storagePrefix + (endpoint.isEmpty ? "default" : endpoint)
        var persisted = self
        persisted.collapsedFolderIDs.removeAll { $0 == defaultFolderID }
        if let data = try? JSONEncoder().encode(persisted) {
            UserDefaults.standard.set(data, forKey: key)
        }
    }

    func isPinned(_ itemKey: String) -> Bool { pinnedKeys.contains(itemKey) }

    mutating func togglePin(_ itemKey: String) {
        if let idx = pinnedKeys.firstIndex(of: itemKey) { pinnedKeys.remove(at: idx) }
        else {
            hiddenKeys.removeAll { $0 == itemKey }
            pinnedKeys.append(itemKey)
        }
    }

    mutating func setHidden(_ itemKey: String, hidden: Bool) {
        if hidden {
            pinnedKeys.removeAll { $0 == itemKey }
            if !hiddenKeys.contains(itemKey) { hiddenKeys.append(itemKey) }
        } else {
            hiddenKeys.removeAll { $0 == itemKey }
        }
    }

    func folderID(for itemKey: String) -> String? {
        folders.first { $0.keys.contains(itemKey) }?.id
    }

    mutating func move(_ itemKey: String, toFolder folderID: String?) {
        for idx in folders.indices {
            folders[idx].keys.removeAll { $0 == itemKey }
        }
        if let folderID, let idx = folders.firstIndex(where: { $0.id == folderID }) {
            folders[idx].keys.append(itemKey)
        }
    }

    func isCollapsed(_ folderID: String) -> Bool { collapsedFolderIDs.contains(folderID) }

    mutating func toggleCollapsed(_ folderID: String) {
        if let idx = collapsedFolderIDs.firstIndex(of: folderID) { collapsedFolderIDs.remove(at: idx) }
        else { collapsedFolderIDs.append(folderID) }
    }

    @discardableResult
    mutating func createFolder(named rawName: String) -> HomeFolder? {
        let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let folder = HomeFolder(id: UUID().uuidString.lowercased(), name: trimmed, keys: [])
        folders.append(folder)
        return folder
    }

    mutating func renameFolder(id: String, to rawName: String) {
        let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let idx = folders.firstIndex(where: { $0.id == id }) else { return }
        folders[idx].name = trimmed
    }

    mutating func deleteFolder(id: String) {
        folders.removeAll { $0.id == id }
        collapsedFolderIDs.removeAll { $0 == id }
    }
}

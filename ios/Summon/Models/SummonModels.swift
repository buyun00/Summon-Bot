import Foundation

struct SummonAvatar: Codable, Equatable, Sendable {
    var shape: String = "cercle"
    var color: String = "#7D824B"
    var image: String?
    var secondary: String?
    var ink: String?
    var paper: String?
    init(shape: String = "cercle", color: String = "#7D824B", image: String? = nil, secondary: String? = nil, ink: String? = nil, paper: String? = nil) {
        self.shape = shape; self.color = color; self.image = image
        self.secondary = secondary; self.ink = ink; self.paper = paper
    }
}

struct SummonReference: Codable, Hashable, Identifiable, Sendable {
    let kind: String
    let id: String
    let workspaceId: String?
    let filePath: String?

    var path: String? {
        if kind == "workspace_file", let ws = workspaceId, let fp = filePath, !ws.isEmpty, !fp.isEmpty {
            return "/api/workspaces/\(SummonAPIClient.component(ws))/file?path=\(SummonAPIClient.component(fp))"
        }
        let part = SummonAPIClient.component(id)
        switch kind {
        case "session", "conversation": return "/api/executions/\(kind)/\(part)"
        case "file": return "/api/files/\(part)"
        case "room": return "/api/rooms/\(part)"
        case "bot": return "/api/bots/\(part)"
        case "call": return "/api/calls/\(part)"
        case "workspace": return "/api/workspaces/\(part)"
        default: return nil
        }
    }

    var json: SummonJSONValue {
        if kind == "workspace_file", let ws = workspaceId, let fp = filePath {
            return .object(["kind": .string(kind), "workspace_id": .string(ws), "path": .string(fp)])
        }
        return .object(["kind": .string(kind), "id": .string(id)])
    }

    private enum CodingKeys: String, CodingKey {
        case kind, id
        case workspaceId = "workspace_id"
        case filePath = "path"
    }

    init(kind: String, id: String, workspaceId: String? = nil, filePath: String? = nil) {
        self.kind = kind
        self.id = id
        self.workspaceId = workspaceId
        self.filePath = filePath
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        workspaceId = try c.decodeIfPresent(String.self, forKey: .workspaceId)
        filePath = try c.decodeIfPresent(String.self, forKey: .filePath)
        if let decodedId = try c.decodeIfPresent(String.self, forKey: .id), !decodedId.isEmpty {
            id = decodedId
        } else if kind == "workspace_file", let ws = workspaceId, let fp = filePath {
            id = "\(ws):\(fp)"
        } else {
            id = ""
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(kind, forKey: .kind)
        if kind == "workspace_file", let ws = workspaceId, let fp = filePath {
            try c.encode(ws, forKey: .workspaceId)
            try c.encode(fp, forKey: .filePath)
        } else {
            try c.encode(id, forKey: .id)
        }
    }

    init?(_ json: SummonJSONValue) {
        guard let kind = json["kind"].string else { return nil }
        if kind == "workspace_file" {
            guard let ws = json["workspace_id"].string, !ws.isEmpty,
                  let fp = json["path"].string, !fp.isEmpty else { return nil }
            self.init(kind: kind, id: "\(ws):\(fp)", workspaceId: ws, filePath: fp)
            return
        }
        guard let id = json["id"].string, !id.isEmpty else { return nil }
        self.init(kind: kind, id: id)
    }
}

struct SummonBot: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var name: String
    var role_id: String?
    var home_room_id: String?
    var instructions: String?
    var model: SummonJSONValue?
    var revision: Int?
    var enabled: Bool?
    var control: SummonJSONValue?
    var memory_items: [SummonJSONValue]?
    var activity: String?
    var avatar: SummonAvatar?

    var isPaused: Bool { enabled == false || control?["state"].string == "paused" || activity == "paused" }
    var resolvedAvatar: SummonAvatar { avatar ?? SummonAvatar.defaultAvatar(for: id) }
}

struct SummonAttachment: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var name: String
    var mimeType: String?
    var size: Int?
    var revision: Int?
    var url: String?
    var previewUrl: String?
    var unavailable: Bool?
    var staged: Bool?

    var formattedSize: String { size.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) } ?? "" }
    var downloadPath: String {
        if let url, url.hasPrefix("/api/files/") { return url }
        return "/api/attachments/\(SummonAPIClient.component(id))"
    }
    static func isImageFileName(_ name: String) -> Bool {
        let lower = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return lower.hasSuffix(".png") || lower.hasSuffix(".jpg") || lower.hasSuffix(".jpeg")
            || lower.hasSuffix(".webp") || lower.hasSuffix(".gif")
    }
    var isImage: Bool {
        if unavailable == true { return false }
        if let previewUrl, !previewUrl.isEmpty { return true }
        if let mimeType, mimeType.lowercased().hasPrefix("image/") { return true }
        return Self.isImageFileName(name)
    }
    var resolvedPreviewPath: String? {
        guard unavailable != true else { return nil }
        if let previewUrl, !previewUrl.isEmpty { return previewUrl }
        guard isImage else { return nil }
        if let url, url.hasPrefix("/api/files/") {
            return url + (url.contains("?") ? "&" : "?") + "preview=1"
        }
        return "/api/attachments/\(SummonAPIClient.component(id))/preview"
    }
}

struct SummonMessageAck: Codable, Equatable, Sendable, Identifiable {
    var botId: String
    var label: String?
    var at: String?
    var id: String { botId }
}

struct SummonDeliveryMeta: Codable, Equatable, Hashable, Sendable {
    var result_id: String
    var result_revision: Int?

    var resolvedRevision: Int { result_revision ?? 1 }
}

struct SummonMessage: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var roomId: String
    var senderId: String
    var senderName: String?
    var content: String
    var details: String?
    var internalOnly: Bool?
    var attachments: [SummonAttachment]
    var references: [SummonReference]
    var mentions: [String]
    var replyTo: String?
    var taskId: String?
    var clientId: String?
    var createdAt: String?
    var sequence: Int?
    var awaitingReply: Bool?
    var acks: [SummonMessageAck]?
    var prompt: SummonJSONValue?
    var promptResponse: SummonJSONValue?
    var promptAnswer: SummonJSONValue?
    var card: SummonJSONValue? = nil
    var delivery_meta: SummonDeliveryMeta? = nil
    var foldedIntoRoomId: String? = nil
    var detachedFromMessageId: String? = nil

    var effectiveDeliveryMeta: SummonDeliveryMeta? {
        if let delivery_meta { return delivery_meta }
        if let rid = card?["delivery_meta"]["result_id"].string, !rid.isEmpty {
            let rev = card?["delivery_meta"]["result_revision"].int ?? 1
            return SummonDeliveryMeta(result_id: rid, result_revision: rev)
        }
        return nil
    }

    var isOwn: Bool { senderId == "user" }
    var previewText: String {
        if let card {
            let summary = SummonMarkdown.stripMarkdown(card["summary"].string ?? card["title"].string ?? content, singleLine: true)
            if !summary.isEmpty { return summary }
        }
        let text = SummonMarkdown.stripMarkdown(content, singleLine: true)
        if !text.isEmpty { return text }
        if let title = prompt?["title"].string {
            let cleanTitle = SummonMarkdown.stripMarkdown(title, singleLine: true)
            if !cleanTitle.isEmpty { return cleanTitle }
        }
        if let label = prompt?["questions"].array?.first?["label"].string {
            let cleanLabel = SummonMarkdown.stripMarkdown(label, singleLine: true)
            if !cleanLabel.isEmpty { return cleanLabel }
        }
        if !attachments.isEmpty { return "[附件] " + attachments.map(\.name).joined(separator: "、") }
        return references.isEmpty ? "消息" : "共享了引用"
    }
    var stableListID: String { isOwn ? (clientId ?? id) : id }
    var trimmedDetails: String? {
        guard let raw = details?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        return raw
    }
    var isInternalOnly: Bool {
        if card != nil { return false }
        if internalOnly == true { return true }
        return content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && trimmedDetails != nil
            && attachments.isEmpty
            && prompt == nil
            && promptResponse == nil
    }

    init(id: String, roomId: String, senderId: String, content: String, details: String? = nil, internalOnly: Bool? = nil,
         attachments: [SummonAttachment] = [],
         references: [SummonReference] = [], mentions: [String] = [], replyTo: String? = nil, taskId: String? = nil,
         clientId: String? = nil, createdAt: String? = nil, prompt: SummonJSONValue? = nil,
         promptResponse: SummonJSONValue? = nil, promptAnswer: SummonJSONValue? = nil, card: SummonJSONValue? = nil) {
        self.id = id
        self.roomId = roomId
        self.senderId = senderId
        self.content = content
        self.details = details
        self.internalOnly = internalOnly
        self.attachments = attachments
        self.references = references
        self.mentions = mentions
        self.replyTo = replyTo
        self.taskId = taskId
        self.clientId = clientId
        self.createdAt = createdAt
        self.prompt = prompt
        self.promptResponse = promptResponse
        self.promptAnswer = promptAnswer
        self.card = card
    }

    // The previous on-device snapshot stored a single target. Import it as a mention.
    private enum StoredFields: String, CodingKey { case toBotId, internal_only, awaiting_reply }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        roomId = try c.decode(String.self, forKey: .roomId)
        senderId = try c.decodeIfPresent(String.self, forKey: .senderId) ?? "platform"
        senderName = try c.decodeIfPresent(String.self, forKey: .senderName)
        content = try c.decodeIfPresent(String.self, forKey: .content) ?? ""
        details = try c.decodeIfPresent(String.self, forKey: .details)
        let stored = try decoder.container(keyedBy: StoredFields.self)
        internalOnly = try c.decodeIfPresent(Bool.self, forKey: .internalOnly)
            ?? stored.decodeIfPresent(Bool.self, forKey: .internal_only)
        attachments = try c.decodeIfPresent([SummonAttachment].self, forKey: .attachments) ?? []
        references = try c.decodeIfPresent([SummonReference].self, forKey: .references) ?? []
        if let values = try c.decodeIfPresent([String].self, forKey: .mentions) { mentions = values }
        else {
            mentions = try stored.decodeIfPresent(String.self, forKey: .toBotId).map { [$0] } ?? []
        }
        replyTo = try c.decodeIfPresent(String.self, forKey: .replyTo)
        taskId = try c.decodeIfPresent(String.self, forKey: .taskId)
        clientId = try c.decodeIfPresent(String.self, forKey: .clientId)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
        sequence = try c.decodeIfPresent(Int.self, forKey: .sequence)
        awaitingReply = try c.decodeIfPresent(Bool.self, forKey: .awaitingReply)
            ?? stored.decodeIfPresent(Bool.self, forKey: .awaiting_reply)
        acks = try c.decodeIfPresent([SummonMessageAck].self, forKey: .acks)
        prompt = try c.decodeIfPresent(SummonJSONValue.self, forKey: .prompt)
        promptResponse = try c.decodeIfPresent(SummonJSONValue.self, forKey: .promptResponse)
        promptAnswer = try c.decodeIfPresent(SummonJSONValue.self, forKey: .promptAnswer)
        card = try c.decodeIfPresent(SummonJSONValue.self, forKey: .card)
        delivery_meta = try c.decodeIfPresent(SummonDeliveryMeta.self, forKey: .delivery_meta)
        foldedIntoRoomId = try c.decodeIfPresent(String.self, forKey: .foldedIntoRoomId)
        detachedFromMessageId = try c.decodeIfPresent(String.self, forKey: .detachedFromMessageId)
    }
}

struct SummonTaskHandoff: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var sender_id: String
    var sender_name: String?
    var details: String
    var mentions: [String]?
    var created_at: String?
}

struct SummonTaskStep: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var title: String
    var owner: String?
    var status: String
    var note: String?
    var gate_hint: String? = nil
    var updated_at: String?
}

struct SummonTaskProgress: Codable, Equatable, Sendable {
    var done: Int?
    var total: Int?
    var current_step_id: String?
    var current_step_index: Int?
    var current_step_title: String?
    var current_step_owner: String?
    var current_step_status: String?
}

struct SummonTaskMilestone: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var text: String
    var kind: String?
    var at: String?
}

struct SummonTaskAlert: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var severity: String?
    var kind: String?
    var summary: String
    var suggested_action: String?
    var at: String?
    var resolved: Bool?
}

struct SummonTaskGate: Codable, Equatable, Sendable {
    var gate_id: String? = nil
    var gate_revision: Int? = nil
    var stage_id: String? = nil
    var total: Int?
    var current: Int?
    var label: String?
    var reason: String?
    var locked: Bool?

    var isLocked: Bool { locked == true }
}

struct SummonTaskLiveness: Codable, Equatable, Sendable {
    var state: String?
    var has_live_work: Bool?
    var live_session_count: Int?
    var silent_ms: Double?
    var activity_text: String?
}

struct SummonOpenPrompt: Codable, Identifiable, Equatable, Sendable {
    var message_id: String
    var kind: String?
    var title: String?
    var preview: String?
    var task_id: String?
    var sender_id: String?
    var sender_name: String?

    var id: String { message_id }
}

struct SummonRoomWorkWakeup: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var bot_id: String
    var bot_name: String?
    var task_id: String?
    var note: String?
    var interval_ms: Double?
    var next_due: Double?
    var revision: Int?
}

struct SummonRoomWorkSummary: Codable, Equatable, Sendable {
    var visible: Bool?
    var tone: String?
    var live: Bool?
    var title: String?
    var progress: String?
    var detail: String?
    var started_at: Double?
    var silent_ms: Double?
    var rail_pct: Double?

    var isVisible: Bool { visible == true }
    var isLive: Bool { live == true }
    var isWarn: Bool { tone == "warn" }
}

struct SummonRoomWorkState: Codable, Equatable, Sendable {
    var stop_epoch: Int?
    var tasks: [SummonRoomTask]?
    var live_executions: [SummonJSONValue]?
    var active_wakeups: [SummonRoomWorkWakeup]?
    var open_prompts: [SummonOpenPrompt]?
    var summary: SummonRoomWorkSummary?
}

struct SummonRoomTask: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var room_id: String
    var title: String
    var intent: String?
    var done_criteria: String?
    var status: String
    var runtime_status: String?
    var runtime_reason: String?
    var owner_bot_id: String?
    var live_summary: String?
    var live_summary_scope: String? = nil
    var progress: SummonTaskProgress? = nil
    var gate: SummonTaskGate? = nil
    var liveness: SummonTaskLiveness? = nil
    var session_ids: [String]? = nil
    var milestones: [SummonTaskMilestone]?
    var handoffs: [SummonTaskHandoff]?
    var alert: SummonTaskAlert?
    var waiting_reason: String?
    var awaiting_user: Bool? = nil
    var has_prompt: Bool? = nil
    var steps: [SummonTaskStep]
    var stalled: Bool?
    var stall_reason: String?
    var goal_revision: Int? = nil
    var revision: Int?
    var created_at: String?
    var updated_at: String?

    var isStalled: Bool { stalled == true }
    var isWaiting: Bool { status == "waiting" || status == "awaiting_user" }
    var isAwaitingUser: Bool { awaiting_user == true || status == "awaiting_user" || has_prompt == true || steps.contains(where: { $0.status == "awaiting_user" }) }
    var isGateLocked: Bool { gate?.isLocked == true }
    var effectiveRuntimeStatus: String? {
        if let rt = runtime_status, !rt.isEmpty { return rt }
        return nil
    }
    var hasUnresolvedAlert: Bool { alert != nil && alert?.resolved != true }
    var doneCount: Int { steps.filter { $0.status == "done" || $0.status == "skipped" }.count }
    var totalCount: Int { steps.count }
    var currentStep: SummonTaskStep? {
        steps.first { $0.status == "in_progress" }
            ?? steps.first { $0.status == "waiting" || $0.status == "blocked" }
            ?? steps.first { $0.status == "pending" }
            ?? steps.last
    }
    var currentStepIndex: Int {
        guard let active = currentStep, let idx = steps.firstIndex(where: { $0.id == active.id }) else {
            return totalCount
        }
        return idx + 1
    }
}

struct SummonVaultHttpPolicy: Codable, Equatable, Sendable {
    var allowed_hosts: [String]?
    var base_url: String?
}

struct SummonVaultProtection: Codable, Equatable, Sendable {
    var backend: String
    var label: String
}

struct SummonVaultField: Codable, Identifiable, Equatable, Sendable {
    var key: String
    var label: String?
    var value: String?
    var secret: Bool?
    var env_name: String?
    var placeholder: String?
    var has_value: Bool? = nil
    var masked: Bool? = nil
    var keep_existing: Bool? = nil
    var original_key: String? = nil

    var id: String { key }
    var isSecret: Bool { secret != false }
    var displayLabel: String {
        let trimmed = (label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? key : trimmed
    }
}

struct SummonVaultItem: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var name: String
    var category: String?
    var note: String?
    var fields: [SummonVaultField]
    var created_at: String?
    var updated_at: String?
    var http_policy: SummonVaultHttpPolicy? = nil
}

struct SummonRoomWebhook: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var short_id: String?
    var room_id: String
    var name: String
    var mode: String
    var bot_id: String?
    var push_apns: Bool?
    var enabled: Bool
    var instructions: String?
    var token_preview: String?
    var ingest_path: String
    var short_path: String?
    var hub_url: String?
    var trigger_count: Int?
    var last_triggered_at: String?
    var last_status: String?

    func preferredURL(fallbackBase: String) -> String {
        if let hub = hub_url, !hub.isEmpty { return hub }
        let base = fallbackBase.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if let short = short_path, !short.isEmpty {
            return base.isEmpty ? short : base + short
        }
        return base.isEmpty ? ingest_path : base + ingest_path
    }
}

struct SummonWebhookLog: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var at: String?
    var source: String?
    var status: String?
    var http_status: Int?
    var error_code: String?
    var error_message: String?
    var queued_at: String?
    var preview: String?
}

struct SummonPendingPrompt: Codable, Equatable, Sendable {
    var kind: String
    var message_id: String
    var sequence: Int?
    var sender_id: String?
    var sender_name: String?
    var title: String?
    var preview: String?
    var content: String? = nil
    var created_at: String? = nil
    var task_id: String? = nil
    var prompt: SummonJSONValue? = nil
    var count: Int?

    var isStrongConfirm: Bool { ["confirm", "permission", "secret"].contains(kind) }
}

struct SummonWorkspaceRef: Codable, Identifiable, Equatable, Hashable, Sendable {
    var kind: String? = "workspace"
    var id: String
    var name: String
    var path: String
    var write: Bool? = true
}

struct SummonRoomAttention: Codable, Equatable, Sendable {
    var energy: Double?
    var last_evidence_at: String?
    var keep_alive_locked: Bool?
    var promote_suggested: Bool?
}

struct SummonRoom: Codable, Identifiable, Equatable, Sendable {
    var deletable: Bool?
    var archivable: Bool?
    var archived_at: String?
    var room_lifecycle: String? = nil
    var shelved_at: String? = nil
    var shelf_policy: String? = nil
    var attention: SummonRoomAttention? = nil
    var id: String
    var name: String
    var mode: String?
    var members: [String]
    var lead_bot_id: String?
    var room_workspace: SummonWorkspaceRef? = nil
    var attached_workspaces: [SummonWorkspaceRef]? = nil
    var initiative_policy: String? = nil
    var room_presentation: String? = nil
    var auto_title_pending: Bool? = nil
    var pending_prompt: SummonPendingPrompt? = nil
    var pending_prompts: [SummonPendingPrompt]? = nil
    var pins: [SummonReference]?
    var revision: Int?
    var lastMessage: SummonMessage?
    var tasks: [SummonRoomTask]? = nil
    var work_state: SummonRoomWorkState? = nil
    var activities: [SummonRoomActivity]? = nil
    var createdAt: String?
    var updatedAt: String?

    static let summonHubRoomID = "room-default-summon"
    static let botMaintenanceRoomID = "room-default-bot-maintenance"

    var isHub: Bool { id == Self.summonHubRoomID }
    var isMaintenance: Bool { id == Self.botMaintenanceRoomID }
    var resolvedRoomLifecycle: String {
        switch room_lifecycle {
        case "hub", "focus", "project": return room_lifecycle ?? "project"
        default: return isHub ? "hub" : "project"
        }
    }
    var isFocus: Bool { resolvedRoomLifecycle == "focus" }
    var isArchived: Bool { !(archived_at ?? "").isEmpty }
    var isShelved: Bool { !(shelved_at ?? "").isEmpty && !isArchived }
    var resolvedShelfPolicy: String {
        if isHub || isMaintenance { return "pinned" }
        switch shelf_policy {
        case "auto", "pinned", "quiet_background": return shelf_policy ?? "auto"
        default: return "auto"
        }
    }
    var isPinnedByPolicy: Bool { resolvedShelfPolicy == "pinned" && !isHub && !isMaintenance }
    var isProjectPlaybookRoom: Bool { isGroup && !isHub && !isMaintenance && !isFocus }
    var resolvedInitiativePolicy: String {
        switch initiative_policy {
        case "important_only", "ambient", "off": return initiative_policy ?? "important_only"
        default: return isHub ? "ambient" : "important_only"
        }
    }
    var resolvedRoomPresentation: String {
        switch room_presentation {
        case "work", "companion": return room_presentation ?? "work"
        default: return isHub ? "companion" : "work"
        }
    }
    var isCompanion: Bool { resolvedRoomPresentation == "companion" }
    var isGroup: Bool {
        if let mode { return mode != "direct" }
        return members.count != 2 || !members.contains("user")
    }
}

struct SummonDelivery: Codable, Sendable {
    var bot_id: String
    var status: String
    var fast_read_diagnostic: FastReadDiagnostic?

    struct FastReadDiagnostic: Codable, Sendable {
        var message: String
    }
}

struct SummonMessageSummary: Codable, Equatable, Sendable {
    var bot_id: String
    var summary: String
    var updated_at: String?
}

struct SummonRoomActivity: Codable, Equatable, Sendable, Identifiable {
    var bot_id: String
    var phase: String?
    var text: String
    var work_summary: String?
    var execution_ref: SummonReference?
    var started_at: String?
    var updated_at: String?
    var id: String { bot_id }
    var isWorking: Bool { !["waiting_input", "planned"].contains(phase ?? "") }
}

struct SummonOptimisticWork: Equatable, Sendable {
    var botID: String
    var sentMessageID: String
    var startedAt: Date
}

struct SummonReceipt: Decodable, Sendable {
    var message: SummonMessage
    var deliveries: [SummonDelivery]
}

struct SummonUserProfile: Codable, Equatable, Sendable {
    var displayName: String?
    var avatarPath: String?
    var avatarVersion: Int?

    var trimmedDisplayName: String? {
        let trimmed = displayName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }

    var normalizedAvatarPath: String? {
        let trimmed = avatarPath?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }
}

struct SummonFieldSummary: Codable, Equatable, Sendable {
    var active_tensions: Int? = 0
    var open_ideas: Int? = 0

    var badgeCount: Int { (active_tensions ?? 0) + (open_ideas ?? 0) }
}

struct SummonState: Decodable, Sendable {
    var historyEpoch: String?
    var bots: [SummonBot]
    var rooms: [SummonRoom]
    var shelvedRooms: [SummonRoom]?
    var archivedRooms: [SummonRoom]?
    var modelSettings: SummonJSONValue?
    var userProfile: SummonUserProfile?
    var proactiveSettings: SummonJSONValue?
    var openIdeas: [SummonJSONValue]?
    var fieldSummary: SummonFieldSummary?
}

struct SummonRoomSnapshot: Decodable, Sendable {
    var activeExecutions: [SummonJSONValue]?
    var historyEpoch: String?
    var room: SummonRoom
    var messages: [SummonMessage]
    var deliveries: [String: [SummonDelivery]]?
    var summaries: [String: [SummonMessageSummary]]?
    var activities: [SummonRoomActivity]?
    var suspendedRuns: [SummonJSONValue]?
    var tasks: [SummonJSONValue]?
    var work_state: SummonRoomWorkState?
    var taskCursor: String?
    var taskPatches: [SummonTaskCollectionPatch]?
    var messageStates: [String: SummonJSONValue]?
    var cursor: String?
}

struct SummonTaskCollectionPatch: Decodable, Sendable {
    struct Update: Decodable, Sendable {
        let id: String
        let values: [String: SummonJSONValue]
        let removedKeys: [String]
        let lists: [String: SummonTaskCollectionPatch]
    }
    let upserts: [SummonJSONValue]
    let removed: [String]
    let order: [String]?
    let updates: [Update]?

    func apply(to items: [SummonJSONValue]) throws -> [SummonJSONValue] {
        var records: [String: SummonJSONValue] = [:]
        for item in items { if let id = item["id"].string { records[id] = item } }
        for id in removed { records[id] = nil }
        for item in upserts { if let id = item["id"].string { records[id] = item } }
        for update in updates ?? [] {
            guard var record = records[update.id]?.object else { throw CocoaError(.coderValueNotFound) }
            record.merge(update.values) { _, value in value }
            for key in update.removedKeys { record[key] = nil }
            for (key, change) in update.lists { record[key] = .array(try change.apply(to: record[key]?.array ?? [])) }
            records[update.id] = .object(record)
        }
        let ids = order ?? items.compactMap { $0["id"].string }
        return try ids.map { id in
            guard let item = records[id] else { throw CocoaError(.coderValueNotFound) }
            return item
        }
    }
}

struct SummonBootstrap: Decodable, Equatable, Sendable {
    let protocolVersion: Int
    let updating: Bool
    let version: String?
    let releasesUrl: String?

    var ready: Bool { protocolVersion == SummonAPIClient.protocolVersion }

    var notice: String? {
        if updating { return "服务正在更新。草稿和待确认的发送已保留。" }
        if protocolVersion > SummonAPIClient.protocolVersion { return "请在 TestFlight 更新 Summon Bot。" }
        if protocolVersion < SummonAPIClient.protocolVersion { return "正在等待服务更新。草稿和待确认的发送已保留。" }
        return nil
    }
}

struct SummonInputOption: Identifiable {
    let kind: String
    let requestId: String?
    let question: String?
    let choices: [SummonJSONValue]

    var id: String { kind + ":" + (requestId ?? "") }
    var label: String {
        switch kind {
        case "reply": return "回答"
        case "steer": return "运行中补充"
        default: return "发送下一轮输入"
        }
    }

    static func options(_ detail: SummonJSONValue) -> [Self] {
        var result: [Self] = []
        let pending = detail["pending_requests"].array ?? detail["pending_input"].array ?? []
        for req in pending {
            let rid = req["request_id"].string ?? req["id"].string
            let question = req["question"].string ?? req["text"].string ?? req["prompt"].string
            result.append(Self(kind: "reply", requestId: rid, question: question, choices: req["choices"].array ?? []))
        }
        if detail["can_steer"].bool == true {
            result.append(Self(kind: "steer", requestId: nil, question: nil, choices: []))
        }
        if detail["can_continue"].bool == true {
            result.append(Self(kind: "next", requestId: nil, question: nil, choices: []))
        }
        return result
    }
}

struct SummonPendingMessage: Codable, Identifiable, Equatable, Sendable {
    var clientID: String
    var message: SummonMessage
    var status: String
    var error: String?

    var id: String { clientID }
    var roomID: String { message.roomId }
    var content: String { message.content }
    var attachments: [SummonAttachment] { message.attachments }
}

struct SummonHubNode: Codable, Identifiable, Equatable, Sendable {
    var id: String
    var name: String
    var platform: String?
    var hostname: String?
    var online: Bool
    var isLocal: Bool?
    var lastSeenAt: String?
}

struct SummonHubUser: Codable, Equatable, Sendable {
    var id: String
    var username: String
    var displayName: String?
    var role: String?
}

struct SummonHubAuthResponse: Codable, Sendable {
    var user: SummonHubUser
    var token: String?
    var mode: String?
    var localNodeId: String?
}

struct SummonHubNodesResponse: Codable, Sendable {
    var nodes: [SummonHubNode]
}

struct SummonConnectionSettings: Codable, Equatable, Sendable {
    var baseURL: String = ""
    var userName: String = "本地账户"
    var hubUsername: String? = nil
    var activeNodeID: String? = nil
    // The keychain and offline data keep their local identifier when the Hub moves.
    var localStorageID: String? = nil
    var storageKey: String { localStorageID ?? baseURL }
}

enum SummonJSONValue: Codable, Equatable, Sendable {
    case string(String), number(Double), bool(Bool), object([String: SummonJSONValue]), array([SummonJSONValue]), null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let value = try? c.decode(String.self) { self = .string(value) }
        else if let value = try? c.decode(Bool.self) { self = .bool(value) }
        else if let value = try? c.decode(Double.self) { self = .number(value) }
        else if let value = try? c.decode([String: SummonJSONValue].self) { self = .object(value) }
        else { self = .array(try c.decode([SummonJSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let value): try c.encode(value)
        case .number(let value): try c.encode(value)
        case .bool(let value): try c.encode(value)
        case .object(let value): try c.encode(value)
        case .array(let value): try c.encode(value)
        case .null: try c.encodeNil()
        }
    }

    var stringValue: String {
        switch self {
        case .string(let value): return value
        case .number(let value): return String(value)
        case .bool(let value): return String(value)
        case .null: return ""
        case .array(let value): return value.map(\.stringValue).joined(separator: "、")
        case .object(let value):
            for key in ["content", "text", "message", "summary"] {
                if let result = value[key], case .string = result { return result.stringValue }
            }
            guard let data = try? JSONEncoder().encode(self) else { return "" }
            return String(data: data, encoding: .utf8) ?? ""
        }
    }

    subscript(_ key: String) -> SummonJSONValue {
        guard case .object(let value) = self else { return .null }
        return value[key] ?? .null
    }

    var string: String? { if case .string(let value) = self { return value }; return nil }
    var array: [SummonJSONValue]? { if case .array(let value) = self { return value }; return nil }
    var object: [String: SummonJSONValue]? { if case .object(let value) = self { return value }; return nil }
    var bool: Bool? { if case .bool(let value) = self { return value }; return nil }
    var double: Double? {
        guard case .number(let value) = self, value.isFinite else { return nil }
        return value
    }
    var int: Int? {
        guard case .number(let value) = self, value.isFinite,
              value >= Double(Int.min), value < Double(Int.max) else { return nil }
        return Int(value)
    }

    var prettyPrinted: String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        guard let data = try? encoder.encode(self) else { return stringValue }
        return String(data: data, encoding: .utf8) ?? stringValue
    }
}

extension SummonAvatar {
    static func defaultAvatar(for id: String) -> SummonAvatar {
        let shapes = ["cercle","galet","squircle","capsule","triangle","hexagone","nuage","goutte"]
        let colors = ["#7D824B","#B2634F","#597C91","#A87932","#B2634F","#4D5C69","#867399","#648468"]
        var value: UInt32 = 5381
        for character in id.unicodeScalars { value = (value &* 33) ^ character.value }
        let seeded = ["bot-engineer":"squircle", "bot-components":"hexagone", "bot-qa":"nuage"]
        let role = seeded[id] ?? shapes[Int(value % UInt32(shapes.count))]
        return SummonAvatar(shape: role, color: colors[shapes.firstIndex(of: role) ?? 0])
    }
}

enum SummonDate {
    private final class Cache: @unchecked Sendable {
        private let lock = NSLock()
        private let fractional: ISO8601DateFormatter = {
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            return f
        }()
        private let plain = ISO8601DateFormatter()
        private var entries: [String: Date?] = [:]

        func parse(_ value: String) -> Date? {
            lock.lock()
            if let cached = entries[value] {
                lock.unlock()
                return cached
            }
            let parsed = fractional.date(from: value) ?? plain.date(from: value)
            if entries.count >= 2048 {
                entries.removeAll(keepingCapacity: true)
            }
            entries[value] = parsed
            lock.unlock()
            return parsed
        }
    }

    private static let cache = Cache()

    static func parse(_ value: String?) -> Date? {
        guard let value, !value.isEmpty else { return nil }
        return cache.parse(value)
    }
}

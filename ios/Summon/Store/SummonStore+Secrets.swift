import Foundation

extension SummonStore {
    func fetchVault() async throws -> (protection: SummonVaultProtection?, items: [SummonVaultItem]) {
        struct Response: Decodable, Sendable {
            let protection: SummonVaultProtection?
            let items: [SummonVaultItem]
        }
        let res = try await business(Response.self, "/api/vault", "GET", nil)
        return (res.protection, res.items)
    }
    func fetchVaultItems() async throws -> [SummonVaultItem] {
        try await fetchVault().items
    }
    func revealVaultField(id: String, key: String) async throws -> String {
        struct Response: Decodable, Sendable { let value: String }
        let path = "/api/vault/\(SummonAPIClient.component(id))/reveal"
        return try await business(Response.self, path, "POST", .object(["key": .string(key)])).value
    }
    func saveVaultItem(id: String?, name: String, category: String, note: String, fields: [SummonVaultField], allowedHosts: [String]? = nil, baseUrl: String? = nil) async throws -> SummonVaultItem {
        struct Response: Decodable, Sendable { let item: SummonVaultItem }
        let fieldValues: [SummonJSONValue] = fields.map { f in
            var obj: [String: SummonJSONValue] = [
                "key": .string(f.key),
                "label": .string(f.displayLabel),
                "secret": .bool(f.isSecret),
            ]
            if f.keep_existing == true {
                obj["keep_existing"] = .bool(true)
            } else {
                obj["value"] = .string(f.value ?? "")
            }
            if let orig = f.original_key, !orig.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                obj["original_key"] = .string(orig.trimmingCharacters(in: .whitespacesAndNewlines))
            }
            if let env = f.env_name, !env.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                obj["env_name"] = .string(env.trimmingCharacters(in: .whitespacesAndNewlines))
            }
            return .object(obj)
        }
        var payload: [String: SummonJSONValue] = [
            "name": .string(name),
            "category": .string(category),
            "note": .string(note),
            "fields": .array(fieldValues),
        ]
        if let id, !id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["id"] = .string(id.trimmingCharacters(in: .whitespacesAndNewlines))
        }
        if allowedHosts != nil || baseUrl != nil {
            let cleaned = (allowedHosts ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
            let trimmedBase = (baseUrl ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            var policyObj: [String: SummonJSONValue] = [:]
            if !cleaned.isEmpty { policyObj["allowed_hosts"] = .array(cleaned.map(SummonJSONValue.string)) }
            if !trimmedBase.isEmpty { policyObj["base_url"] = .string(trimmedBase) }
            payload["http_policy"] = policyObj.isEmpty ? .null : .object(policyObj)
        }
        return try await business(Response.self, "/api/vault", "POST", .object(payload)).item
    }
    func deleteVaultItem(_ id: String) async throws {
        _ = try await request(path: "/api/vault/\(SummonAPIClient.component(id))", method: "DELETE", body: nil)
    }

    func submitSecretPrompt(_ message: SummonMessage, values: [String: String], selections: [String: [String]],
                            saveToVault: Bool, vaultName: String) async throws {
        let origin = try apiClient(), connection = connectionGeneration
        let originIsLocal = hubNodes.contains { $0.id == origin.nodeID && $0.isLocal == true }
        let key = [origin.nodeID, message.id]
        guard let prompt = message.prompt, beginSecretSubmission(key) else { return }
        defer { endSecretSubmission(key, connection: connection) }
        let target = prompt["secret_target"]
        let kind = target["kind"].string ?? "vault"
        let submission = SecretSubmission(prompt: prompt, kind: kind, values: values, selections: selections)
        let fields = submission.fields
        var receipt: [String: SummonJSONValue] = ["target_kind": .string(kind)]
        var placeholders: [String] = []
        var auth: SummonHubAuthResponse?
        switch kind {
        case "hub_login":
            auth = try await origin.hubLogin(username: fields["username"] ?? "", password: fields["password"] ?? "",
                                             hubURL: fields["hub_url"] ?? target["hub_url"].string)
        case "hub_register":
            auth = try await origin.hubRegister(inviteCode: fields["invite_code"] ?? fields["inviteCode"] ?? "",
                username: fields["username"] ?? "", password: fields["password"] ?? "",
                displayName: fields["display_name"] ?? fields["displayName"], hubURL: fields["hub_url"] ?? target["hub_url"].string)
        case "hub_password":
            _ = try await origin.request(SummonJSONValue.self, path: "/hub/auth/password", method: "POST", body: .object([
                "currentPassword": .string(fields["current_password"] ?? fields["currentPassword"] ?? ""),
                "newPassword": .string(fields["new_password"] ?? fields["newPassword"] ?? "")]))
        default:
            var body: [String: SummonJSONValue] = [
                "target": target, "fields": .object(fields.mapValues(SummonJSONValue.string)),
                "field_meta": .array(submission.metadata), "save_to_vault": .bool(saveToVault)]
            if !submission.entries.isEmpty { body["entries"] = .array(submission.entries) }
            if !vaultName.isEmpty { body["vault_name"] = .string(vaultName) }
            let result = try await origin.request(SummonJSONValue.self, path: "/api/secrets/deliver", method: "POST",
                                                  body: .object(body), clientID: Self.newID())
            placeholders = result["vault_item"]["placeholders"].array?.compactMap(\.string) ?? []
            for key in ["target_kind", "target_label", "configured_keys", "detail"] {
                if let value = result.object?[key] { receipt[key] = value }
            }
        }
        guard connection == connectionGeneration else { return }
        let owner = originIsLocal ? (auth?.localNodeId ?? origin.nodeID) : origin.nodeID
        if owner != origin.nodeID {
            await refresh(includeRemote: false)
            guard connection == connectionGeneration else { return }
        }
        let keys = receipt["configured_keys"]?.array?.compactMap(\.string) ?? []
        let extra = submission.visibleValues.isEmpty ? keys.joined(separator: "、") : submission.visibleValues.joined(separator: " · ")
        var summary = "已提交：" + (prompt["title"].string ?? receipt["target_label"]?.string ?? "隐私输入")
        if !extra.isEmpty { summary += "（\(extra)）" }
        if !placeholders.isEmpty { summary += " · 保险箱替代符：" + placeholders.joined(separator: "、") }
        await sendPromptResponse(roomID: message.roomId, message: message, answers: submission.answers, summaryText: summary,
                                 secretDelivery: .object(receipt), originNodeID: owner)
        if let auth, auth.mode != "local", connection == connectionGeneration { try await finishHubAuth(url: origin.baseURL, result: auth) }
    }

    private struct SecretSubmission {
        var fields: [String: String] = [:]
        var metadata: [SummonJSONValue] = []
        var entries: [SummonJSONValue] = []
        var answers: [SummonJSONValue] = []
        var visibleValues: [String] = []
        init(prompt: SummonJSONValue, kind: String, values: [String: String], selections: [String: [String]]) {
            for q in prompt["questions"].array ?? [] {
                let id = q["id"].stringValue
                let chosen = selections[id] ?? []
                let raw = values[id].flatMap { $0.isEmpty ? nil : $0 } ?? chosen.joined(separator: ",")
                let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { continue }
                let key = q["field"].string ?? q["env_name"].string ?? id
                let sensitiveMeta = [key, id, q["env_name"].string ?? "", q["label"].string ?? ""].joined(separator: " ")
                let looksSensitive = sensitiveMeta.range(of: #"(?:api[\s_-]?key|secret|token|password|passwd|pwd|auth|cred|cookie|private[\s_-]?key|pem|cert|密钥|密码|令牌|口令)"#, options: [.regularExpression, .caseInsensitive]) != nil
                let secret = q["mode"].string == "secret" || q["secret"].bool == true || looksSensitive
                fields[key] = secret ? raw : trimmed
                let inviteCode = kind == "hub_register" && ["invite_code", "inviteCode"].contains(key)
                if !secret, !inviteCode { visibleValues.append(trimmed) }
                var field: [String: SummonJSONValue] = ["key": .string(key), "label": q["label"], "secret": .bool(secret)]
                if let env = q["env_name"].string {
                    field["env_name"] = .string(env)
                    entries.append(.object(["name": .string(env), "value": .string(raw)]))
                }
                metadata.append(.object(field))
                var answer: [String: SummonJSONValue] = ["question_id": .string(id), "label": q["label"]]
                if secret { answer["redacted"] = .bool(true) }
                else if !chosen.isEmpty { answer["selected_ids"] = .array(chosen.map(SummonJSONValue.string)) }
                else { answer["custom_text"] = .string("已提交") }
                answers.append(.object(answer))
            }
        }
    }
}

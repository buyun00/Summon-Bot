import SwiftUI
import Foundation

@MainActor struct ModelThinkingField: View {
    let label: String
    let defaultLabel: String
    let suggestions: [SummonJSONValue]?
    @Binding var value: String

    var body: some View {
        let levels = suggestions?.compactMap(\.string) ?? ["minimal", "low", "medium", "high", "xhigh", "max"]
        let options = (["off"] + levels).reduce(into: [String]()) { values, level in
            if !level.isEmpty, !values.contains(level) { values.append(level) }
        }
        HStack {
            TextField(label, text: $value, prompt: Text(defaultLabel)).textInputAutocapitalization(.never).autocorrectionDisabled()
            Menu {
                Button(defaultLabel) { value = "" }
                ForEach(options, id: \.self) { level in Button(level == "off" ? "关闭思考" : level) { value = level } }
            } label: {
                Image(systemName: "chevron.up.chevron.down").accessibilityLabel("选择\(label)")
            }
        }
    }
}

@MainActor struct ModelConnectionAdvancedFields: View {
    let entry: SummonJSONValue
    let selected: SummonJSONValue
    let presets: [SummonJSONValue]
    let busy: Bool
    let save: (SummonJSONValue) -> Void
    let discover: () async throws -> [SummonJSONValue]
    @State private var fields: [String: SummonJSONValue] = [:]
    @State private var choices: [SummonJSONValue] = []
    @State private var error: String?

    private func binding(_ key: String) -> Binding<String> {
        Binding(get: { fields[key]?.stringValue ?? "" }, set: { fields[key] = .string($0) })
    }

    var body: some View {
        DisclosureGroup("更多设置（名称、兜底模型与上下文）") {
            TextField("连接名称", text: binding("name"))
            TextField("默认兜底模型 ID", text: binding("model")).textInputAutocapitalization(.never).autocorrectionDisabled()
            Button("拉取模型目录") {
                Task { do { choices = try await discover() } catch { self.error = error.localizedDescription } }
            }
            if !choices.isEmpty {
                Menu("选择模型") {
                    ForEach(Array(choices.enumerated()), id: \.offset) { _, choice in
                        Button(choice["name"].string ?? choice["id"].stringValue) { fields["model"] = choice["id"] }
                    }
                }
            }
            ModelThinkingField(label: "思考强度", defaultLabel: "默认", suggestions: selected["thinkingLevels"].array, value: binding("thinkingLevel"))
            TextField("上下文上限 · Token", text: binding("contextWindow"), prompt: Text("默认")).keyboardType(.numberPad)
            TextField("输出上限 · Token", text: binding("maxTokens"), prompt: Text("默认")).keyboardType(.numberPad)
            if let error { Text(error).foregroundStyle(.orange) }
            Button("保存修改") {
                var payload = fields
                for key in ["usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels", "effectivePurposes", "availableModels", "vision"] { payload.removeValue(forKey: key) }
                let level = fields["thinkingLevel"]?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                payload["thinkingLevel"] = level.isEmpty ? .null : .string(level)
                save(.object(payload))
            }
            .disabled(busy)
        }
        .onAppear { fields = entry.object ?? [:] }
    }
}

@MainActor struct ModelApiCompactForm: View {
    let entry: SummonJSONValue
    let selected: SummonJSONValue
    let presets: [SummonJSONValue]
    let busy: Bool
    let save: (SummonJSONValue) -> Void
    let test: () -> Void
    let setDefault: (SummonJSONValue) -> Void
    let remove: () -> Void
    let discover: () async throws -> [SummonJSONValue]
    @State private var fields: [String: SummonJSONValue] = [:]
    @State private var choices: [SummonJSONValue] = []
    @State private var error: String?

    private var modelChoices: [SummonJSONValue] {
        let preset = presets.first { $0["id"].string == fields["provider"]?.string }
        let ids = Set(choices.compactMap { $0["id"].string })
        return choices + (preset?["models"].array ?? []).filter { !ids.contains($0["id"].stringValue) }
    }
    private var thinkingLevels: [SummonJSONValue]? {
        let model = fields["model"]?.stringValue
        return modelChoices.first { $0["id"].string == model }?["thinkingLevels"].array
            ?? (model == selected["model"].string ? selected["thinkingLevels"].array : nil)
    }
    private func binding(_ key: String) -> Binding<String> {
        Binding(get: { fields[key]?.stringValue ?? "" }, set: { fields[key] = .string($0) })
    }

    var body: some View {
        Group {
            providerPresets
            TextField("名称", text: binding("name"), prompt: Text("例如 DeepSeek / 我的中转站"))
            Picker("API 格式", selection: binding("api")) {
                Text("OpenAI Chat Completions").tag("openai-completions")
                Text("OpenAI Responses").tag("openai-responses")
                Text("Anthropic Messages").tag("anthropic-messages")
            }
            TextField("API 地址", text: binding("baseUrl"), prompt: Text("https://api.example.com/v1"))
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
            SecureField(selected["configured"].bool == true ? "API Key（留空保留）" : "API Key", text: binding("apiKey"))
                .textInputAutocapitalization(.never).autocorrectionDisabled()
            modelOptions
            if let error { Text(error).foregroundStyle(.orange) }
            Button(busy ? "正在保存…" : (selected.object != nil ? "保存" : "保存 API")) {
                var payload = fields
                payload["kind"] = .string("api")
                for key in ["usage", "identity", "configured", "active", "effectiveBudget", "thinkingLevels", "effectivePurposes", "availableModels", "vision"] { payload.removeValue(forKey: key) }
                for key in ["contextWindow", "maxTokens"] { payload[key] = fields[key] ?? .null }
                let level = fields["thinkingLevel"]?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                payload["thinkingLevel"] = level.isEmpty ? .null : .string(level)
                save(.object(payload))
            }
            if let id = selected["id"].string {
                if selected["configured"].bool == true {
                    Button("测试连通", action: test)
                }
                let isDefault = selected["active"].bool == true
                Button(isDefault ? "取消默认" : "设为默认") { setDefault(isDefault ? .null : .string(id)) }
                if !isDefault { Button("移除此连接", role: .destructive, action: remove) }
            }
        }
        .disabled(busy)
        .onAppear {
            fields = entry.object ?? [:]
            fields["apiKey"] = .string("")
            if fields["provider"] == nil { fields["provider"] = .string("openai-compatible") }
            if fields["api"] == nil { fields["api"] = .string("openai-completions") }
        }
    }

    @ViewBuilder
    private var providerPresets: some View {
        Menu("快速填入服务商预设") {
            ForEach(Array(presets.enumerated()), id: \.offset) { _, preset in
                Button(preset["id"].stringValue == "openai-compatible" ? "自定义" : preset["name"].stringValue) {
                    fields["provider"] = preset["id"]
                    fields["baseUrl"] = preset["baseUrl"]
                    fields["api"] = preset["api"]
                    if preset["id"].stringValue != "openai-compatible" {
                        fields["name"] = preset["name"]
                    }
                    if let firstModel = preset["models"].array?.first?["id"] {
                        fields["model"] = firstModel
                    }
                    choices = []
                }
            }
        }
    }

    @ViewBuilder
    private var modelOptions: some View {
        DisclosureGroup("更多设置（默认模型、思考深度与余额）") {
            TextField("默认模型 ID（留空自动探测）", text: binding("model")).textInputAutocapitalization(.never).autocorrectionDisabled()
            if selected.object != nil {
                Button("拉取模型目录") {
                    Task { do { choices = try await discover() } catch { self.error = error.localizedDescription } }
                }
            }
            if !modelChoices.isEmpty {
                Menu("选择模型") {
                    ForEach(Array(modelChoices.enumerated()), id: \.offset) { _, choice in
                        Button(choice["name"].string ?? choice["id"].stringValue) { fields["model"] = choice["id"] }
                    }
                }
            }
            ModelThinkingField(label: "思考强度", defaultLabel: "默认", suggestions: thinkingLevels, value: binding("thinkingLevel"))
            TextField("服务商 ID", text: binding("provider")).textInputAutocapitalization(.never).autocorrectionDisabled()
            Toggle("无需 API Key（本机 Ollama 等）", isOn: Binding(get: { fields["allowNoKey"]?.bool == true }, set: { fields["allowNoKey"] = .bool($0) }))
            TextField("上下文上限 · Token", text: binding("contextWindow"), prompt: Text("默认")).keyboardType(.numberPad)
            TextField("输出上限 · Token", text: binding("maxTokens"), prompt: Text("默认")).keyboardType(.numberPad)
            TextField("余额查询路径（可选）", text: binding("balancePath")).textInputAutocapitalization(.never)
            TextField("余额 JSON 字段（可选）", text: binding("balanceField")).textInputAutocapitalization(.never)
            TextField("余额币种（默认 USD）", text: binding("balanceCurrency"))
        }
    }
}

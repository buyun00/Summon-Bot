import SwiftUI

extension ChatView {
    struct ActiveBotItem: Identifiable, Equatable {
        let id: String
        let bot: SummonBot?
        let name: String
        let status: String
        let ref: SummonReference?
    }

    var workingBotIDs: Set<String>? {
        room?.isArchived == true ? [] : store.workingBotIDsForRoom(roomID)
    }

    func workMotion(for botID: String) -> String? {
        store.botMotion(for: botID, in: roomID)
    }

    private static func formatLiveText(_ raw: String?) -> String {
        let trimmed = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "正在处理中" }
        if trimmed.hasPrefix("正在") || trimmed.hasPrefix("等待") || trimmed.hasPrefix("准备") || trimmed.hasPrefix("已") {
            return trimmed
        }
        let firstScalar = trimmed.unicodeScalars.first
        let sep = (firstScalar.map { CharacterSet.alphanumerics.contains($0) && $0.isASCII } ?? false) ? " " : ""
        return "正在\(sep)\(trimmed)"
    }

    var activeBotItems: [ActiveBotItem] {
        var seen = Set<String>()
        var result: [ActiveBotItem] = []
        for activity in store.activitiesForRoom(roomID) {
            let botID = activity.bot_id
            let bot = store.bot(id: botID)
            if bot?.isPaused == true { continue }
            guard seen.insert(botID).inserted else { continue }
            let name = bot?.name ?? store.name(for: botID)
            result.append(ActiveBotItem(
                id: botID,
                bot: bot,
                name: name,
                status: activity.text.isEmpty ? "正在处理中" : activity.text,
                ref: activity.execution_ref
            ))
        }
        for exec in store.activeExecutionsForRoom(roomID) {
            let botID = exec["execution_actor"]["id"].string ?? exec["bot_id"].string ?? ""
            let bot = botID.isEmpty ? nil : store.bot(id: botID)
            if bot?.isPaused == true { continue }
            let key = botID.isEmpty ? (exec["execution_ref"]["id"].string ?? exec.prettyPrinted) : botID
            guard seen.insert(key).inserted else { continue }
            let name = bot?.name ?? (botID.isEmpty ? "执行会话" : store.name(for: botID))
            let rawStatus = exec["status"].stringValue
            let status: String
            if ["needs_input", "awaiting_input"].contains(rawStatus) {
                let waiting = exec["waiting_summary"].string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                status = waiting.isEmpty ? "等待你的输入" : "等待输入：\(waiting)"
            } else {
                let live = exec["live_progress"].string ?? exec["work_summary"].string
                status = Self.formatLiveText(live)
            }
            result.append(ActiveBotItem(id: key, bot: bot, name: name, status: status, ref: SummonReference(exec["execution_ref"])))
        }
        if result.isEmpty, let optimistic = store.optimisticWorkForRoom(roomID) {
            let bot = store.bot(id: optimistic.botID)
            let name = bot?.name ?? store.name(for: optimistic.botID)
            let status = room?.auto_title_pending == true ? "等待 Bot 命名群聊" : "等待 Bot 响应"
            result.append(ActiveBotItem(id: optimistic.botID, bot: bot, name: name, status: status, ref: nil))
        }
        return result
    }

    private var nextTickerItem: ActiveBotItem? {
        guard roomTasks.isEmpty, roomWorkState == nil, workingBotIDs != nil else { return nil }
        let items = activeBotItems
        return items.isEmpty ? nil : items[activityTickerIndex % items.count]
    }

    var completingTickerItem: ActiveBotItem? {
        guard !reduceMotion, roomTasks.isEmpty, roomWorkState == nil, let workingBotIDs, let item = lastWorkingTickerItem,
              !workingBotIDs.contains(item.id), let bot = item.bot,
              PaperLibrary.completionDuration(for: bot.resolvedAvatar.shape) != nil else { return nil }
        return item
    }

    var nextWorkingTickerItem: ActiveBotItem? {
        guard let item = nextTickerItem, workingBotIDs?.contains(item.id) == true else { return nil }
        return item
    }

    @ViewBuilder
    var workActivityHeader: some View {
        if let summary = roomWorkState?.summary, summary.isVisible {
            workStatusBand(summary)
        } else if let current = completingTickerItem ?? nextTickerItem {
            let items = activeBotItems
            let safeIndex = items.isEmpty ? 0 : (activityTickerIndex % items.count)
            HStack(spacing: 8) {
                Button {
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                        executionsExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: 8) {
                        BotWorkingIndicator(
                            bot: current.bot,
                            name: current.name,
                            status: completingTickerItem == nil ? current.status : "",
                            motion: workMotion(for: current.id)
                        )
                        .id(current.id)
                        .transition(.asymmetric(
                            insertion: .move(edge: .bottom).combined(with: .opacity),
                            removal: .move(edge: .top).combined(with: .opacity)
                        ))
                        if completingTickerItem == nil && items.count > 1 {
                            Text("\(safeIndex + 1)/\(items.count)")
                                .summonFont(.caption2, weight: .medium)
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                        }
                        Image(systemName: executionsExpanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 14)
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.3), value: safeIndex)
            .task(id: items.map(\.id)) {
                if activityTickerIndex >= items.count { activityTickerIndex = 0 }
                guard items.count > 1 else { return }
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .milliseconds(3200)) } catch { break }
                    guard !Task.isCancelled else { break }
                    withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.3)) {
                        activityTickerIndex = (activityTickerIndex + 1) % max(1, items.count)
                    }
                }
            }
            .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
        }
    }

    @ViewBuilder
    private func workStatusBand(_ summary: SummonRoomWorkSummary) -> some View {
        let isWarn = summary.isWarn
        let isLive = summary.isLive
        let railPct: Double? = summary.rail_pct.map { max(4, min(100, $0)) / 100.0 }
        Button {
            withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) {
                executionsExpanded.toggle()
            }
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    WorkStatusDot(isWarn: isWarn, isLive: isLive, reduceMotion: reduceMotion)
                    Text(summary.title ?? "")
                        .summonFont(.caption, weight: .semibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if let progress = summary.progress, !progress.isEmpty {
                        Text(progress)
                            .summonFont(.caption2, weight: .medium)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                    }
                    if let detail = summary.detail, !detail.isEmpty {
                        Text("·")
                            .summonFont(.caption)
                            .foregroundStyle(.tertiary)
                        Text(detail)
                            .summonFont(.caption)
                            .foregroundStyle(isWarn ? SummonTheme.warn : .secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if isLive, let startedAt = summary.started_at, startedAt > 0 {
                        WorkElapsedClockText(startedAtMs: startedAt)
                    }
                    Image(systemName: executionsExpanded ? "chevron.up" : "chevron.down")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(.secondary)
                }
                if let railPct {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(SummonTheme.bubbleStroke)
                            Capsule()
                                .fill(isWarn ? SummonTheme.warn : SummonTheme.ok)
                                .frame(width: max(8, geo.size.width * railPct))
                        }
                    }
                    .frame(height: 2)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 14))
        .overlay {
            RoundedRectangle(cornerRadius: 14).stroke(isWarn ? SummonTheme.warn.opacity(0.4) : SummonTheme.bubbleStroke, lineWidth: 0.7)
        }
        .padding(.horizontal, 14)
        .transition(.opacity.combined(with: .offset(y: reduceMotion ? 0 : 6)))
    }
}

struct WorkStatusDot: View {
    let isWarn: Bool
    let isLive: Bool
    let reduceMotion: Bool
    @State private var pulse = false

    var body: some View {
        let color = isWarn ? SummonTheme.warn : SummonTheme.ok
        ZStack {
            if isLive && !reduceMotion {
                Circle()
                    .fill(color.opacity(pulse ? 0.0 : 0.35))
                    .frame(width: pulse ? 13 : 7, height: pulse ? 13 : 7)
                    .animation(.easeOut(duration: 1.4).repeatForever(autoreverses: false), value: pulse)
            }
            Circle()
                .fill(color)
                .frame(width: 7, height: 7)
        }
        .frame(width: 10, height: 10)
        .onAppear {
            if isLive && !reduceMotion { pulse = true }
        }
        .onChange(of: isLive) { _, live in
            pulse = live && !reduceMotion
        }
    }
}

struct WorkElapsedClockText: View {
    let startedAtMs: Double

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let sec = max(0, Int((context.date.timeIntervalSince1970 * 1000 - startedAtMs) / 1000))
            let text: String = sec >= 3600
                ? String(format: "%d:%02d:%02d", sec / 3600, (sec % 3600) / 60, sec % 60)
                : String(format: "%d:%02d", sec / 60, sec % 60)
            Text(text)
                .summonFont(.caption2, weight: .medium)
                .foregroundStyle(.secondary)
                .monospacedDigit()
        }
    }
}

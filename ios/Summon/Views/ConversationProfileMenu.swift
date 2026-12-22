import SwiftUI

struct ConversationProfileMenu: View {
    @Environment(SummonStore.self) private var store
    @Environment(SummonAppUpdater.self) private var updater
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var showProfileMenu: Bool
    let hiddenCount: Int
    let openQuota: (String) -> Void
    let openPanel: () -> Void
    let openSettings: () -> Void
    let openHidden: () -> Void

    var body: some View {
        let allTanks = modelQuotaTanks(from: store.modelSummary)
        let slots = modelQuotaSidebarSlots(from: store.modelSummary)
        let shownIDs = Set(slots.map { $0.tank["id"].stringValue })
        let hiddenTanks = allTanks.filter { !shownIDs.contains($0["id"].stringValue) }
        let hiddenAlert = hiddenTanks.contains { $0["alert"].bool == true }
        let columns = slots.count <= 1
            ? [GridItem(.flexible())]
            : [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)]
        return VStack(spacing: 4) {
            if let latest = updater.latest {
                Button {
                    withAnimation(reduceMotion ? nil : .easeOut(duration: 0.14)) {
                        showProfileMenu = false
                    }
                    updater.openTestFlight()
                } label: {
                    Label("TestFlight 更新 v\(latest.version)", systemImage: "arrow.down.circle.fill")
                        .summonFont(.body, weight: .medium)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(SummonPressStyle())
                .foregroundStyle(SummonTheme.ok)
                Divider().padding(.vertical, 4)
            }
            if !slots.isEmpty {
                ZStack(alignment: .topTrailing) {
                    LazyVGrid(columns: columns, spacing: 6) {
                        ForEach(Array(slots.enumerated()), id: \.offset) { _, slot in
                            let tankID = slot.tank["id"].stringValue.isEmpty ? "chat" : slot.tank["id"].stringValue
                            ModelQuotaCard(item: slot.tank, roleLabel: slot.roleLabel) {
                                openQuota(tankID)
                            }
                        }
                    }
                    if !hiddenTanks.isEmpty {
                        let badgeColor: Color = hiddenAlert ? SummonTheme.warn : .secondary
                        Text("+\(hiddenTanks.count)")
                            .font(.system(size: 9.5, weight: .semibold).monospacedDigit())
                            .foregroundStyle(badgeColor)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(SummonTheme.surface, in: Capsule())
                            .overlay(Capsule().stroke(badgeColor.opacity(0.45), lineWidth: 0.8))
                            .offset(x: -2, y: -7)
                            .allowsHitTesting(false)
                    }
                }.padding(.vertical, 6)
            }
            Divider().padding(.vertical, 4)
            profileMenuButton("面板", symbol: "square.stack.3d.up") { openPanel() }
            profileMenuButton("设置", symbol: "gearshape") { openSettings() }
            if hiddenCount > 0 {
                Divider().padding(.vertical, 4)
                profileMenuButton("已隐藏群聊（\(hiddenCount)）", symbol: "eye.slash") { openHidden() }
            }
        }
        .padding(12)
        .frame(width: 236)
    }

    private func profileMenuButton(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: symbol)
                .summonFont(.body).frame(maxWidth: .infinity, minHeight: 42, alignment: .leading)
                .contentShape(Rectangle())
        }.buttonStyle(SummonPressStyle()).foregroundStyle(.primary)
    }
}

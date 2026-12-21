import SwiftUI

@main
struct SummonApp: App {
    @UIApplicationDelegateAdaptor(SummonAppDelegate.self) private var appDelegate
    @State private var store = SummonStore()
    @State private var updater = SummonAppUpdater()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            SummonDisplayContainer {
                if store.settings.baseURL.isEmpty { SummonConnectionGuideView() }
                else { ConversationListView() }
            }
                .environment(store)
                .environment(updater)
                .task {
                    updater.check()
                    await store.start()
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active {
                        updater.check()
                        Task { await store.reconnect() }
                    }
                    if phase == .background { store.disconnect() }
                }
        }
    }
}

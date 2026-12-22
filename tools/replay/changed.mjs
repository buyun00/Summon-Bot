import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireThat } from './scenarios.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}
function revision(ref) {
  return git(['rev-parse','--verify','--end-of-options',ref + '^{commit}']).trim();
}
function paths(args) { return git(args).split('\0').filter(Boolean); }

// Split files retain the replay hints of their original entry point.
// Match only their exact paths, leaving coverage lookups on the actual filename.
const androidDir = 'android/app/src/main/java/org/lin0/relay/';
const iosViews = 'ios/Summon/Views/';
const sourceOwners = new Map();
function registerParts(owner, parts) {
  const dir = owner.slice(0, owner.lastIndexOf('/') + 1);
  for (const part of parts) sourceOwners.set(dir + part, owner);
}
registerParts(androidDir + 'ChatScreen.kt', [
  'ChatActivity.kt', 'ChatComposer.kt', 'ChatDock.kt', 'ChatDraft.kt', 'ChatHub.kt', 'ChatMedia.kt',
  'ChatMessage.kt', 'ChatPrompt.kt', 'ChatText.kt', 'ChatTimeline.kt', 'ChatWork.kt', 'ChatWorkDrawer.kt',
]);
registerParts(androidDir + 'DetailsScreens.kt', ['BotDetailsScreen.kt', 'FieldOverviewScreen.kt', 'RoomWebhooksScreen.kt']);
registerParts(androidDir + 'Models.kt', ['IntegrationModels.kt', 'MessageModels.kt', 'RoomModels.kt', 'TaskModels.kt']);
registerParts(androidDir + 'Store.kt', [
  'StoreActivity.kt', 'StoreAttachments.kt', 'StoreHistory.kt', 'StoreHub.kt', 'StoreMentions.kt',
  'StoreOutbox.kt', 'StorePersistence.kt', 'StorePresence.kt', 'StoreProfile.kt', 'StoreRequests.kt',
  'StoreRooms.kt', 'StoreSync.kt', 'StoreTasks.kt', 'StoreVault.kt', 'StoreWebhooks.kt',
]);
registerParts(iosViews + 'ChatView.swift', [
  'ChatComposerLayout.swift', 'ChatHubRows.swift', 'ChatMedia.swift', 'ChatMessageContent.swift',
  'ChatMessageRow.swift', 'ChatPromptCard.swift', 'ChatView+Activity.swift', 'ChatView+PromptDock.swift',
  'ChatView+Timeline.swift', 'ChatView+WorkDrawer.swift',
]);
registerParts(iosViews + 'DetailsViews.swift', ['BotDetailsView.swift', 'FieldOverviewSheetView.swift', 'RoomWebhooksView.swift']);
registerParts(iosViews + 'ResourcesView.swift', ['ResourceExecutionView.swift', 'ResourceReferenceViews.swift', 'WorkspacePanelView.swift']);
registerParts('ios/Summon/Store/SummonStore.swift', [
  'SummonMentionParser.swift', 'SummonStore+Account.swift', 'SummonStore+Hub.swift', 'SummonStore+Outbox.swift',
  'SummonStore+Persistence.swift', 'SummonStore+Presence.swift', 'SummonStore+Resources.swift',
  'SummonStore+RoomHistory.swift', 'SummonStore+Rooms.swift', 'SummonStore+Secrets.swift',
  'SummonStore+Sync.swift', 'SummonStore+Webhooks.swift', 'SummonStore+Work.swift',
]);
registerParts('desktop-tauri/src-tauri/src/lib.rs', [
  'boot.rs', 'files.rs', 'menus.rs', 'quit.rs', 'runtime.rs', 'session.rs', 'state.rs', 'updates.rs',
  'updates/download.rs', 'updates/installer.rs', 'updates/tests.rs', 'windows.rs', 'windows/smooth_drag.rs',
]);

registerParts('bot/src/runtime/bot.mjs', [
  'bot-lifecycle.mjs', 'bot-workers.mjs', 'conversation-controls.mjs', 'conversation-inspection.mjs',
  'delivery-ledger.mjs', 'delivery-scheduling.mjs', 'dispatch.mjs', 'room-activity.mjs', 'room-presence.mjs', 'room-shutdown.mjs',
  'run-job.mjs', 'run-launch.mjs', 'run-failure.mjs', 'run-recovery.mjs',
]);
registerParts('bot/src/agent/engine.mjs', [
  'conversation-history.mjs', 'model-images.mjs', 'model-stream.mjs', 'model-turn.mjs',
  'tool-invocation.mjs', 'turn-request.mjs', 'turn-results.mjs',
]);
registerParts('capabilities/platform/platform.mjs', [
  'call-routing.mjs', 'field-actions.mjs', 'platform-access.mjs', 'platform-services.mjs', 'platform-startup.mjs',
  'platform-tools.mjs', 'project-workspaces.mjs', 'resource-queries.mjs', 'resource-visibility.mjs',
  'room-activity.mjs', 'room-administration.mjs',
  'room-notifications.mjs', 'session-preparation.mjs', 'summon-notifications.mjs',
]);
registerParts('capabilities/platform/tool-execution.mjs', [
  'tool-arguments.mjs', 'tool-files.mjs', 'tool-handles.mjs', 'tool-messages.mjs',
]);
registerParts('capabilities/platform/host-settings.mjs', ['model-engine-settings.mjs']);
registerParts('capabilities/platform/executions.mjs', [
  'execution-control.mjs', 'execution-input.mjs', 'execution-opening.mjs', 'execution-queries.mjs',
  'execution-receipts.mjs', 'execution-records.mjs',
]);
registerParts('capabilities/platform/contract.mjs', [
  'contract-arguments.mjs', 'contract-management.mjs', 'contract-rooms.mjs', 'contract-schema.mjs',
  'contract-validation.mjs', 'contract-work.mjs',
]);
registerParts('capabilities/platform/delivery.mjs', [
  'delivery-cleanup.mjs', 'delivery-events.mjs', 'delivery-guards.mjs', 'delivery-records.mjs',
  'delivery-ledger.mjs', 'delivery-observations.mjs', 'delivery-receipts.mjs', 'wakeup-rules.mjs',
]);
registerParts('capabilities/platform/cognition-store.mjs', [
  'cognition-claims.mjs', 'cognition-decisions.mjs', 'cognition-evidence.mjs',
  'cognition-mandates.mjs', 'cognition-results.mjs', 'cognition-work-cases.mjs',
]);
registerParts('capabilities/services/exec-runner.mjs', [
  'exec-records.mjs', 'exec-shell.mjs', 'exec-environment.mjs', 'exec-launch.mjs', 'exec-logs.mjs',
  'exec-protocol.mjs', 'exec-process.mjs', 'exec-input.mjs', 'exec-recovery.mjs',
]);
registerParts('capabilities/chatroom/service.mjs', [
  'message-access.mjs', 'message-data.mjs', 'message-index.mjs', 'message-send.mjs',
  'prompt-state.mjs', 'prompts.mjs', 'room-history.mjs', 'room-lifecycle.mjs',
]);

registerParts('android/app/src/main/java/org/lin0/relay/DetailsScreens.kt', [
  'DetailsEditor.kt', 'DetailsLifecycle.kt', 'DetailsPlaybook.kt',
]);
registerParts('android/app/src/main/java/org/lin0/relay/PaperAvatars.kt', [
  'PaperAvatarCanvas.kt', 'PaperLibrary.kt', 'PaperMotion.kt',
]);
registerParts('bot/src/agent/connections.mjs', ['engine-tiers.mjs', 'thinking-levels.mjs']);
registerParts('bot/src/agent/provider.mjs', [
  'provider-events.mjs', 'provider-settings.mjs', 'provider-transport.mjs', 'provider-usage.mjs',
  'provider-wire.mjs',
]);
registerParts('bot/src/context/prompt-context.mjs', [
  'prompt-activity.mjs', 'prompt-attention.mjs', 'prompt-catalogs.mjs', 'prompt-facts.mjs',
  'prompt-signatures.mjs',
]);
registerParts('bot/src/context/room-history.mjs', [
  'transcript-folding.mjs', 'transcript-pruning.mjs', 'transcript-units.mjs', 'transcript-watermark.mjs',
]);
registerParts('bot/src/runtime/room-dreamer.mjs', [
  'dream-archives.mjs', 'dream-consolidation.mjs', 'dream-digest.mjs', 'dream-extractions.mjs',
  'dream-model.mjs', 'dream-promotion.mjs', 'dream-settings.mjs',
]);
registerParts('bot/src/runtime/fast-read.mjs', [
  'fast-read-access.mjs', 'fast-read-batch.mjs', 'fast-read-commit.mjs', 'fast-read-model.mjs',
  'fast-read-peer.mjs', 'fast-read-routing.mjs',
]);
registerParts('bot/src/runtime/pulse-glance.mjs', [
  'pulse-decisions.mjs', 'pulse-handoffs.mjs', 'pulse-prompt.mjs',
]);
registerParts('bot/src/runtime/reflection-runtime.mjs', [
  'reflection-actions.mjs', 'reflection-discovery.mjs', 'reflection-evidence.mjs',
  'reflection-investigation.mjs', 'reflection-run.mjs',
]);
registerParts('capabilities/engines/acp-bridge.mjs', [
  'acp-events.mjs', 'acp-options.mjs', 'acp-transport.mjs', 'acp-turns.mjs',
]);
registerParts('capabilities/platform/activation-nerves.mjs', [
  'activation-dreams.mjs', 'activation-presence.mjs', 'activation-settings.mjs', 'activation-signals.mjs',
]);
registerParts('capabilities/platform/attention-scheduler.mjs', [
  'attention-admission.mjs', 'attention-candidates.mjs', 'attention-dispatch.mjs', 'attention-dreams.mjs',
  'attention-signals.mjs', 'attention-subscriptions.mjs', 'experiment-completion.mjs',
  'experiment-lifecycle.mjs',
]);
registerParts('capabilities/platform/attention-field.mjs', [
  'attention-delivery.mjs', 'attention-ideas.mjs', 'attention-post.mjs', 'attention-values.mjs',
]);
registerParts('capabilities/platform/cognition-resolver.mjs', [
  'cognition-cutoff.mjs', 'cognition-directory.mjs', 'cognition-packet.mjs', 'cognition-search.mjs',
]);
registerParts('capabilities/platform/cognition-store.mjs', [
  'cognition-proposals.mjs', 'cognition-questions.mjs',
]);
registerParts('capabilities/platform/platform.mjs', [
  'field-decisions.mjs', 'field-experiments.mjs', 'field-focus.mjs', 'field-scope.mjs',
  'field-subscriptions.mjs', 'resource-capabilities.mjs', 'resource-projections.mjs',
  'resource-records.mjs',
]);
registerParts('capabilities/platform/local-history-scanner.mjs', [
  'history-agy.mjs', 'history-claude.mjs', 'history-codex.mjs', 'history-files.mjs',
  'history-projects.mjs', 'history-turns.mjs',
]);
registerParts('capabilities/platform/inference-speed.mjs', [
  'speed-activity.mjs', 'speed-advice.mjs', 'speed-panel.mjs', 'speed-quota.mjs', 'speed-receipts.mjs',
  'speed-records.mjs', 'speed-resolution.mjs', 'speed-settings.mjs', 'speed-targets.mjs',
]);
registerParts('capabilities/platform/tasks.mjs', ['task-archive.mjs', 'task-views.mjs']);
registerParts('capabilities/services/web-search-protocols.mjs', ['search-evidence.mjs', 'search-sources.mjs']);
registerParts('capabilities/services/web-search.mjs', [
  'search-native.mjs', 'search-options.mjs', 'search-surface.mjs',
]);
registerParts('capabilities/services/secrets.mjs', ['secret-format.mjs', 'secret-import.mjs']);
registerParts('desktop-lite/frontend/build.mjs', [
  'build/attachments.mjs', 'build/composer.mjs', 'build/navigation.mjs', 'build/session.mjs',
  'build/settings.mjs', 'build/transform.mjs',
]);
registerParts('desktop-lite/frontend/lite-hub.js', [
  'lite-account.js', 'lite-hub-views.js', 'lite-nodes.js', 'lite-transport.js',
]);
registerParts('ios/Summon/Components/SummonMarkdown.swift', [
  'MarkdownInlineScanner.swift', 'MarkdownPreview.swift', 'MarkdownRenderer.swift',
]);
registerParts('ios/Summon/Models/SummonModels.swift', ['SummonMessageModels.swift', 'SummonTaskModels.swift']);
registerParts('ios/Summon/Store/SummonStore.swift', [
  'SummonAttachmentStaging.swift', 'SummonDeliveryQueue.swift', 'SummonMessageHistory.swift',
  'SummonRoomDirectory.swift',
]);
registerParts('ios/Summon/Views/ChatView.swift', ['ChatConversationData.swift', 'ChatWorkProjection.swift']);
registerParts('ios/Summon/Views/ConversationListView.swift', [
  'ConversationDirectory.swift', 'ConversationProfileMenu.swift',
]);
registerParts('ios/Summon/Views/DetailsViews.swift', ['RoomEditView.swift']);
registerParts('web/backend/relay-connector.mjs', ['relay-http.mjs']);
registerParts('web/frontend/app/markdown.js', [
  'markdown-blocks.js', 'markdown-inline.js', 'markdown-preview.js', 'markdown-tokens.js',
]);
registerParts('web/frontend/app/room-canvas/sandbox-host.js', [
  'canvas-files.js', 'canvas-mount.js', 'canvas-rpc.js', 'canvas-state.js', 'catalog.js',
]);
registerParts('web/frontend/cybercab/inference-speed.css', ['speed-advice.css', 'speed-composer.css']);

// A test suite can cover more than one entry point. Reuse those hints without duplicating target IDs.
const testSources = new Map();
function contract(name, ...owners) {
  testSources.set('tools/contracts/' + name + '.test.mjs', owners);
}
contract('acp-bridge', 'capabilities/engines/acp-bridge.mjs');
contract('attention-lifecycle', 'capabilities/platform/attention-scheduler.mjs', 'capabilities/platform/activation-nerves.mjs',
  'capabilities/platform/attention-field.mjs', 'capabilities/platform/inference-speed.mjs');
contract('bot-split-behavior', 'bot/src/runtime/room-dreamer.mjs', 'bot/src/runtime/reflection-runtime.mjs',
  'bot/src/runtime/fast-read.mjs', 'bot/src/context/prompt-context.mjs');
contract('search-execution', 'capabilities/services/web-search.mjs');
contract('history-scanner', 'capabilities/platform/local-history-scanner.mjs');
contract('secret-migration', 'capabilities/services/secrets.mjs');
contract('server-boundaries', 'capabilities/gateway/index.mjs', 'web/backend/server.mjs', 'relay/src/server.mjs');
contract('codex-bridge', 'bundled-engines/codex/bridge.mjs');
contract('bot-boundaries', 'bot/src/runtime/fast-read.mjs', 'bot/src/context/run-context.mjs',
  'bot/src/runtime/aux-tool-loop.mjs', 'bot/src/runtime/deep-engine-runner.mjs', 'bot/src/context/room-work-facts.mjs');
contract('attention-scheduling', 'capabilities/platform/attention-scheduler.mjs', 'capabilities/platform/activation-nerves.mjs',
  'capabilities/platform/cognition-resolver.mjs', 'capabilities/platform/inference-speed.mjs');
contract('search-boundaries', 'capabilities/services/web-search.mjs', 'capabilities/platform/local-history-scanner.mjs', 'capabilities/engines/acp-bridge.mjs');
contract('bot-aux-split', 'bot/src/runtime/fast-read.mjs', 'bot/src/runtime/room-dreamer.mjs', 'bot/src/runtime/reflection-runtime.mjs', 'bot/src/runtime/pulse-glance.mjs');
contract('bot-provider', 'bot/src/agent/provider.mjs');
contract('native-room-transitions', iosViews + 'ChatView.swift', 'ios/Summon/Store/SummonStore.swift', androidDir + 'DetailsScreens.kt');
contract('platform-resource-queries', 'capabilities/platform/platform.mjs', 'capabilities/platform/tasks.mjs');
contract('web-canvas-split', 'web/frontend/app/room-canvas/sandbox-host.js', 'web/frontend/app/room-canvas/split-pane.js');
contract('web-lite-boundaries', 'desktop-lite/frontend/build.mjs', 'web/frontend/app/markdown.js', 'web/backend/relay-connector.mjs');
contract('bot-runtime', 'bot/src/runtime/bot.mjs');
contract('bot-runtime-behavior', 'bot/src/runtime/bot.mjs', 'bot/src/runtime/session-input.mjs');
contract('bot-runtime-lifecycle', 'bot/src/runtime/bot.mjs');
contract('bot-engine', 'bot/src/agent/engine.mjs');
contract('chatroom-service', 'capabilities/chatroom/service.mjs');
contract('exec-runner', 'capabilities/services/exec-runner.mjs');
contract('capability-profile', 'capabilities/engines/capability-profile.mjs');
contract('platform-service', 'capabilities/platform/platform.mjs');
contract('attention-steps', 'capabilities/platform/attention-field.mjs');
contract('platform-access', 'capabilities/platform/platform.mjs');
contract('platform-arguments', 'capabilities/platform/tool-execution.mjs');
contract('platform-composition', 'capabilities/platform/platform.mjs', 'capabilities/platform/tool-execution.mjs');
contract('platform-host', 'capabilities/platform/host-settings.mjs', 'capabilities/platform/platform.mjs');
contract('platform-lifecycle', 'capabilities/platform/execution-lifecycle.mjs', 'capabilities/platform/platform.mjs');
contract('platform-messaging', 'capabilities/platform/platform.mjs', 'capabilities/platform/delivery.mjs',
  'capabilities/chatroom/service.mjs', 'bot/src/runtime/bot.mjs', 'bot/src/storage/inbox.mjs');
contract('replay-settlement', 'tools/replay/observe.mjs');
contract('superbot', 'bot/src/runtime/fast-read-decision.mjs', 'capabilities/bot-management/service.mjs',
  'capabilities/platform/cognition-store.mjs', 'capabilities/platform/tool-execution.mjs');
contract('platform-contract', 'capabilities/platform/contract.mjs');
contract('cognition-store', 'capabilities/platform/cognition-store.mjs');
contract('delivery-queue', 'capabilities/platform/delivery.mjs');
contract('executions-sessions', 'capabilities/platform/executions.mjs');
testSources.set('tools/contracts/platform-fixture.mjs', [
  'capabilities/chatroom/service.mjs', 'capabilities/platform/platform.mjs', 'capabilities/platform/cognition-store.mjs',
  'capabilities/platform/executions.mjs', 'capabilities/platform/delivery.mjs',
]);
contract('web-avatars', 'web/frontend/avatars.js');
contract('web-canvas', 'web/frontend/canvas-overview.js');
contract('web-models', 'web/frontend/models.js');
contract('web-secret-input', 'web/frontend/secret-input.js');
contract('web-styles', 'web/frontend/cybercab.css', 'web/frontend/onboarding.css');
contract('tauri-bridge', 'desktop-tauri/bridge.js', 'desktop-tauri/src-tauri/src/lib.rs');
contract('ios-chat-store', iosViews + 'ChatView.swift', 'ios/Summon/Store/SummonStore.swift');
contract('ios-views', iosViews + 'DetailsViews.swift', iosViews + 'ResourcesView.swift');
contract('android-screens', androidDir + 'ChatScreen.kt');
contract('android-store', androidDir + 'Store.kt');
contract('android-domain', androidDir + 'Models.kt', androidDir + 'DetailsScreens.kt');
testSources.set('tools/contracts/android-contracts.gradle', [androidDir + 'ChatScreen.kt', androidDir + 'Store.kt']);
testSources.set('tools/contracts/android-jvm/Context.java', [androidDir + 'Store.kt']);

// Paths suggest owning contracts. Only an explicit behavior selection enters the execution plan.
const hints = [
  [/^capabilities\/platform\/inference-speed\.mjs$/, ['05.04','05.09','20.03','21.11']],
  [/^capabilities\/platform\/local-history-scanner\.mjs$/, ['01.03','01.04','09.01']],
  [/^capabilities\/services\/web-search(?:-protocols)?\.mjs$/, ['05.04','05.05','05.09']],
  [/^desktop-lite\/frontend\//, ['16.04','17.01','17.04','18.01','18.05']],
  [/^tools\/replay\/(?:scenarios|run|changed)\.mjs$/, ['08.01','21.06','21.08']],
  [/^(?:capabilities\/platform\/task-(?:activity|events|gates|lifecycle|observer|plan|records|update|watchdog)|tools\/contracts\/task-(?:fixture|(?:manager|runtime)\.test))\.mjs$/, ['06.01','06.03','06.05','06.06','21.01','21.02','21.03','21.12']],
  [/^(?:capabilities\/gateway\/(?:activity|room)-routes|tools\/contracts\/gateway-(?:routes|resources|services)\.test)\.mjs$/, ['03.09','06.05','21.01','21.04','21.05','21.06']],
  [/^capabilities\/gateway\/bot-routes\.mjs$/, ['01.05','02.01','02.02','02.03']],
  [/^(?:capabilities\/gateway\/profile-routes|tools\/contracts\/gateway-storage\.test)\.mjs$/, ['01.03','01.04','21.06']],
  [/^(?:capabilities\/gateway\/file-routes|tools\/contracts\/gateway-resources\.test)\.mjs$/, ['10.01','10.04','10.05','10.06']],
  [/^(?:capabilities\/gateway\/model-routes|tools\/contracts\/(?:gateway-services\.test|model-(?:fixture|(?:access|routing|service)\.test)))\.mjs$/, ['05.01','05.02','05.03','05.08','21.09']],
  [/^capabilities\/models\/(?:vision|recommendation|routing|connection-settings|directory)\.mjs$/, ['21.06','21.07','21.08','21.09']],
  [/^capabilities\/models\/account-usage\.mjs$/, ['20.03','21.11']],
  [/^(?:web\/backend\/frontend-assets|tools\/contracts\/web-assets\.test)\.mjs$/, ['16.04','17.04','18.01']],
  [/^tools\/contracts\/web-(?:page|(?:actions|chat|composer|session|settings|work)\.test)\.mjs$/, ['18.01','18.02','18.04','18.09']],
  [/^bot\/src\/agent\/(?:engine|usage|provider)\.mjs$/, ['05.09','21.06','21.07','21.08']],
  [/^capabilities\/memory\//, ['09.01','09.02','21.06','21.08','22.06']],
  [/^tools\/replay\/(?:components|component-host)\.mjs$/, ['16.01','17.02','17.05','17.06']],
  [/^tools\/replay\/(?:Dockerfile(?:\.dockerignore)?|cases\/suites\.yaml)$|^\.github\/workflows\/replay\.yml$/, ['08.01','21.01','21.02','21.03','21.04','21.05','21.06','21.07','21.08','21.09','21.13']],
  [/^capabilities\/platform\/(?:tasks|tool-execution|execution-lifecycle)\.mjs$/, ['21.01','21.02','21.03','21.12']],
  [/^capabilities\/platform\/(?:platform|executions)\.mjs$/, ['21.01','21.03','21.04','21.05','21.11']],
  [/^capabilities\/platform\/cognition-store\.mjs$/, ['21.02','21.04','21.05','21.06','21.13','22.06']],
  [/^capabilities\/platform\/(?:cognition-resolver|session-work)\.mjs$|^capabilities\/services\/summon-cognition-query\.mjs$/, ['21.02','21.03','22.01','22.02']],
  [/^capabilities\/services\/exec-runner\.mjs$|^bundled-engines\/[^/]+\/bridge\.mjs$/, ['07.06','07.07','08.01','21.03','21.11']],
  [/^capabilities\/platform\/(?:attention-field|attention-scheduler|resources)\.mjs$/, ['21.04','21.06','21.10','21.11','22.05']],
  [/^capabilities\/platform\/activation-nerves\.mjs$/, ['21.05','21.10','23.01']],
  [/^capabilities\/(?:gateway\/(?:index|api)|platform\/contract|chatroom\/service)\.mjs$/, ['21.01','21.04','21.05','21.06']],
  [/^bot\/src\/runtime\/(?:reflection-runtime|pulse-glance|bot)\.mjs$/, ['21.06','21.10','21.12','22.05','22.06']],
  [/^bot\/src\/runtime\/task-observer\.mjs$/, ['21.07','21.06']],
  [/^bot\/src\/runtime\/room-dreamer\.mjs$/, ['21.06','21.08','22.04']],
  [/^bot\/src\/context\/(?:prompt-context|projection|living-memory)\.mjs$/, ['21.06','21.08','22.01','22.06']],
  [/^capabilities\/(?:models\/service|shared\/vision-(?:probe|cache))\.mjs$|^bot\/src\/(?:agent\/(?:connections|provider|model)|runtime\/fast-read.*)\.mjs$/, ['21.09','21.07','21.08','21.06']],
  [/^capabilities\/(?:services\/(?:secrets|secret-broker|vault-crypto)|shared\/redaction)\.mjs$/, ['21.14']],
  [/^web\/frontend\/app(?:\/[\w/-]+)?\.js$|^ios\/Summon\/(?:Views\/(?:ChatView|DetailsViews)|Store\/SummonStore|Models\/SummonModels)\.swift$|^android\/.*\/(?:Store|ChatScreen|DetailsScreens|Models)\.kt$/, ['21.01','21.04','21.05','23.01']],
  [/^tools\/replay\/(?:vision-fixture|server|world|gateway|gateway-client|protocol|scripted-model|scripted-background|procedure|engine|observe|container|state)\.mjs$/, ['08.01','21.03','21.06','21.07','21.08','21.09']],
  [/^capabilities\/bot-management\/(?:roles|service)\.mjs$/, ['01.01','09.08','14.01','14.02','14.03']],
  [/^capabilities\/(?:platform\/(?:platform|tool-execution|contract)|chatroom\/service|filesystem\/files)\.mjs$|^bot\/src\/context\/(?:prompt-context|run-context)\.mjs$/, ['24.01']],
  [/^capabilities\/(?:platform\/(?:platform|executions|contract)|services\/exec-runner)\.mjs$|^bundled-engines\/codex\//, ['24.02']],
  [/^tools\/replay\/(?:world|server|cases\/suites)\.(?:mjs|yaml)$|^\.github\/workflows\/replay\.yml$/, ['01.01','02.01','02.02','24.01','24.02']],
  [/^bundled-bots\/|^bundled-skills\//, ['09.08']],
  [/^capabilities\/bot-management\//, ['01.05','02.01','02.02','02.03']],
  [/^capabilities\/chatroom\//, ['02.02','03.01','03.02','03.03','03.04','03.05']],
  [/^capabilities\/chatroom\/service\.mjs$/, ['03.09']],
  [/^capabilities\/gateway\/api\.mjs$/, ['03.09','06.05']],
  [/^(?:capabilities\/gateway\/idea-actions|tools\/contracts\/gateway-ideas\.test)\.mjs$/, ['21.06']],
  [/^(?:capabilities\/gateway\/card-actions|tools\/contracts\/gateway-cards\.test)\.mjs$/, ['21.04','21.05','21.06']],
  [/^capabilities\/gateway\/index\.mjs$/, ['16.04']],
  [/^bot\/src\/runtime\/fast-read|^bot\/src\/storage\/inbox\.mjs$/, ['04.01','04.02','04.03']],
  [/^bot\/src\/runtime\/(?:aux-tool-loop|deep-engine-runner)\.mjs$/, ['07.06','07.07','21.06','21.08','21.11']],
  [/^bot\/src\/context\/room-work-facts\.mjs$/, ['21.04','21.05','21.06','24.01']],
  [/^bot\/src\/runtime\/session-input\.mjs$/, ['07.06']],
  [/^bot\/src\/runtime\/task-observer/, ['06.07','06.08','15.05']],
  [/^bot\/src\/runtime\/room-dreamer/, ['09.01','09.02','09.03','15.06']],
  [/^bot\/src\/context\/|^capabilities\/(?:knowledge|skills)\//, ['09.01','09.02','09.03','09.08']],
  [/^bot\/src\/agent\/provider/, ['05.04','05.05','05.06','05.08','05.09']],
  [/^capabilities\/models\/|^bot\/src\/agent\/(?:connections|model)\./, ['05.01','05.02','05.03','05.08']],
  [/^(?:capabilities\/models\/quota-summary|tools\/contracts\/model-quota\.test)\.mjs$/, ['20.03','21.11']],
  [/^capabilities\/platform\/host-settings\.mjs$/, ['01.03','01.04']],
  [/^capabilities\/platform\/tasks/, ['06.01','06.03','06.05','06.06']],
  [/^(?:capabilities\/platform\/task-(?:work-summary|display)|tools\/contracts\/task-work-summary\.test)\.mjs$/, ['06.03','06.05','06.06','18.09','21.07']],
  [/^capabilities\/engines\/|^bundled-engines\//, ['07.01','07.03','07.04','07.05','07.09']],
  [/^capabilities\/filesystem\//, ['10.01','10.04','10.05','10.06']],
  [/^(?:capabilities\/(?:platform\/webhooks|gateway\/room-webhooks)\.mjs|web\/frontend\/webhooks\.js|tools\/contracts\/(?:gateway|web)-webhooks\.test\.mjs)$/, ['11.01','11.02','11.03','11.04']],
  [/^capabilities\/platform\/delivery\.mjs$/, ['11.05','11.06','11.07','11.08']],
  [/^capabilities\/services\/update-releases\.mjs$/, ['19.01','19.08']],
  [/^web\/backend\/relay-connector|^relay\//, ['17.04','17.05','17.06']],
  [/^web\/backend\/relay-connector\.mjs$/, ['17.01','18.05']],
  [/^web\/backend\/(?:release-meta|releases)\.mjs$/, ['19.01']],
  [/^web\/backend\//, ['16.01','16.04','16.05']],
  [/^web\/frontend\//, ['18.01','18.02','18.04']],
  [/^web\/frontend\/(?:app(?:\/[\w/-]+)?\.js|(?:cybercab(?:\/[\w-]+)?|group-chat)\.css)$/, ['18.09']],
  [/^web\/frontend\/(?:hub|secret-input(?:\/[\w-]+)?)\.js$/, ['17.01','18.05']],
  [/^web\/frontend\/clients\.js$/, ['19.01','19.04']],
  [/^android\//, ['18.01','18.03','18.04','18.08','18.10']],
  [/^android\/app\/src\/main\/java\/org\/lin0\/relay\/(?:Api|Models|Store)\.kt$/, ['17.01','18.05']],
  [/^android\/app\/src\/main\/java\/org\/lin0\/relay\/(?:ChatScreen|Store)\.kt$/, ['18.09']],
  [/^android\/app\/src\/main\/java\/org\/lin0\/relay\/AppUpdates\.kt$/, ['19.01']],
  [/^ios\//, ['18.01','18.03','18.04','18.07']],
  [/^ios\/Summon\/(?:Networking\/SummonAPIClient|Store\/SummonStore|Models\/SummonModels)\.swift$/, ['17.01','18.05']],
  [/^ios\/Summon\/(?:Views\/ChatView|Store\/SummonStore)\.swift$/, ['18.09']],
  [/^ios\/Summon\/Views\/ResourcesView\.swift$/, ['19.04']],
  [/^desktop-tauri\//, ['18.05','18.06','19.08']],
  [/^desktop-tauri\/bridge\.js$/, ['18.03']],
  [/^desktop-tauri\/src-tauri\/src\/lib\.rs$/, ['18.03','19.01']],
  [/^release\.json$/, ['19.01','19.02','19.04']],
  [/^scripts\/release\/github\.mjs$|^\.github\/workflows\/client-releases\.yml$/, ['19.02']],
  [/^scripts\/ios\/ci-(?:signing|testflight)\.py$/, ['19.04']],
  [/^\.github\/workflows\/(?:client-releases|ios-testflight)|^scripts\/.*(?:release|install|update)/, ['19.01','19.03','19.04','19.08']],
];
export function changedFiles(opt, caseTargets) {
  requireThat(!(opt.base && opt['from-release']) && (!opt.head || opt.base || opt['from-release']), 'scenario', 'Choose --base or --from-release with an optional --head');
  let files = [], source = 'explicit';
  if (opt.base || opt['from-release']) {
    const head = revision(opt.head || 'HEAD'), from = revision(opt.base || opt['from-release']);
    const start = opt.base ? git(['merge-base', from, head]).trim() : from;
    files = paths(['diff','--name-only','-z','--no-renames',start,head,'--']);
    source = { start, head, comparison: opt.base ? 'merge-base' : 'release' };
  } else if (opt.changed) {
    files = [...paths(['diff','--cached','--name-only','-z','--no-renames','--']),
      ...paths(['diff','--name-only','-z','--no-renames','--']), ...paths(['ls-files','--others','--exclude-standard','-z','--'])];
    source = 'worktree';
  }
  if (opt.files) files.push(...opt.files.split(',').map(s => s.trim()).filter(Boolean));
  return { source, files: [...new Set(files)].sort().map(path => {
    const norm = path.replaceAll('\\','/').replace(/^\.\//, '');
    // The coverage catalog supplies the case-to-target mapping for every procedure.
    const ids = norm === 'tools/replay/coverage.json'
      ? new Set([...caseTargets.values()].flatMap(targets => [...targets]))
      : caseTargets.get(norm);
    if (ids?.size) return { path, status: 'candidates', targets: [...ids].sort(), source: 'coverage' };
    if (/^bundled-engines\/[^/]+\/guide\.md$/.test(norm))
      return { path, status: 'candidates', targets: ['01.06'] };
    if (!/^(bundled-bots|bundled-skills)\//.test(norm) && /(?:\.md$|^(docs\/|LICENSE(?:\.|$)))/i.test(norm))
      return { path, status: 'light-check' };
    const owners = testSources.get(norm) ?? [sourceOwners.get(norm) ?? norm];
    const matches = hints.filter(([pattern]) => owners.some(file => pattern.test(file))).flatMap(([, ids]) => ids);
    return matches.length ? { path, status: 'candidates', targets: [...new Set(matches)] } : { path, status: 'needs-classification' };
  }) };
}

package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

private data class NewGroupSuggestion(
    val id: String,
    val title: String,
    val desc: String,
    val prompt: String,
)

private val newGroupSuggestions = listOf(
    NewGroupSuggestion(
        id = "dev",
        title = "软件与网页开发",
        desc = "写代码、做网页或应用，按需配前端与测试专员",
        prompt = "我想建一个软件与网页开发群，用来推进架构、代码和界面实现，先帮我配好团队并确认要绑定的项目目录。",
    ),
    NewGroupSuggestion(
        id = "schedule",
        title = "个人日程与事务",
        desc = "排差旅、管待办，个人习惯说一遍永久记住",
        prompt = "我想建一个个人日程与日常事务群，帮我整理待办、规划行程并长期记住我的习惯偏好。",
    ),
    NewGroupSuggestion(
        id = "ops",
        title = "服务器运维排障",
        desc = "查日志、盯告警，高风险操作主动拦住",
        prompt = "我想建一个线上服务运维与排障群，负责查日志、处理故障并长期维护运维手册。",
    ),
    NewGroupSuggestion(
        id = "research",
        title = "专题研究与写作",
        desc = "查资料、磨方案，把讨论沉淀成活文档",
        prompt = "我想建一个专题研究与方案写作群，用来收集资料、推演方案并长期维护专业文档。",
    ),
)

private class NewGroupDraft {
    var draftText by mutableStateOf("")
    var workspaces by mutableStateOf<List<SummonJson>>(emptyList())
    var selectedWorkspaceIds by mutableStateOf<List<String>>(emptyList())
    var workspaceMenuOpen by mutableStateOf(false)
    var busy by mutableStateOf(false)
    var error by mutableStateOf<String?>(null)
}

@Composable
fun NewGroupDraftScreen(
    store: SummonStore,
    onBack: () -> Unit,
    onCreated: (String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val draft = remember { NewGroupDraft() }
    val eggBot = remember(store.bots) {
        store.bots.firstOrNull { it.id == "bot-lead-room-default-bot-maintenance" && !it.isPaused }
            ?: store.bots.firstOrNull { it.roleId == "group-lead" && !it.isPaused }
            ?: store.bots.firstOrNull { it.roleId == "eggbot" && !it.isPaused }
            ?: store.bots.firstOrNull { it.id == "bot-lead-room-default-bot-maintenance" || it.roleId == "group-lead" || it.roleId == "eggbot" }
    }
    val eggAvatar = eggBot?.resolvedAvatar ?: SummonAvatar.defaultFor("bot-lead-room-default-bot-maintenance")
    val writableWorkspaces = remember(draft.workspaces) {
        draft.workspaces.filter { it["write"].bool != false && !it["id"].string.isNullOrEmpty() }
    }
    val selectedWorkspaceLabel = remember(writableWorkspaces, draft.selectedWorkspaceIds) {
        val names = draft.selectedWorkspaceIds.mapNotNull { id ->
            writableWorkspaces.firstOrNull { it["id"].string == id }?.get("name")?.string ?: id
        }
        when (names.size) {
            0 -> "挂载附属工作区（可选）"
            1 -> "附属工作区：${names[0]}"
            else -> "附属工作区：${names[0]} 等 ${names.size} 个"
        }
    }

    LaunchedEffect(store.protocolReady) {
        if (store.protocolReady) {
            runCatching { store.list("/api/workspaces") }.onSuccess { draft.workspaces = it }
        }
    }

    fun startGroup(text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty() || draft.busy || !store.protocolReady) return
        draft.busy = true
        draft.error = null
        scope.launch {
            try {
                val room = store.createConversationalGroup(trimmed, draft.selectedWorkspaceIds)
                draft.draftText = ""
                draft.selectedWorkspaceIds = emptyList()
                onCreated(room.id)
            } catch (failure: Exception) {
                draft.error = failure.localizedMessage ?: "创建群聊失败"
            } finally {
                draft.busy = false
            }
        }
    }

    Column(
        Modifier.fillMaxSize().background(palette.background).statusBarsPadding().navigationBarsPadding().imePadding(),
    ) {
        NewGroupHeader(onBack)
        DraftSuggestions(store, draft, eggAvatar, eggBot, ::startGroup)
        Column(
            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            WorkspacePicker(draft, writableWorkspaces, selectedWorkspaceLabel)
            GroupDescription(store, draft, ::startGroup)
        }
    }
}

@Composable
private fun NewGroupHeader(onBack: () -> Unit) {
    val palette = LocalSummonPalette.current
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Surface(
            shape = CircleShape,
            color = palette.glassPill,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            shadowElevation = 2.dp,
            modifier = Modifier.size(38.dp).clip(CircleShape).clickable(onClick = onBack),
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回", tint = MaterialTheme.colorScheme.onBackground, modifier = Modifier.size(20.dp))
            }
        }
        Text("新建群聊", style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold))
    }
}

@Composable
private fun ColumnScope.DraftSuggestions(
    store: SummonStore, draft: NewGroupDraft, eggAvatar: SummonAvatar, eggBot: SummonBot?,
    startGroup: (String) -> Unit,
) {
    val palette = LocalSummonPalette.current
    Column(
        Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Spacer(Modifier.height(6.dp))
        GreetingAvatar(eggAvatar)

        Surface(
            shape = RoundedCornerShape(22.dp),
            color = palette.surface,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 18.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    "${eggBot?.name ?: "Summon"} · 团队统筹",
                    style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = palette.ok,
                )
                Text(
                    if (draft.busy) "正在为你建群并安排伙伴…" else "你想要建一个什么群呢？",
                    style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold),
                    textAlign = TextAlign.Center,
                )
                Text(
                    if (draft.busy) "Summon 正在就位，马上进入对话。"
                    else "直接告诉我你想推进的项目、长期事务或想要的专员，我会立刻建群、命名并为你配齐团队。",
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textSecondary,
                    textAlign = TextAlign.Center,
                )
            }
        }

        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            newGroupSuggestions.chunked(2).forEach { rowItems ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    rowItems.forEach { item ->
                        Surface(
                            shape = RoundedCornerShape(16.dp),
                            color = palette.surface,
                            border = BorderStroke(0.7.dp, palette.bubbleStroke),
                            modifier = Modifier.weight(1f).clip(RoundedCornerShape(16.dp))
                                .clickable(enabled = !draft.busy && store.protocolReady) {
                                    startGroup(item.prompt)
                                },
                        ) {
                            Column(
                                Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(item.title, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold))
                                Text(item.desc, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                            }
                        }
                    }
                }
            }
        }

        draft.error?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall) }
        Spacer(Modifier.height(12.dp))
    }
}

@Composable
private fun WorkspacePicker(draft: NewGroupDraft, writableWorkspaces: List<SummonJson>, selectedWorkspaceLabel: String) {
    val palette = LocalSummonPalette.current
    val hasSelected = draft.selectedWorkspaceIds.isNotEmpty()
    if (writableWorkspaces.isNotEmpty()) {
        Box {
            Surface(
                shape = CircleShape,
                color = if (hasSelected) palette.selectionBg else palette.glassPill,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                modifier = Modifier.clip(CircleShape).clickable(enabled = !draft.busy) { draft.workspaceMenuOpen = true },
            ) {
                Row(
                    Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Icon(Icons.Filled.Folder, null, tint = palette.textSecondary, modifier = Modifier.size(15.dp))
                    Text(
                        selectedWorkspaceLabel,
                        style = MaterialTheme.typography.labelMedium,
                        color = if (hasSelected) MaterialTheme.colorScheme.onSurface else palette.textSecondary,
                    )
                }
            }
            DropdownMenu(expanded = draft.workspaceMenuOpen, onDismissRequest = { draft.workspaceMenuOpen = false }) {
                writableWorkspaces.forEach { ws ->
                    val wsId = ws["id"].string.orEmpty()
                    val wsName = ws["name"].string?.takeIf { it.isNotBlank() } ?: wsId
                    val isPicked = wsId in draft.selectedWorkspaceIds
                    DropdownMenuItem(
                        text = { Text(wsName) },
                        leadingIcon = {
                            Icon(if (isPicked) Icons.Filled.Check else Icons.Filled.Folder, null)
                        },
                        onClick = {
                            draft.selectedWorkspaceIds = if (isPicked) {
                                draft.selectedWorkspaceIds - wsId
                            } else {
                                draft.selectedWorkspaceIds + wsId
                            }
                        },
                    )
                }
                if (hasSelected) {
                    HorizontalDivider(color = palette.hairline)
                    DropdownMenuItem(
                        text = { Text("清空附属工作区") },
                        leadingIcon = { Icon(Icons.Filled.Close, null) },
                        onClick = {
                            draft.selectedWorkspaceIds = emptyList()
                            draft.workspaceMenuOpen = false
                        },
                    )
                }
            }
        }
    }
}

@Composable
private fun GroupDescription(store: SummonStore, draft: NewGroupDraft, startGroup: (String) -> Unit) {
    val palette = LocalSummonPalette.current
    Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.Bottom,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Surface(
            shape = RoundedCornerShape(24.dp),
            color = palette.surface,
            border = BorderStroke(0.8.dp, palette.bubbleStroke),
            modifier = Modifier.weight(1f),
        ) {
            Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
                if (draft.draftText.isEmpty()) {
                    Text("说说想建什么群、要做什么事…", color = palette.textTertiary, style = MaterialTheme.typography.bodyLarge)
                }
                BasicTextField(
                    value = draft.draftText,
                    onValueChange = { draft.draftText = it },
                    enabled = !draft.busy,
                    maxLines = 5,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }

        val canSend = !draft.busy && store.protocolReady && draft.draftText.isNotBlank()
        Surface(
            shape = CircleShape,
            color = if (canSend) MaterialTheme.colorScheme.primary else palette.surfaceElevated,
            modifier = Modifier.size(44.dp).clip(CircleShape).clickable(enabled = canSend) {
                startGroup(draft.draftText)
            },
        ) {
            Box(contentAlignment = Alignment.Center) {
                if (draft.busy) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = MaterialTheme.colorScheme.onPrimary)
                } else {
                    Icon(
                        Icons.AutoMirrored.Filled.Send,
                        "创建并发送",
                        tint = if (canSend) MaterialTheme.colorScheme.onPrimary else palette.textTertiary,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
        }
    }
}

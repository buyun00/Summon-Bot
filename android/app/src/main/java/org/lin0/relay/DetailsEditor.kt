package org.lin0.relay

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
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
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

@Composable
internal fun RoomEditor(store: SummonStore, room: SummonRoom, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    var name by remember(room) { mutableStateOf(room.name) }
    var members by remember(room) { mutableStateOf(room.members.toSet()) }
    var initiativePolicy by remember(room) { mutableStateOf(room.resolvedInitiativePolicy) }
    var roomPresentation by remember(room) { mutableStateOf(room.resolvedRoomPresentation) }
    var availableWorkspaces by remember(room) { mutableStateOf<List<SummonJson>>(emptyList()) }
    var attachedWorkspaceIds by remember(room) { mutableStateOf(room.attachedWorkspaces.map { it.id }.toSet()) }
    var workspacesLoaded by remember(room) { mutableStateOf(!room.isGroup) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(room.id, room.isGroup, store.protocolReady) {
        if (room.isGroup && store.protocolReady) {
            runCatching { store.list("/api/workspaces") }.onSuccess { availableWorkspaces = it }
            workspacesLoaded = true
        }
    }
    val selectableWorkspaces = remember(availableWorkspaces, attachedWorkspaceIds) {
        availableWorkspaces.filter { item ->
            val id = item["id"].string.orEmpty()
            id.isNotEmpty() && (item["write"].bool != false || id in attachedWorkspaceIds)
        }
    }
    SummonDetailsPage("编辑会话", onBack) {
        SummonTextField("名称", name, { name = it })
        WorkspaceChoices(room, workspacesLoaded, selectableWorkspaces, attachedWorkspaceIds) { id, enabled ->
            attachedWorkspaceIds = if (enabled) attachedWorkspaceIds + id else attachedWorkspaceIds - id
        }
        PolicyChoices(initiativePolicy, roomPresentation, { initiativePolicy = it }, { roomPresentation = it })
        Text("成员", style = MaterialTheme.typography.titleMedium)
        store.bots.forEach { bot ->
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Checkbox(checked = bot.id in members, onCheckedChange = { members = if (it) members + bot.id else members - bot.id })
                MemberAvatar(bot, 30.dp)
                Spacer(Modifier.width(10.dp))
                Text(bot.name)
            }
        }
        Button(enabled = !busy && store.protocolReady, onClick = {
            busy = true; error = null
            scope.launch {
                val orderedAttached = if (room.isGroup && workspacesLoaded) {
                    selectableWorkspaces.mapNotNull { it["id"].string }.filter { it in attachedWorkspaceIds }
                } else null
                try {
                    store.updateRoom(room, name, members.sorted(), initiativePolicy, roomPresentation, orderedAttached)
                    onBack()
                }
                catch (failure: Exception) { error = failure.localizedMessage }
                finally { busy = false }
            }
        }) { Text("保存") }
        error?.let { SummonError(it) }
    }
}

@Composable
private fun WorkspaceChoices(
    room: SummonRoom, workspacesLoaded: Boolean, selectableWorkspaces: List<SummonJson>,
    attachedWorkspaceIds: Set<String>, onToggle: (String, Boolean) -> Unit,
) {
    val palette = LocalSummonPalette.current
    room.roomWorkspace?.let { rw ->
        Text("群默认工作区（自动分配）", style = MaterialTheme.typography.titleMedium)
        Text(rw.path, style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
        Text("存放本群 Summon 协作文档（docs/）、参考资料（refs/）与临时产出（artifacts/），自动向 Pi 与工作引擎挂载开放。", style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
    }
    if (room.isGroup) {
        Text("附属项目工作区（代码/工程目录，可多选）", style = MaterialTheme.typography.titleMedium)
        if (!workspacesLoaded) {
            Text("正在加载工作区列表…", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
        } else if (selectableWorkspaces.isEmpty()) {
            Text("暂无可选宿主机目录，可先在工作区设置中添加项目目录。", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
        } else {
            selectableWorkspaces.forEach { ws ->
                val wsId = ws["id"].string.orEmpty()
                val wsName = ws["name"].string?.takeIf { it.isNotBlank() } ?: wsId
                val wsPath = ws["path"].string.orEmpty()
                val checked = wsId in attachedWorkspaceIds
                Row(
                    Modifier.fillMaxWidth().clickable {
                        onToggle(wsId, !checked)
                    },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Checkbox(checked = checked, onCheckedChange = {
                        onToggle(wsId, it)
                    })
                    Column(Modifier.weight(1f)) {
                        Text(wsName, style = MaterialTheme.typography.bodyMedium)
                        if (wsPath.isNotEmpty()) {
                            Text(wsPath, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PolicyChoices(
    initiativePolicy: String, roomPresentation: String,
    selectInitiative: (String) -> Unit, selectPresentation: (String) -> Unit,
) {
    Text("主动探索与提醒策略", style = MaterialTheme.typography.titleMedium)
    val policyOptions = listOf(
        "important_only" to "重要变化（默认）",
        "ambient" to "自然间隙提醒",
        "off" to "关闭探索与提醒",
    )
    policyOptions.forEach { (value, label) ->
        Row(
            Modifier.fillMaxWidth().clickable { selectInitiative(value) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RadioButton(selected = initiativePolicy == value, onClick = { selectInitiative(value) })
            Text(label)
        }
    }
    Text("界面展示方式", style = MaterialTheme.typography.titleMedium)
    val presentationOptions = listOf(
        "work" to "工作模式（保留任务栏）",
        "companion" to "随身陪伴（折叠任务栏）",
    )
    presentationOptions.forEach { (value, label) ->
        Row(
            Modifier.fillMaxWidth().clickable { selectPresentation(value) },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RadioButton(selected = roomPresentation == value, onClick = { selectPresentation(value) })
            Text(label)
        }
    }
}

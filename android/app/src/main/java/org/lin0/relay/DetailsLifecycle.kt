package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

@Composable
internal fun RoomDetailsContext.FocusLifecycleCard(room: SummonRoom, canEdit: Boolean) {
    with(form) {
        val suggested = room.attention?.promoteSuggested == true
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.7.dp, if (suggested) palette.ok.copy(alpha = 0.55f) else palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    if (suggested) "这个轻量主题已持续推进，可随时升级为正式群聊" else "当前为 Summon 主群下的轻量关注主题",
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                )
                Text(
                    "升级为正式群聊会原地保留全部历史记录与工作区；不再关注时会自动温收纳进群助手。",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                )
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        enabled = canEdit && !leaving,
                        onClick = {
                            leaving = true
                            scope.launch {
                                try {
                                    store.promoteRoom(room)
                                    error = null
                                } catch (failure: Exception) {
                                    error = failure.localizedMessage
                                } finally {
                                    leaving = false
                                }
                            }
                        },
                        modifier = Modifier.weight(1f),
                    ) { Text("升级为正式群聊", maxLines = 1) }
                    if (!room.isShelved) {
                        TextButton(
                            enabled = canEdit && !leaving,
                            onClick = {
                                leaving = true
                                scope.launch {
                                    try {
                                        store.shelveRoom(room)
                                        onBack()
                                    } catch (failure: Exception) {
                                        error = failure.localizedMessage
                                    } finally {
                                        leaving = false
                                    }
                                }
                            },
                        ) { Text("收下收纳") }
                    }
                }
                if (suggested) {
                    TextButton(
                        enabled = store.protocolReady && !leaving,
                        onClick = { scope.launch { runCatching { store.dismissPromoteSuggestion(room) } } },
                    ) { Text("暂保持轻量，不再提醒", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary) }
                }
            }
        }
    }
}

@Composable
internal fun RoomDetailsContext.ShelfPolicyCard(room: SummonRoom, canEdit: Boolean) {
    with(form) {
        val current = room.resolvedShelfPolicy
        val options = listOf(
            "auto" to "自动收纳",
            "pinned" to "置顶常驻",
            "quiet_background" to "后台静默",
        )
        val hint = when (current) {
            "pinned" -> "置顶在主列表顶部，永不自动收纳进群助手。"
            "quiet_background" -> "留在群助手静默运行，新消息与 Webhook 不顶回主列表。"
            else -> "有新动态时留在主列表，长期冷却后自动温收纳进群助手。"
        }
        Surface(
            shape = RoundedCornerShape(18.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.7.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("侧栏收纳策略", style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    options.forEach { (value, label) ->
                        val active = current == value
                        Surface(
                            shape = RoundedCornerShape(12.dp),
                            color = if (active) MaterialTheme.colorScheme.onSurface else palette.surface,
                            border = BorderStroke(0.6.dp, palette.hairline),
                            modifier = Modifier
                                .weight(1f)
                                .clip(RoundedCornerShape(12.dp))
                                .clickable(enabled = canEdit && !leaving && !active) {
                                    leaving = true
                                    scope.launch {
                                        try {
                                            store.setRoomShelfPolicy(room, value)
                                            error = null
                                        } catch (failure: Exception) {
                                            error = failure.localizedMessage
                                        } finally {
                                            leaving = false
                                        }
                                    }
                                },
                        ) {
                            Text(
                                label,
                                style = MaterialTheme.typography.labelSmall.copy(fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal),
                                color = if (active) palette.background else MaterialTheme.colorScheme.onSurface,
                                textAlign = TextAlign.Center,
                                modifier = Modifier.padding(vertical = 8.dp, horizontal = 4.dp),
                            )
                        }
                    }
                }
                Text(hint, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
            }
        }
    }
}

@Composable
internal fun RoomDetailsContext.HubSettings() {
    with(form) {
        LaunchedEffect(roomID) {
            runCatching { store.loadSummonDetail() }
        }
        val reminders = store.summonDetail["upcoming_reminders"].array.orEmpty()
        val prefs = store.summonDetail["surface_preferences"].array.orEmpty().mapNotNull { it.string }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("待触发提醒（${reminders.size}）", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = palette.textSecondary)
                TextButton(onClick = { section = ResourceSection.Wakeups }) { Text("管理") }
            }
            if (reminders.isEmpty()) {
                Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline), modifier = Modifier.fillMaxWidth()) {
                    Text("暂无待触发提醒。平时直接说“几天后提醒我…”即可。", style = MaterialTheme.typography.bodySmall, color = palette.textTertiary, modifier = Modifier.padding(12.dp))
                }
            } else {
                reminders.forEach { item ->
                    Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(item["note"].string?.takeIf { it.isNotBlank() } ?: "定时提醒", style = MaterialTheme.typography.bodyMedium)
                            Text(formatSummonTime(item["at"].string), style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                        }
                    }
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("已记住的上浮偏好", style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold), color = palette.textSecondary, modifier = Modifier.padding(horizontal = 6.dp))
            if (prefs.isEmpty()) {
                Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline), modifier = Modifier.fillMaxWidth()) {
                    Text("暂无记录。对任意通知卡点「少推这类」或在对话里交代，系统会自动记住。", style = MaterialTheme.typography.bodySmall, color = palette.textTertiary, modifier = Modifier.padding(12.dp))
                }
            } else {
                prefs.forEach { rule ->
                    Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline), modifier = Modifier.fillMaxWidth()) {
                        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Text(rule, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                            IconButton(onClick = { scope.launch { runCatching { store.removeSurfacePreference(rule) } } }, modifier = Modifier.size(28.dp)) {
                                Icon(Icons.Filled.Close, "移除", tint = palette.textSecondary, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun RoomDetailsContext.RoomActions(room: SummonRoom, canEdit: Boolean) {
    with(form) {
        error?.let { SummonError(it) }

        if (room.isShelved) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = palette.surfaceElevated,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp).clip(RoundedCornerShape(16.dp))
                    .clickable(enabled = canEdit && !leaving) {
                        leaving = true
                        scope.launch {
                            try {
                                store.unshelveRoom(room)
                                error = null
                            } catch (failure: Exception) {
                                error = failure.localizedMessage
                            } finally {
                                leaving = false
                            }
                        }
                    },
            ) {
                Box(Modifier.fillMaxWidth().padding(vertical = 14.dp), contentAlignment = Alignment.Center) {
                    Text(if (room.isFocus) "拉回主群下拉" else "拉回主列表", style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium))
                }
            }
        }

        if (room.archivable && room.isArchived) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = palette.surfaceElevated,
                border = BorderStroke(0.7.dp, palette.bubbleStroke),
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp).clip(RoundedCornerShape(16.dp))
                    .clickable(enabled = canEdit && !leaving) {
                        leaving = true
                        scope.launch {
                            try {
                                store.restoreRoom(room)
                                onBack()
                            } catch (failure: Exception) {
                                error = failure.localizedMessage
                            } finally {
                                leaving = false
                            }
                        }
                    },
            ) {
                Box(Modifier.fillMaxWidth().padding(vertical = 14.dp), contentAlignment = Alignment.Center) {
                    Text("移出停用", style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium))
                }
            }
        }

        if (room.isGroup && "user" in room.members) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = Color(0x18E53935),
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp).clip(RoundedCornerShape(16.dp))
                    .clickable(enabled = canEdit && !leaving) { deletingGroup = false; leave = room },
            ) {
                Box(Modifier.fillMaxWidth().padding(vertical = 14.dp), contentAlignment = Alignment.Center) {
                    Text("退出群聊", color = Color(0xFFE53935), style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium))
                }
            }
        }
        if (room.deletable) {
            TextButton(enabled = canEdit && !leaving, onClick = { deletingGroup = true; leave = room }) {
                Text("删除群聊", color = Color(0xFFE53935))
            }
        }
        Spacer(Modifier.height(16.dp))
    }
}

@Composable
internal fun RoomDetailsContext.ConfirmationDialogs() {
    with(form) {
        ref?.let { SummonReferenceDialog(store, it) { ref = null } }
        leave?.let { target ->
            val action = if (deletingGroup) "删除群聊" else "退出群聊"
            androidx.compose.material3.AlertDialog(onDismissRequest = { if (!leaving) leave = null }, title = { Text(action + "？") },
                text = { Text(if (deletingGroup) "删除「${target.name}」后，所有成员都无法再打开这个群聊。" else target.name) },
                confirmButton = { TextButton(enabled = !leaving, onClick = {
                    leaving = true
                    scope.launch {
                        try {
                            if (deletingGroup) store.deleteGroup(target) else store.leaveRoom(target)
                            leave = null
                            onBack()
                        }
                        catch (failure: Exception) { leave = null; error = failure.localizedMessage }
                        finally { leaving = false }
                    }
                }) { Text(action) } },
                dismissButton = { TextButton(enabled = !leaving, onClick = { leave = null }) { Text("取消") } })
        }
    }
}

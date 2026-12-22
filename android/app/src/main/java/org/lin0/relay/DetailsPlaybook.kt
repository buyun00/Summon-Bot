package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ExpandLess
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@Composable
internal fun RoomDetailsContext.ObservePlaybook(room: SummonRoom?, playbookRevision: Int) {
    LaunchedEffect(roomID, store.protocolReady, room?.isProjectPlaybookRoom) {
        if (!store.protocolReady || room?.isProjectPlaybookRoom != true) return@LaunchedEffect
        loadPlaybook(silent = true, preserveDirty = false)
    }
    LaunchedEffect(playbookRevision) {
        if (playbookRevision == 0 || !store.protocolReady || room?.isProjectPlaybookRoom != true) return@LaunchedEffect
        loadPlaybook(silent = true, preserveDirty = true)
    }
}

@Composable
internal fun RoomDetailsContext.ProjectPlaybook(room: SummonRoom) {
    with(form) {
        Surface(
            shape = RoundedCornerShape(22.dp),
            color = palette.surfaceElevated,
            border = BorderStroke(0.7.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column {
                Row(
                    Modifier.fillMaxWidth().clickable {
                        playbookExpanded = !playbookExpanded
                        if (playbookExpanded && !playbookLoaded && store.protocolReady) {
                            scope.launch { loadPlaybook(silent = true, preserveDirty = true) }
                        }
                    }.padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("项目活规矩", style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold), modifier = Modifier.weight(1f))
                    Text(
                        if (playbookLoaded) (if (playbookEntryCount > 0) "${playbookEntryCount} 条" else "未记录") else "读取中…",
                        style = MaterialTheme.typography.labelSmall,
                        color = palette.textSecondary,
                    )
                    Icon(
                        if (playbookExpanded) Icons.Filled.ExpandLess else Icons.Filled.ExpandMore,
                        contentDescription = if (playbookExpanded) "收起" else "展开",
                        tint = palette.textTertiary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                if (playbookExpanded) {
                    HorizontalDivider(Modifier.padding(horizontal = 14.dp), thickness = 0.6.dp, color = palette.hairline)
                    Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            if (room.isArchived) "该群聊已停用封存，当前仅支持只读查看；移出停用后可继续编辑。"
                            else "仅本群与工作引擎共读（线上基线、生效口径、探针避坑），随时可手改，后台做梦不会覆盖你的最新手改。",
                            style = MaterialTheme.typography.bodySmall,
                            color = palette.textSecondary,
                        )
                        OutlinedTextField(
                            value = playbookText,
                            onValueChange = { playbookText = it },
                            enabled = !room.isArchived && playbookLoaded && !playbookSaving,
                            minLines = 6,
                            maxLines = 14,
                            placeholder = {
                                Text("## 项目基线与现状\n- [topic] 线上版本、部署路径或架构锚点\n\n## 实操避坑与探针口径\n- [topic] 节点真名、固定探针号或避坑要点")
                            },
                            modifier = Modifier.fillMaxWidth(),
                        )
                        if (!room.isArchived) PlaybookSaveBar()
                        playbookNotice?.let {
                            Text(it, style = MaterialTheme.typography.bodySmall, color = palette.ok)
                        }
                        playbookError?.let { SummonError(it) }
                    }
                }
            }
        }
    }
}

@Composable
private fun RoomDetailsContext.PlaybookSaveBar() {
    with(form) {
        Row(
            Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                    if (!playbookLoaded) "正在读取…"
                    else if (!playbookUpdatedAt.isNullOrBlank()) "最近更新：${formatSummonTime(playbookUpdatedAt)}"
                    else "尚未记录（群内成员调用 record_memory 或后台沉淀会自动写入）",
                    style = MaterialTheme.typography.labelSmall,
                    color = palette.textSecondary,
                )
                Text(
                    "${playbookText.length} / 8000 字",
                    style = MaterialTheme.typography.labelSmall,
                    color = if (playbookText.length > 8000) palette.warn else palette.textTertiary,
                )
            }
            Button(
                enabled = store.protocolReady && playbookLoaded && !playbookSaving,
                onClick = {
                    if (playbookSaving || !playbookLoaded) return@Button
                    playbookSaving = true
                    playbookError = null
                    playbookNotice = null
                    val payloadText = playbookText
                    val expected = playbookMtimeMs
                    scope.launch {
                        try {
                            val fields = mutableListOf<Pair<String, SummonJson>>(
                                "content" to SummonJson.Str(payloadText),
                            )
                            expected?.let { fields.add("expected_mtime_ms" to SummonJson.Num(it)) }
                            val saved = store.request(playbookPath, "PUT", SummonJson.obj(*fields.toTypedArray()))
                            applyPlaybookResponse(saved, preserveDirty = false)
                            playbookNotice = if (playbookText.isBlank()) "项目活规矩已清空" else "项目活规矩已保存（本群与工作引擎同步生效）"
                        } catch (cancelled: CancellationException) {
                            throw cancelled
                        } catch (failure: Exception) {
                            playbookError = failure.localizedMessage
                            if (failure is SummonApiException && failure.status == 409) {
                                loadPlaybook(silent = true, preserveDirty = false)
                            }
                        } finally {
                            playbookSaving = false
                        }
                    }
                },
            ) { Text(if (playbookSaving) "保存中…" else "保存活规矩") }
        }
    }
}

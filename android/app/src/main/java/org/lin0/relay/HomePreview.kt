package org.lin0.relay

import android.content.Context
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CreateNewFolder
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties

@Composable
internal fun ConversationPreviewActionDialog(
    entry: HomeEntry,
    bots: List<SummonBot>,
    org: HomeOrg,
    isPinnedOverride: Boolean = org.isPinned(entry.key),
    onDismiss: () -> Unit,
    onTogglePin: () -> Unit,
    onMoveToFolder: (String?) -> Unit,
    onCreateFolderForEntry: () -> Unit,
    onOpenDetails: () -> Unit,
    onPromote: (() -> Unit)? = null,
    onShelve: (() -> Unit)? = null,
    onArchive: (() -> Unit)? = null,
    onHide: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    val pinned = isPinnedOverride
    val currentFolderId = org.folderIdFor(entry.key)
    val moveExpanded = remember { mutableStateOf(false) }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(
            Modifier
                .fillMaxSize()
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onDismiss,
                )
                .padding(horizontal = 22.dp, vertical = 28.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                Modifier
                    .widthIn(max = 340.dp)
                    .fillMaxWidth()
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = {},
                    ),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                EntryPreview(entry, bots)
                // Floating Context Menu Card
                Surface(
                    shape = RoundedCornerShape(22.dp),
                    color = palette.surfaceElevated,
                    border = BorderStroke(0.7.dp, palette.bubbleStroke),
                    shadowElevation = 10.dp,
                    modifier = Modifier.width(264.dp),
                ) {
                    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = 6.dp)) {
                        if (entry.isFocus) {
                            if (onPromote != null) {
                                PreviewMenuItem(
                                    icon = Icons.Filled.Star,
                                    label = "升级为正式群聊",
                                    tint = if (entry.room.attention?.promoteSuggested == true) palette.ok else MaterialTheme.colorScheme.onSurface,
                                    onClick = onPromote,
                                )
                            }
                            if (onShelve != null) {
                                PreviewMenuItem(
                                    icon = Icons.Filled.Archive,
                                    label = "收下并收纳进群助手",
                                    onClick = onShelve,
                                )
                            }
                            PreviewMenuItem(
                                icon = Icons.Filled.Info,
                                label = "主题详情",
                                onClick = onOpenDetails,
                            )
                            if (onArchive != null) {
                                HorizontalDivider(color = palette.hairline, modifier = Modifier.padding(vertical = 4.dp))
                                PreviewMenuItem(
                                    icon = Icons.Filled.Archive,
                                    label = "停用并封存",
                                    onClick = onArchive,
                                )
                            }
                        } else {
                            PreviewMenuItem(
                                icon = Icons.Filled.PushPin,
                                label = if (pinned) "取消置顶" else "置顶",
                                onClick = onTogglePin,
                            )
                            FolderDestination(entry, org, currentFolderId, moveExpanded, onMoveToFolder, onCreateFolderForEntry)
                            MoreEntryActions(onOpenDetails, onShelve, onArchive, onHide)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun EntryPreview(entry: HomeEntry, bots: List<SummonBot>) {
    val palette = LocalSummonPalette.current
    Surface(
        shape = RoundedCornerShape(24.dp),
        color = palette.surfaceElevated,
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        shadowElevation = 10.dp,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.fillMaxWidth()) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                HomeEntryAvatar(entry, bots, 28.dp)
                Text(
                    entry.title,
                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (entry.timestamp.isNotEmpty()) {
                    Text(entry.timestamp, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                }
            }
            HorizontalDivider(thickness = 0.6.dp, color = palette.hairline)
            Box(Modifier.fillMaxWidth().padding(14.dp)) {
                Box(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(16.dp))
                        .background(palette.botBubble)
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                ) {
                    Text(
                        entry.fullPreview,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 8,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun ColumnScope.FolderDestination(
    entry: HomeEntry, org: HomeOrg, currentFolderId: String?, expanded: MutableState<Boolean>,
    onMoveToFolder: (String?) -> Unit, onCreateFolderForEntry: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    var moveExpanded by expanded
    Row(
        Modifier.fillMaxWidth().clickable { moveExpanded = !moveExpanded }.padding(horizontal = 18.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(Icons.Filled.Folder, null, tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(19.dp))
        Text("移动到", style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        Icon(
            Icons.Filled.ExpandMore,
            null,
            tint = palette.textSecondary,
            modifier = Modifier.size(18.dp).rotate(if (moveExpanded) 0f else -90f),
        )
    }
    AnimatedVisibility(visible = moveExpanded) {
        Column(Modifier.fillMaxWidth().background(palette.surface.copy(alpha = 0.55f))) {
            FolderOptionRow(if (entry.isSystem) "系统" else "群聊", selected = currentFolderId == null) { onMoveToFolder(null) }
            org.folders.forEach { folder ->
                FolderOptionRow(folder.name, selected = currentFolderId == folder.id) { onMoveToFolder(folder.id) }
            }
            HorizontalDivider(color = palette.hairline, modifier = Modifier.padding(horizontal = 16.dp))
            Row(
                Modifier.fillMaxWidth().clickable(onClick = onCreateFolderForEntry).padding(start = 34.dp, end = 18.dp, top = 11.dp, bottom = 11.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Icon(Icons.Filled.CreateNewFolder, null, tint = palette.ok, modifier = Modifier.size(17.dp))
                Text("新建分组", style = MaterialTheme.typography.bodyMedium, color = palette.ok)
            }
        }
    }
}

@Composable
private fun MoreEntryActions(onOpenDetails: () -> Unit, onShelve: (() -> Unit)?, onArchive: (() -> Unit)?, onHide: () -> Unit) {
    val palette = LocalSummonPalette.current
    PreviewMenuItem(
        icon = Icons.Filled.Info,
        label = "群聊详情",
        onClick = onOpenDetails,
    )
    if (onShelve != null || onArchive != null) {
        HorizontalDivider(color = palette.hairline, modifier = Modifier.padding(vertical = 4.dp))
    }
    if (onShelve != null) {
        PreviewMenuItem(
            icon = Icons.Filled.Archive,
            label = "收纳进群助手",
            onClick = onShelve,
        )
    }
    if (onArchive != null) {
        PreviewMenuItem(
            icon = Icons.Filled.Archive,
            label = "停用并封存",
            onClick = onArchive,
        )
    }
    HorizontalDivider(color = palette.hairline, modifier = Modifier.padding(vertical = 4.dp))
    PreviewMenuItem(
        icon = Icons.Filled.VisibilityOff,
        label = "隐藏",
        tint = Color(0xFFE53935),
        onClick = onHide,
    )
}

@Composable
internal fun PreviewMenuItem(
    icon: ImageVector,
    label: String,
    tint: Color = MaterialTheme.colorScheme.onSurface,
    onClick: () -> Unit,
) {
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 18.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Icon(icon, null, tint = tint, modifier = Modifier.size(19.dp))
        Text(label, style = MaterialTheme.typography.bodyMedium, color = tint, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun FolderOptionRow(name: String, selected: Boolean, onClick: () -> Unit) {
    val palette = LocalSummonPalette.current
    Row(
        Modifier.fillMaxWidth().clickable(onClick = onClick).padding(start = 34.dp, end = 18.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(Icons.Filled.Folder, null, tint = palette.textSecondary, modifier = Modifier.size(16.dp))
        Text(name, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (selected) Icon(Icons.Filled.Check, null, tint = palette.ok, modifier = Modifier.size(16.dp))
    }
}

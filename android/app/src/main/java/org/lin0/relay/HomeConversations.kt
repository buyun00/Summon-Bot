package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Archive
import androidx.compose.material.icons.filled.ExpandMore
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.WifiOff
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

private fun Modifier.listEdgeFade(topClearance: Dp, bottomClearance: Dp): Modifier =
    this
        .fillMaxSize()
        .graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen)
        .drawWithContent {
            drawContent()
            val topFadePx = (topClearance + 18.dp).toPx().coerceAtMost(size.height * 0.30f)
            if (topFadePx > 1f) {
                drawRect(
                    brush = Brush.verticalGradient(
                        0f to Color.Transparent,
                        0.55f to Color.Black.copy(alpha = 0.32f),
                        1f to Color.Black,
                        startY = 0f,
                        endY = topFadePx,
                    ),
                    size = androidx.compose.ui.geometry.Size(size.width, topFadePx),
                    blendMode = BlendMode.DstIn,
                )
            }
            val bottomFadePx = (bottomClearance + 20.dp).toPx().coerceAtMost(size.height * 0.35f)
            if (bottomFadePx > 1f) {
                val startY = (size.height - bottomFadePx).coerceAtLeast(0f)
                drawRect(
                    brush = Brush.verticalGradient(
                        0f to Color.Black,
                        0.38f to Color.Black.copy(alpha = 0.35f),
                        0.74f to Color.Black.copy(alpha = 0.08f),
                        1f to Color.Transparent,
                        startY = startY,
                        endY = size.height,
                    ),
                    topLeft = androidx.compose.ui.geometry.Offset(0f, startY),
                    size = androidx.compose.ui.geometry.Size(size.width, size.height - startY),
                    blendMode = BlendMode.DstIn,
                )
            }
        }

@Composable
internal fun HomeContext.Conversations(
    sections: HomeSections, topClearance: Dp, bottomClearance: Dp, onOpenNewGroup: () -> Unit,
) {
    val allEntries = sections.allEntries
    val filteredEntries = sections.filteredEntries
    val trimmedQuery = sections.trimmedQuery
    val hubEntry = sections.hubEntry
    val pinnedEntries = sections.pinnedEntries
    LazyColumn(
        modifier = Modifier.listEdgeFade(topClearance, bottomClearance),
        contentPadding = PaddingValues(top = topClearance + 8.dp, bottom = bottomClearance + 14.dp),
    ) {
        if (store.hubNodes.size > 1 || store.offlineNodes.isNotEmpty()) {
            item(key = "hub-nodes") { NodeFilter() }
        }
        item(key = "status") { ConnectionStatus() }
        if (hubEntry != null) {
            item(key = "summon-hub-anchor") { HubAnchor(hubEntry) }
        }
        if (pinnedEntries.isNotEmpty()) {
            item(key = "pinned-shelf") { PinnedShelf(pinnedEntries) }
        }
        if (trimmedQuery.isNotEmpty()) {
            items(filteredEntries, key = { it.key }) { entry -> Conversation(entry) }
        } else {
            folders(this@Conversations, sections)
        }
        if (allEntries.isEmpty() && store.archivedRooms.isEmpty() && !store.isLoading && store.protocolReady) {
            item(key = "empty-workspace") {
                Column(Modifier.fillMaxWidth().padding(top = 80.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("你的工作空间", style = MaterialTheme.typography.titleLarge)
                    Text(if (store.errorMessage == null) "点右上角 +，说出你想建的群，立即组建专属团队。" else "暂时无法获取记录，请检查服务连接。", color = palette.textSecondary, modifier = Modifier.padding(16.dp))
                    Button(onClick = onOpenNewGroup) { Text("新建群聊") }
                    TextButton(onClick = { openSheet(HomeSheet.Settings) }) { Text("连接设置") }
                }
            }
        } else if (filteredEntries.isEmpty() && trimmedQuery.isNotEmpty()) {
            item(key = "empty-search") {
                Text("没有与“$trimmedQuery”匹配的结果", modifier = Modifier.padding(24.dp), color = palette.textSecondary)
            }
        }
    }
}

@Composable
private fun HomeContext.NodeFilter() {
    Row(
        Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 20.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        val allSelected = store.filterNodeID == null
        Surface(
            shape = CircleShape,
            color = if (allSelected) MaterialTheme.colorScheme.onSurface else palette.surface,
            modifier = Modifier.clickable { store.filterNodeID = null },
        ) {
            Text(
                "全部 ${store.onlineNodes.size}",
                color = if (allSelected) palette.background else MaterialTheme.colorScheme.onSurface,
                style = MaterialTheme.typography.labelMedium,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            )
        }
        for (node in store.onlineNodes) {
            val selected = store.filterNodeID == node.id
            Surface(
                shape = CircleShape,
                color = if (selected) MaterialTheme.colorScheme.onSurface else palette.surface,
                modifier = Modifier.clickable { store.filterNodeID = node.id },
            ) {
                Text(
                    "● ${node.name}",
                    color = if (selected) palette.background else MaterialTheme.colorScheme.onSurface,
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
            }
        }
        for (node in store.offlineNodes) {
            Surface(
                shape = CircleShape,
                color = palette.surface.copy(alpha = 0.55f),
            ) {
                Text(
                    "${node.name} · 离线",
                    color = palette.textSecondary,
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
            }
        }
    }
}

@Composable
private fun HomeContext.ConnectionStatus() {
    if (store.isLoading && store.bots.isEmpty()) {
        Row(Modifier.fillMaxWidth().padding(top = 24.dp), horizontalArrangement = Arrangement.Center) {
            CircularProgressIndicator(); Spacer(Modifier.width(8.dp)); Text("正在打开工作空间…")
        }
    }
    store.protocolNotice?.let { notice ->
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp)) {
            Text(notice, color = palette.warn)
            Row {
                TextButton(onClick = { scope.launch { store.refresh() } }) { Text("重新连接") }
                if (store.needsClientUpdate) TextButton(onClick = { openSheet(HomeSheet.Settings) }) { Text("客户端更新") }
            }
        }
    }
    store.errorMessage?.let { error ->
        Row(Modifier.padding(horizontal = 20.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(error, color = palette.warn, modifier = Modifier.weight(1f))
            TextButton(onClick = { scope.launch { store.refresh() } }) { Text("重连") }
        }
    } ?: run {
        if (!store.isConnected && store.bots.isNotEmpty()) {
            Row(Modifier.padding(20.dp, 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.WifiOff, null, tint = palette.textSecondary)
                Spacer(Modifier.width(8.dp))
                Text("已显示本机记录，正在连接…", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun HomeContext.HubAnchor(hubEntry: HomeEntry) {
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = palette.surface,
        border = BorderStroke(0.7.dp, palette.hairline),
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp)
            .clip(RoundedCornerShape(16.dp))
            .combinedClickable(
                onClick = { openEntry(hubEntry) },
                onLongClick = { ui.detailsTarget = HomeDetailsTarget.Room(hubEntry.roomId) },
            ),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            HomeEntryAvatar(hubEntry, store.bots, 48.dp)
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        hubEntry.title,
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (hubEntry.timestamp.isNotEmpty()) {
                        Text(hubEntry.timestamp, style = MaterialTheme.typography.labelSmall, color = palette.textTertiary)
                    }
                }
                Text(
                    hubEntry.preview,
                    style = MaterialTheme.typography.bodySmall,
                    color = if (hubEntry.isWorking) palette.warn else palette.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun HomeContext.PinnedShelf(pinnedEntries: List<HomeEntry>) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(20.dp)) {
        pinnedEntries.chunked(3).forEach { rowItems ->
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                rowItems.forEach { entry ->
                    Column(
                        Modifier.weight(1f).clip(RoundedCornerShape(16.dp))
                            .combinedClickable(
                                onClick = { openEntry(entry) },
                                onLongClick = { ui.swipedRowKey = null; ui.actionEntry = entry },
                            )
                            .padding(vertical = 4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(9.dp),
                    ) {
                        HomeEntryAvatar(entry, store.bots, 74.dp)
                        Text(
                            entry.title,
                            style = MaterialTheme.typography.labelMedium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
                repeat(3 - rowItems.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

@Composable
private fun HomeContext.Conversation(entry: HomeEntry) {
    HomeConversationRow(
        entry = entry,
        bots = store.bots,
        isPinned = org.isPinned(entry.key),
        isSwipedOpen = ui.swipedRowKey == entry.key,
        onSwipeOpenChanged = { open -> ui.swipedRowKey = if (open) entry.key else if (ui.swipedRowKey == entry.key) null else ui.swipedRowKey },
        onClick = { openEntry(entry) },
        onLongClick = { ui.swipedRowKey = null; ui.actionEntry = entry },
        onTogglePin = { ui.swipedRowKey = null; updateOrg(org.togglePin(entry.key)) },
        onHide = { ui.swipedRowKey = null; updateOrg(org.setHidden(entry.key, true)) },
    )
}

private fun LazyListScope.folders(home: HomeContext, sections: HomeSections) {
    with(home) {
        val defaultEntries = sections.defaultEntries
        val unpinnedEntries = sections.unpinnedEntries
        val systemEntries = sections.systemEntries
        if (defaultEntries.isNotEmpty() || store.archivedRooms.isNotEmpty()) {
            val defaultCollapsed = DEFAULT_FOLDER_ID in org.collapsedIds
            item(key = "folder-header-default") {
                FolderSectionHeader(
                    title = "群聊",
                    collapsed = defaultCollapsed,
                    onToggle = { updateOrg(org.toggleCollapsed(DEFAULT_FOLDER_ID)) },
                )
            }
            if (!defaultCollapsed) {
                items(defaultEntries, key = { it.key }) { entry ->
                    Conversation(entry)
                }
                if (store.archivedRooms.isNotEmpty()) {
                    item(key = "archive-assistant-row") { ArchiveRow() }
                }
            }
        }
        org.folders.forEach { folder ->
            val folderKeySet = folder.keys.toSet()
            val folderEntries = unpinnedEntries.filter { it.key in folderKeySet }
            val collapsed = folder.id in org.collapsedIds
            item(key = "folder-header-${folder.id}") {
                FolderSectionHeader(
                    title = folder.name,
                    collapsed = collapsed,
                    onToggle = { updateOrg(org.toggleCollapsed(folder.id)) },
                    onLongClick = { ui.folderActionTarget = folder },
                )
            }
            if (!collapsed) {
                if (folderEntries.isEmpty()) {
                    item(key = "folder-empty-${folder.id}") {
                        Text(
                            "长按任意群聊可移动到此分组",
                            style = MaterialTheme.typography.labelSmall,
                            color = palette.textTertiary,
                            modifier = Modifier.padding(horizontal = 22.dp, vertical = 10.dp),
                        )
                    }
                } else {
                    items(folderEntries, key = { "${folder.id}:${it.key}" }) { entry ->
                        Conversation(entry)
                    }
                }
            }
        }
        if (systemEntries.isNotEmpty()) {
            val systemCollapsed = "__system__" in org.collapsedIds
            item(key = "folder-header-system") {
                FolderSectionHeader(
                    title = "系统",
                    collapsed = systemCollapsed,
                    onToggle = { updateOrg(org.toggleCollapsed("__system__")) },
                )
            }
            if (!systemCollapsed) {
                items(systemEntries, key = { "sys:${it.key}" }) { entry ->
                    Conversation(entry)
                }
            }
        }
    }
}

@Composable
private fun HomeContext.ArchiveRow() {
    Row(
        Modifier
            .fillMaxWidth()
            .clickable { ui.showArchived = true }
            .padding(horizontal = 20.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(
            Modifier.size(44.dp).clip(CircleShape).background(palette.surface),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Filled.Archive, null, tint = palette.textSecondary, modifier = Modifier.size(20.dp))
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Text("归档群助手", style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium))
                Text("${store.archivedRooms.size}", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
            }
            Text(
                store.archivedRooms.take(3).joinToString("、") { it.name },
                style = MaterialTheme.typography.bodySmall,
                color = palette.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FolderSectionHeader(
    title: String,
    collapsed: Boolean,
    onToggle: () -> Unit,
    onLongClick: (() -> Unit)? = null,
) {
    val palette = LocalSummonPalette.current
    Row(
        Modifier.fillMaxWidth()
            .combinedClickable(onClick = onToggle, onLongClick = onLongClick)
            .padding(start = 22.dp, end = 22.dp, top = 20.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Text(title, style = MaterialTheme.typography.labelLarge, color = palette.textSecondary)
        Icon(
            Icons.Filled.ExpandMore,
            null,
            tint = palette.textTertiary,
            modifier = Modifier.size(16.dp).rotate(if (collapsed) -90f else 0f),
        )
    }
}

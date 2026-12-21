package org.lin0.relay

import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Folder
import androidx.compose.material.icons.filled.Groups
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material.icons.filled.Search
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Terminal
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

enum class ResourceSection(val title: String, val icon: ImageVector, val path: String) {
    Bots("成员", Icons.Filled.Groups, "/api/bots"),
    Executions("执行会话", Icons.Filled.Terminal, "/api/executions"),
    Files("资料", Icons.Filled.Folder, "/api/files"),
    Wakeups("订阅与提醒", Icons.Filled.Schedule, "/api/wakeups"),
    Connections("工作引擎与目录", Icons.Filled.Link, "/api/engines"),
}

internal sealed interface HomeDetailsTarget {
    data class Room(val id: String) : HomeDetailsTarget
}

internal sealed interface HomeSheet {
    data object Settings : HomeSheet
    data class Quota(val role: String) : HomeSheet
}

internal sealed interface HomeSheetSubPage {
    data object Models : HomeSheetSubPage
    data object Vault : HomeSheetSubPage
    data object Diagnostics : HomeSheetSubPage
    data class Resources(val section: ResourceSection) : HomeSheetSubPage
}

internal class HomeUi {
    var query by mutableStateOf("")
    var activeSheet by mutableStateOf<HomeSheet?>(null)
    var sheetSubPage by mutableStateOf<HomeSheetSubPage?>(null)
    var showDisplay by mutableStateOf(false)
    var showHidden by mutableStateOf(false)
    var showArchived by mutableStateOf(false)
    var focusDropdownOpen by mutableStateOf(true)
    var detailsTarget by mutableStateOf<HomeDetailsTarget?>(null)
    var actionEntry by mutableStateOf<HomeEntry?>(null)
    var archiveTargetRoom by mutableStateOf<SummonRoom?>(null)
    var swipedRowKey by mutableStateOf<String?>(null)
    var newFolderTargetKey by mutableStateOf<String?>(null)
    var showNewFolderDialog by mutableStateOf(false)
    var newFolderName by mutableStateOf("")
    var folderActionTarget by mutableStateOf<HomeFolder?>(null)
    var renamingFolder by mutableStateOf<HomeFolder?>(null)
    var renameFolderText by mutableStateOf("")
    var menu by mutableStateOf(false)
}

internal class HomeContext(
    val store: SummonStore,
    val scope: CoroutineScope,
    val context: Context,
    val palette: SummonPalette,
    val ui: HomeUi,
    organization: MutableState<HomeOrg>,
    val onOpenRoom: (String) -> Unit,
) {
    var org by organization
        private set

    fun updateOrg(next: HomeOrg) {
        org = next
        next.save(context, store.settings.baseURL)
    }

    fun openSheet(sheet: HomeSheet) {
        ui.sheetSubPage = null
        ui.activeSheet = sheet
    }

    fun openEntry(entry: HomeEntry) {
        ui.swipedRowKey = null
        if (entry.nodeId.isNotEmpty() && entry.nodeId != store.activeNodeID) {
            scope.launch {
                store.switchNode(entry.nodeId)
                onOpenRoom(entry.room.id)
            }
        } else {
            onOpenRoom(entry.room.id)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun ConversationListScreen(
    store: SummonStore,
    updater: SummonAppUpdater,
    onOpenPanel: () -> Unit,
    onOpenUsage: () -> Unit,
    onOpenModels: () -> Unit,
    onOpenRoom: (String) -> Unit,
    onOpenNewGroup: () -> Unit,
    onOpenResource: (ResourceSection) -> Unit,
) {
    val context = LocalContext.current
    val palette = LocalSummonPalette.current
    val scope = rememberCoroutineScope()
    val ui = remember { HomeUi() }
    val organization = remember(store.settings.baseURL) { mutableStateOf(HomeOrg.load(context, store.settings.baseURL)) }
    val home = HomeContext(store, scope, context, palette, ui, organization, onOpenRoom)
    val homeSheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false)
    when (val target = ui.detailsTarget) {
        is HomeDetailsTarget.Room -> {
            RoomDetailsScreen(store, target.id) { ui.detailsTarget = null }
            return
        }
        null -> Unit
    }
    val sections = home.rememberSections(home.rememberEntries())
    val quotaTanks = modelQuotaTanks(store.modelSummary)
    val menuHeight = (LocalConfiguration.current.screenHeightDp * 100f / LocalSummonDisplay.current.zoom * .7f).dp
    val statusBarTop = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
    val topClearance = statusBarTop + 58.dp
    val bottomClearance = 96.dp

    Box(Modifier.fillMaxSize().background(palette.background).imePadding()) {
        PullToRefreshBox(
            isRefreshing = store.isRefreshing,
            onRefresh = { scope.launch { store.refresh() } },
            modifier = Modifier.fillMaxSize(),
        ) {
            home.Conversations(sections, topClearance, bottomClearance, onOpenNewGroup)
        }
        HomeHeader(home, updater, quotaTanks, sections.hiddenEntries, menuHeight, topClearance, onOpenPanel, onOpenNewGroup)
        HomeSearch(home)
    }
    home.HomeOverlays(homeSheetState, updater, sections.hiddenEntries)
}

@Composable
private fun BoxScope.HomeHeader(
    home: HomeContext, updater: SummonAppUpdater, quotaTanks: List<SummonJson>, hiddenEntries: List<HomeEntry>,
    menuHeight: Dp, topClearance: Dp, onOpenPanel: () -> Unit, onOpenNewGroup: () -> Unit,
) {
    with(home) {
        // Floating top bar (avatar on left, + on right, soft fade veil)
        Box(
            Modifier.fillMaxWidth().height(topClearance + 14.dp).align(Alignment.TopCenter)
                .background(Brush.verticalGradient(0f to palette.background.copy(alpha = 0.94f), 0.6f to palette.background.copy(alpha = 0.6f), 1f to Color.Transparent)),
        )
        Row(
            Modifier.fillMaxWidth().align(Alignment.TopCenter).statusBarsPadding().padding(horizontal = 14.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                Modifier.weight(1f, fill = false),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Box {
                    Surface(
                        shape = CircleShape,
                        color = palette.glassPill,
                        border = BorderStroke(0.8.dp, palette.bubbleStroke),
                        shadowElevation = 2.dp,
                        modifier = Modifier.size(40.dp).clip(CircleShape).clickable { ui.menu = true }.semantics {
                            contentDescription = "${store.userDisplayName}，菜单，${if (store.isConnected) "已连接" else "正在连接"}"
                        },
                    ) {
                        Box(Modifier.fillMaxSize()) {
                            OwnerAvatar(
                                name = store.userAvatarFallbackName,
                                signedIn = store.hasOwnerIdentity,
                                size = 34.dp,
                                modifier = Modifier.align(Alignment.Center),
                                avatarPath = store.userProfile?.normalizedAvatarPath,
                            )
                            Box(
                                Modifier.align(Alignment.BottomEnd).padding(2.dp).size(9.dp).clip(CircleShape)
                                    .background(if (store.isConnected) palette.ok else palette.textTertiary)
                                    .border(1.6.dp, palette.background, CircleShape),
                            )
                            if (updater.state.latest != null) {
                                Box(
                                    Modifier.align(Alignment.TopEnd).padding(2.dp).size(9.dp).clip(CircleShape)
                                        .background(palette.ok)
                                        .border(1.6.dp, palette.background, CircleShape),
                                )
                            }
                        }
                    }
                    DropdownMenu(expanded = ui.menu, onDismissRequest = { ui.menu = false }, modifier = Modifier.width(236.dp).heightIn(max = menuHeight)) {
                        UpdateAction(updater)
                        QuotaActions(quotaTanks)
                        NavigationActions(hiddenEntries, onOpenPanel)
                    }
                }
                HomeUpdatePill(updater)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Surface(
                    shape = CircleShape,
                    color = palette.glassPill,
                    border = BorderStroke(0.8.dp, palette.bubbleStroke),
                    shadowElevation = 2.dp,
                    modifier = Modifier.size(40.dp).clip(CircleShape).clickable(enabled = store.protocolReady) { onOpenNewGroup() },
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(Icons.Filled.Add, "新建群聊", tint = MaterialTheme.colorScheme.onBackground, modifier = Modifier.size(22.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun HomeContext.HomeUpdatePill(updater: SummonAppUpdater) {
    val updateState = updater.state
    val latest = updateState.latest ?: return
    val ver = latest.version.takeIf { it.isNotBlank() }?.let { " v$it" }.orEmpty()
    val ready = updateState.downloaded != null
    val downloading = updateState.downloading
    val containerColor = if (downloading) palette.ok.copy(alpha = 0.16f) else palette.ok
    val contentColor = if (downloading) palette.ok else MaterialTheme.colorScheme.onSecondary
    val border = if (downloading) BorderStroke(1.dp, palette.ok.copy(alpha = 0.55f)) else null
    val label = when {
        ready -> "安装$ver"
        downloading -> if (updateState.progress > 0) "下载 ${updateState.progress}%" else "下载中…"
        else -> "更新$ver"
    }
    val actionDesc = when {
        ready -> "安装新版本$ver"
        downloading -> "正在下载更新 ${updateState.progress}%，点击查看详情"
        else -> "下载新版本$ver"
    }
    Surface(
        shape = CircleShape,
        color = containerColor,
        border = border,
        shadowElevation = if (downloading) 0.dp else 3.dp,
        modifier = Modifier
            .height(34.dp)
            .clip(CircleShape)
            .clickable {
                when {
                    ready -> updater.install(context)
                    downloading -> openSheet(HomeSheet.Settings)
                    else -> updater.download()
                }
            }
            .semantics { contentDescription = actionDesc },
    ) {
        Row(
            Modifier.padding(horizontal = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            if (downloading) {
                CircularProgressIndicator(
                    modifier = Modifier.size(13.dp),
                    strokeWidth = 1.8.dp,
                    color = contentColor,
                )
            } else {
                Icon(Icons.Filled.Download, null, tint = contentColor, modifier = Modifier.size(15.dp))
            }
            Text(
                label,
                color = contentColor,
                fontSize = 12.5.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun HomeContext.UpdateAction(updater: SummonAppUpdater) {
    val updateState = updater.state
    val ver = updateState.latest?.version?.takeIf { it.isNotBlank() }?.let { " v$it" }.orEmpty()
    if (updateState.downloaded != null) {
        DropdownMenuItem(
            text = { Text("安装更新$ver", color = palette.ok) },
            leadingIcon = { Icon(Icons.Filled.Download, null, tint = palette.ok) },
            onClick = { ui.menu = false; updater.install(context) },
        )
        HorizontalDivider(Modifier.padding(vertical = 4.dp), color = palette.hairline)
    } else if (updateState.downloading) {
        DropdownMenuItem(
            text = { Text("正在下载更新 ${updateState.progress}%", color = palette.textSecondary) },
            leadingIcon = { Icon(Icons.Filled.Download, null, tint = palette.textSecondary) },
            onClick = { ui.menu = false; openSheet(HomeSheet.Settings) },
        )
        HorizontalDivider(Modifier.padding(vertical = 4.dp), color = palette.hairline)
    } else if (updateState.latest != null) {
        DropdownMenuItem(
            text = { Text("下载更新$ver", color = palette.ok) },
            leadingIcon = { Icon(Icons.Filled.Download, null, tint = palette.ok) },
            onClick = { ui.menu = false; updater.download() },
        )
        HorizontalDivider(Modifier.padding(vertical = 4.dp), color = palette.hairline)
    }
}

@Composable
private fun HomeContext.QuotaActions(quotaTanks: List<SummonJson>) {
    val slots = modelQuotaSidebarSlots(store.modelSummary)
    if (slots.isNotEmpty()) {
        val shownIds = slots.map { it.tank["id"].stringValue }.toSet()
        val hiddenTanks = quotaTanks.filter { it["id"].stringValue !in shownIds }
        val hiddenAlert = hiddenTanks.any { it["alert"].bool == true }
        Box(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                slots.forEach { slot ->
                    val tankId = slot.tank["id"].stringValue.ifBlank { "chat" }
                    ModelQuotaCard(slot.tank, slot.roleLabel, Modifier.weight(1f)) {
                        ui.menu = false
                        openSheet(HomeSheet.Quota(tankId))
                    }
                }
            }
            if (hiddenTanks.isNotEmpty()) {
                val badgeColor = if (hiddenAlert) palette.warn else palette.textSecondary
                Text(
                    "+${hiddenTanks.size}",
                    fontSize = 9.5.sp,
                    lineHeight = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = badgeColor,
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .offset(x = (-2).dp, y = (-7).dp)
                        .background(palette.surface, CircleShape)
                        .border(0.8.dp, badgeColor.copy(alpha = 0.45f), CircleShape)
                        .padding(horizontal = 5.dp, vertical = 1.dp),
                )
            }
        }
    }
}

@Composable
private fun HomeContext.NavigationActions(hiddenEntries: List<HomeEntry>, onOpenPanel: () -> Unit) {
    HorizontalDivider(Modifier.padding(vertical = 4.dp), color = palette.hairline)
    DropdownMenuItem(text = { Text("面板") }, leadingIcon = { Icon(Icons.Filled.BarChart, null) }, onClick = { ui.menu = false; onOpenPanel() })
    DropdownMenuItem(text = { Text("设置") }, leadingIcon = { Icon(Icons.Filled.Settings, null) }, onClick = { ui.menu = false; openSheet(HomeSheet.Settings) })
    if (hiddenEntries.isNotEmpty()) {
        HorizontalDivider(Modifier.padding(vertical = 4.dp), color = palette.hairline)
        DropdownMenuItem(
            text = { Text("已隐藏群聊（${hiddenEntries.size}）") },
            leadingIcon = { Icon(Icons.Filled.VisibilityOff, null) },
            onClick = { ui.menu = false; ui.showHidden = true },
        )
    }
}

@Composable
private fun BoxScope.HomeSearch(home: HomeContext) {
    with(home) {
        Box(
            Modifier.fillMaxWidth().align(Alignment.BottomCenter)
                .background(Brush.verticalGradient(0f to Color.Transparent, 0.32f to palette.background.copy(alpha = 0.74f), 0.65f to palette.background.copy(alpha = 0.94f), 1f to palette.background))
                .navigationBarsPadding()
                .padding(start = 16.dp, end = 16.dp, top = 18.dp, bottom = 10.dp),
        ) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Surface(
                    shape = CircleShape,
                    color = palette.glassPill,
                    border = BorderStroke(0.8.dp, palette.bubbleStroke),
                    shadowElevation = 2.dp,
                    modifier = Modifier.size(48.dp).clip(CircleShape).clickable { openSheet(HomeSheet.Settings) },
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(Icons.Filled.Settings, "设置", tint = MaterialTheme.colorScheme.onSurface, modifier = Modifier.size(20.dp))
                    }
                }
                Surface(
                    shape = CircleShape,
                    color = palette.glassPill,
                    border = BorderStroke(0.8.dp, palette.bubbleStroke),
                    shadowElevation = 2.dp,
                    modifier = Modifier.weight(1f).height(48.dp),
                ) {
                    Row(
                        Modifier.fillMaxSize().padding(start = 16.dp, end = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(Icons.Filled.Search, null, tint = palette.textSecondary, modifier = Modifier.size(19.dp))
                        Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                            if (ui.query.isEmpty()) {
                                Text("搜索群聊", color = palette.textTertiary, style = MaterialTheme.typography.bodyLarge)
                            }
                            BasicTextField(
                                value = ui.query,
                                onValueChange = { ui.query = it },
                                singleLine = true,
                                textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
                                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                                modifier = Modifier.fillMaxWidth(),
                            )
                        }
                        if (ui.query.isNotEmpty()) {
                            IconButton(onClick = { ui.query = "" }, modifier = Modifier.size(30.dp)) {
                                Icon(Icons.Filled.Close, "清除搜索", tint = palette.textTertiary, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
            }
        }
    }
}

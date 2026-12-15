package org.lin0.relay

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Memory
import androidx.compose.material.icons.filled.Schedule
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

private class ProfileForm(store: SummonStore) {
    var userName by mutableStateOf(store.editableDisplayName)
    var didEditName by mutableStateOf(false)
    var savingName by mutableStateOf(false)
    var updatingAvatar by mutableStateOf(false)
    var profileError by mutableStateOf<String?>(null)
}

@Composable
fun SettingsScreen(
    store: SummonStore,
    updater: SummonAppUpdater,
    onOpenModels: () -> Unit,
    onOpenVault: () -> Unit,
    onOpenWakeups: () -> Unit,
    onOpenConnections: () -> Unit,
    onOpenDiagnostics: (() -> Unit)? = null,
    onBack: () -> Unit,
    embedded: Boolean = false,
) {
    val palette = LocalSummonPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val display = LocalSummonDisplay.current
    val profile = remember { ProfileForm(store) }
    ObserveProfile(store, profile)
    val avatarPicker = rememberPhotoPicker { uri ->
        if (profile.updatingAvatar) return@rememberPhotoPicker
        scope.launch {
            profile.updatingAvatar = true
            profile.profileError = null
            try {
                val dataUrl = encodeUserAvatarDataUrl(context, uri)
                store.uploadUserAvatar(dataUrl)
            } catch (failure: Exception) {
                profile.profileError = failure.localizedMessage?.takeIf { it.isNotBlank() } ?: "更新头像失败。"
            } finally {
                profile.updatingAvatar = false
            }
        }
    }
    val settingsBody: @Composable (Modifier, PaddingValues) -> Unit = { listModifier, listPadding ->
        LazyColumn(
            listModifier,
            contentPadding = listPadding,
        ) {
            item(key = "header") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Image(painterResource(R.drawable.summon_icon), null, Modifier.size(52.dp).clip(RoundedCornerShape(14.dp)))
                    Spacer(Modifier.width(16.dp))
                    Column {
                        Text("Summon Bot", style = MaterialTheme.typography.titleMedium)
                        Text("Android 原生客户端", color = palette.textSecondary)
                    }
                }
                Spacer(Modifier.height(16.dp))
            }
            item(key = "profile") {
                Column {
                    ProfilePhoto(store, scope, profile) { avatarPicker.launch(photoRequest()) }
                    ProfileName(store, scope, profile)
                }
            }
            item(key = "display") {
                Column {
                    Text("显示与外观", style = MaterialTheme.typography.titleSmall, color = palette.textSecondary)
                    DisplaySettingsControls()
                    TextButton(onClick = { display.reset() }) { Text("恢复默认显示") }
                    HorizontalDivider(Modifier.padding(vertical = 12.dp), color = palette.hairline)
                }
            }
            item(key = "connections") {
                ConnectionSettings(store, scope, onOpenModels, onOpenVault, onOpenWakeups, onOpenConnections, onOpenDiagnostics)
            }
            item(key = "account") { SettingsAccount(store, scope, onBack) }
            item(key = "updates") {
                ClientUpdateSettings(updater)
            }
        }
    }
    SettingsLayout(embedded, onBack, settingsBody)
}

@Composable
private fun ObserveProfile(store: SummonStore, profile: ProfileForm) {
    LaunchedEffect(store.activeNodeID) {
        profile.didEditName = false
        profile.userName = store.editableDisplayName
        profile.profileError = null
    }
    LaunchedEffect(store.activeNodeID, store.protocolReady) {
        if (!profile.didEditName) profile.userName = store.editableDisplayName
        if (store.protocolReady) {
            runCatching { store.fetchUserProfile() }.getOrNull()?.let { fetched ->
                if (!profile.didEditName) profile.userName = fetched.trimmedDisplayName.orEmpty()
            }
        }
    }
}

@Composable
private fun SettingsLayout(
    embedded: Boolean, onBack: () -> Unit,
    settingsBody: @Composable (Modifier, PaddingValues) -> Unit,
) {
    val palette = LocalSummonPalette.current
    if (embedded) {
        Column(Modifier.fillMaxWidth().imePadding()) {
            Text(
                "设置",
                style = MaterialTheme.typography.titleLarge,
                modifier = Modifier.padding(start = 20.dp, end = 20.dp, top = 2.dp, bottom = 8.dp),
            )
            settingsBody(
                Modifier.fillMaxWidth(),
                PaddingValues(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 28.dp),
            )
        }
    } else {
        Scaffold(
            containerColor = palette.background,
            topBar = {
                Row(
                    Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 8.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Filled.ArrowBack, "返回") }
                    Text("设置", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                }
            },
        ) { padding ->
            settingsBody(
                Modifier.fillMaxSize().padding(padding).imePadding(),
                PaddingValues(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 28.dp),
            )
        }
    }
}

@Composable
private fun ProfilePhoto(
    store: SummonStore, scope: CoroutineScope, profile: ProfileForm, choosePhoto: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    Text("个人资料", style = MaterialTheme.typography.titleSmall, color = palette.textSecondary)
    Spacer(Modifier.height(10.dp))
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        OwnerAvatar(
            name = store.userAvatarFallbackName,
            signedIn = store.hasOwnerIdentity,
            size = 56.dp,
            modifier = Modifier.border(1.dp, palette.bubbleStroke, CircleShape),
            avatarPath = store.userProfile?.normalizedAvatarPath,
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(store.userDisplayName, style = MaterialTheme.typography.titleSmall)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedButton(
                    enabled = !profile.updatingAvatar && store.protocolReady,
                    onClick = choosePhoto,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                ) {
                    Text(if (store.userProfile?.normalizedAvatarPath == null) "设置头像" else "更换头像")
                }
                if (store.userProfile?.normalizedAvatarPath != null) {
                    TextButton(
                        enabled = !profile.updatingAvatar && store.protocolReady,
                        onClick = {
                            if (profile.updatingAvatar) return@TextButton
                            scope.launch {
                                profile.updatingAvatar = true
                                profile.profileError = null
                                try {
                                    store.deleteUserAvatar()
                                } catch (failure: Exception) {
                                    profile.profileError = failure.localizedMessage?.takeIf { it.isNotBlank() } ?: "移除头像失败。"
                                } finally {
                                    profile.updatingAvatar = false
                                }
                            }
                        },
                    ) { Text("移除头像", color = palette.warn) }
                }
            }
            if (profile.updatingAvatar) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp)
                    Text("正在更新头像…", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                }
            } else if (!store.protocolReady) {
                Text("连接在线电脑后可修改头像与显示名称", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
            }
        }
    }
}

@Composable
private fun ProfileName(store: SummonStore, scope: CoroutineScope, profile: ProfileForm) {
    val palette = LocalSummonPalette.current
    Spacer(Modifier.height(10.dp))
    val trimmedName = profile.userName.trim()
    OutlinedTextField(
        value = profile.userName,
        onValueChange = { profile.userName = it; profile.didEditName = true },
        label = { Text("显示名称") },
        singleLine = true,
        modifier = Modifier.fillMaxWidth(),
    )
    if (trimmedName.length > 24) {
        Text("名字需要 1–24 个字", color = palette.warn, style = MaterialTheme.typography.bodySmall)
    }
    TextButton(
        enabled = !profile.savingName && store.protocolReady && trimmedName.isNotEmpty() && trimmedName.length <= 24 && trimmedName != store.editableDisplayName,
        onClick = {
            if (profile.savingName) return@TextButton
            scope.launch {
                profile.savingName = true
                profile.profileError = null
                try {
                    val updated = store.updateUserDisplayName(trimmedName)
                    profile.userName = updated.trimmedDisplayName.orEmpty()
                    profile.didEditName = false
                } catch (failure: Exception) {
                    profile.profileError = failure.localizedMessage?.takeIf { it.isNotBlank() } ?: "保存显示名称失败。"
                } finally {
                    profile.savingName = false
                }
            }
        },
    ) { Text(if (profile.savingName) "正在保存…" else "保存显示名称") }
    profile.profileError?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall) }
    Spacer(Modifier.height(10.dp))
}

@Composable
private fun ConnectionSettings(
    store: SummonStore,
    scope: CoroutineScope,
    onOpenModels: () -> Unit,
    onOpenVault: () -> Unit,
    onOpenWakeups: () -> Unit,
    onOpenConnections: () -> Unit,
    onOpenDiagnostics: (() -> Unit)?,
) {
    val palette = LocalSummonPalette.current
    Column {
        Text("模型、订阅与连接", style = MaterialTheme.typography.titleSmall, color = palette.textSecondary)
        Spacer(Modifier.height(6.dp))
        Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline)) {
            Column {
                PreviewMenuItem(Icons.Filled.Memory, "模型与引擎") { if (store.protocolReady) onOpenModels() }
                HorizontalDivider(color = palette.hairline)
                PreviewMenuItem(Icons.Filled.Lock, "凭据保险箱") { if (store.protocolReady) onOpenVault() }
                HorizontalDivider(color = palette.hairline)
                PreviewMenuItem(Icons.Filled.Schedule, "订阅与提醒") { if (store.protocolReady) onOpenWakeups() }
                HorizontalDivider(color = palette.hairline)
                PreviewMenuItem(Icons.Filled.Link, "执行连接与目录") { if (store.protocolReady) onOpenConnections() }
                if (onOpenDiagnostics != null) {
                    HorizontalDivider(color = palette.hairline)
                    PreviewMenuItem(Icons.Filled.BarChart, "后台运行诊断") { if (store.protocolReady) onOpenDiagnostics() }
                }
            }
        }
        if (store.protocolReady) {
            val ps = store.proactiveSettings
            val implicitOn = ps["implicit_proactive_enabled"].bool != false
            val quietOn = ps["quiet_hours"]["enabled"].bool != false
            val quietStart = ps["quiet_hours"]["start"].string ?: "23:00"
            val quietEnd = ps["quiet_hours"]["end"].string ?: "08:00"
            Spacer(Modifier.height(10.dp))
            Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline)) {
                Column(Modifier.padding(horizontal = 14.dp, vertical = 6.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("允许后台隐式主动提醒", style = MaterialTheme.typography.bodyMedium)
                        Switch(checked = implicitOn, onCheckedChange = { checked ->
                            scope.launch { runCatching { store.updateProactiveSettings(mapOf("implicit_proactive_enabled" to SummonJson.Bool(checked))) } }
                        })
                    }
                    HorizontalDivider(color = palette.hairline)
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("全局勿扰（$quietStart–$quietEnd）", style = MaterialTheme.typography.bodyMedium)
                        Switch(checked = quietOn, onCheckedChange = { checked ->
                            scope.launch {
                                runCatching {
                                    store.updateProactiveSettings(mapOf(
                                        "quiet_hours" to SummonJson.obj(
                                            "enabled" to SummonJson.Bool(checked),
                                            "start" to SummonJson.Str(quietStart),
                                            "end" to SummonJson.Str(quietEnd),
                                        ),
                                    ))
                                }
                            }
                        })
                    }
                }
            }
        }
        HorizontalDivider(Modifier.padding(vertical = 12.dp), color = palette.hairline)
    }
}

@Composable
private fun SettingsAccount(store: SummonStore, scope: CoroutineScope, onBack: () -> Unit) {
    val palette = LocalSummonPalette.current
    Column {
        Text("账号与已绑定电脑（${store.onlineNodes.size} 台在线）", style = MaterialTheme.typography.titleSmall, color = palette.textSecondary)
        Spacer(Modifier.height(6.dp))
        Text("账号：${store.settings.hubUsername ?: store.userDisplayName}", style = MaterialTheme.typography.bodyMedium)
        Text("中枢：${store.settings.baseURL.ifEmpty { SummonApiClient.DEFAULT_HUB_URL.ifEmpty { "未配置" } }}", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
        Text("实时连接：${if (store.isConnected) "已连接" else "重连中"}", color = palette.textSecondary, style = MaterialTheme.typography.bodySmall)
        Spacer(Modifier.height(8.dp))
        if (store.hubNodes.isNotEmpty()) {
            Surface(shape = RoundedCornerShape(14.dp), color = palette.surface, border = BorderStroke(0.6.dp, palette.hairline)) {
                Column {
                    store.hubNodes.forEachIndexed { idx, node ->
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable(enabled = node.online && node.id != store.activeNodeID) {
                                    scope.launch { store.switchNode(node.id) }
                                }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f)) {
                                Text(node.name, color = if (node.online) MaterialTheme.colorScheme.onSurface else palette.textSecondary)
                                Text(if (node.online) "在线" else "离线", style = MaterialTheme.typography.bodySmall, color = palette.textSecondary)
                            }
                            if (node.id == store.activeNodeID) {
                                Text("当前配置", style = MaterialTheme.typography.labelSmall, color = palette.textSecondary)
                            }
                        }
                        if (idx < store.hubNodes.lastIndex) HorizontalDivider(color = palette.hairline)
                    }
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        OutlinedButton(
            onClick = { scope.launch { store.logoutHub(); onBack() } },
            modifier = Modifier.fillMaxWidth(),
        ) { Text("退出账号", color = palette.warn) }
        HorizontalDivider(Modifier.padding(vertical = 12.dp), color = palette.hairline)
    }
}

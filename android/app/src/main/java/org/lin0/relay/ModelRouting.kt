package org.lin0.relay

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

@Composable
internal fun ModelEditor.Routing() {
    with(form) {
        val configuredConnections = data["connections"].array.orEmpty().filter { it["configured"].bool == true }
        val enabledEngines = data["enabledEngines"].array.orEmpty()
        if (configuredConnections.isNotEmpty() || enabledEngines.isNotEmpty()) {
            val routing = data["roleRouting"]
            Surface(shape = RoundedCornerShape(18.dp), color = palette.surface) {
                Column(Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Text("模型分配", style = MaterialTheme.typography.titleMedium)
                        TextButton(enabled = !busy, onClick = {
                            perform {
                                val res = store.request("/api/model-settings/auto-recommend", "POST", SummonJson.obj("apply" to SummonJson.Bool(true)))
                                data = res
                                notice = res["autoRecommendation"]["rationale"].string ?: "AI 已自动填写"
                                store.refreshModelUsage(false)
                            }
                        }) { Text("✨ AI 自动填写") }
                    }
                    if (configuredConnections.isNotEmpty()) {
                        WorkStyle()
                        DeepDiscuss(configuredConnections, enabledEngines)
                        Roles(routing, configuredConnections)
                    }
                    if (enabledEngines.isNotEmpty()) EngineTiers(enabledEngines)
                }
            }
        }
    }
}

@Composable
private fun ModelEditor.WorkStyle() {
    with(form) {
        val workStyles = listOf(
            Triple("balanced", "标准均衡（推荐）", "主对话平衡档，独立 Pi 标准工作档"),
            Triple("economy", "省流", "主对话轻度思考，独立 Pi 平衡档"),
            Triple("deep", "深度攻坚", "主对话深度推理，独立 Pi 维持标准上限"),
        )
        val currentWorkStyle = data["workStyle"].string.orEmpty().ifBlank { "balanced" }
        val currentStyleTitle = workStyles.firstOrNull { it.first == currentWorkStyle }?.second ?: "标准均衡（推荐）"
        var workStyleMenuOpen by remember { mutableStateOf(false) }
        Text("工作风格（自动映射主对话与独立 Pi 思考深度）", color = palette.textSecondary, style = MaterialTheme.typography.labelMedium)
        Box {
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(palette.surfaceElevated)
                    .clickable(enabled = !busy) { workStyleMenuOpen = true }.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("工作风格", style = MaterialTheme.typography.bodyMedium)
                Text(currentStyleTitle, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            DropdownMenu(expanded = workStyleMenuOpen, onDismissRequest = { workStyleMenuOpen = false }, modifier = Modifier.heightIn(max = 300.dp)) {
                workStyles.forEach { (styleKey, styleTitle, styleDesc) ->
                    DropdownMenuItem(text = { Text("$styleTitle · $styleDesc") }, onClick = {
                        workStyleMenuOpen = false
                        perform {
                            data = store.request(
                                "/api/model-settings/routing",
                                "POST",
                                SummonJson.obj("workStyle" to SummonJson.Str(styleKey), "merge" to SummonJson.Bool(true)),
                            )
                        }
                    })
                }
            }
        }
    }
}

@Composable
private fun ModelEditor.DeepDiscuss(configuredConnections: List<SummonJson>, enabledEngines: List<SummonJson>) {
    with(form) {
        val deepLabel = data["effectiveDeepTrack"]["label"].string.orEmpty().ifBlank { "自动托管（推荐）" }
        var menuOpen by remember { mutableStateOf(false) }
        Box {
            Row(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(palette.surfaceElevated)
                    .clickable(enabled = !busy) { menuOpen = true }.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text("方案深思", style = MaterialTheme.typography.bodyMedium)
                Spacer(Modifier.width(12.dp))
                Text(deepLabel, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }, modifier = Modifier.heightIn(max = 320.dp)) {
                DropdownMenuItem(text = { Text("自动托管（推荐 · 按家底与油箱择优）") }, onClick = {
                    menuOpen = false
                    perform {
                        data = store.request(
                            "/api/model-settings/routing",
                            "POST",
                            SummonJson.obj("deepDiscuss" to SummonJson.obj("mode" to SummonJson.Str("auto")), "merge" to SummonJson.Bool(true)),
                        )
                    }
                })
                DropdownMenuItem(text = { Text("关闭（始终仅用常规主脑）") }, onClick = {
                    menuOpen = false
                    perform {
                        data = store.request(
                            "/api/model-settings/routing",
                            "POST",
                            SummonJson.obj("deepDiscuss" to SummonJson.obj("mode" to SummonJson.Str("off")), "merge" to SummonJson.Bool(true)),
                        )
                    }
                })
                configuredConnections.filter { !isVisionUnsupported(it) }.forEach { conn ->
                    val cid = conn["id"].stringValue
                    val cname = conn["name"].stringValue
                    val cmodel = conn["model"].stringValue
                    DropdownMenuItem(text = { Text("聊天 · $cname · $cmodel") }, onClick = {
                        menuOpen = false
                        perform {
                            data = store.request(
                                "/api/model-settings/routing",
                                "POST",
                                SummonJson.obj(
                                    "deepDiscuss" to SummonJson.obj(
                                        "mode" to SummonJson.Str("chat"),
                                        "connection_id" to SummonJson.Str(cid),
                                        "model" to SummonJson.Str(cmodel),
                                        "thinking_level" to SummonJson.Null,
                                    ),
                                    "merge" to SummonJson.Bool(true),
                                ),
                            )
                        }
                    })
                }
                enabledEngines.forEach { eng ->
                    val eid = eng["id"].stringValue
                    val ename = eng["name"].stringValue
                    DropdownMenuItem(text = { Text("工作引擎只读热会话 · $ename") }, onClick = {
                        menuOpen = false
                        perform {
                            data = store.request(
                                "/api/model-settings/routing",
                                "POST",
                                SummonJson.obj(
                                    "deepDiscuss" to SummonJson.obj(
                                        "mode" to SummonJson.Str("engine"),
                                        "engine_id" to SummonJson.Str(eid),
                                    ),
                                    "merge" to SummonJson.Bool(true),
                                ),
                            )
                        }
                    })
                }
            }
        }
    }
}

@Composable
private fun ModelEditor.Roles(routing: SummonJson, configuredConnections: List<SummonJson>) {
    with(form) {
        Text("聊天角色（群聊 · 快读 · 独立 Pi）", color = palette.textSecondary, style = MaterialTheme.typography.labelMedium)
        val resolvedThinkingMap = data["resolvedRoleThinking"]
        listOf(
            Triple("fast_read", "快读", false),
            Triple("task_observer", "任务监督", true),
            Triple("room_dream", "后台记忆整理", true),
            Triple("conversation", "主对话", false),
            Triple("pi_session", "独立 Pi", false),
        ).forEach { (roleKey, roleTitle, optionalFollowFast) ->
            val slot = routing[roleKey]
            val currentConnId = slot["connection_id"].string.orEmpty()
            val currentModel = slot["model"].string.orEmpty()
            val resolvedThinking = resolvedThinkingMap[roleKey].string.orEmpty()
            val isManagedRole = roleKey == "task_observer"
            val thinkingSuffix = if (resolvedThinking.isBlank()) "" else if (isManagedRole) " · 系统托管($resolvedThinking)" else " · $resolvedThinking"
            val choices = buildList {
                if (optionalFollowFast) add("__follow_fast__" to "跟随快读（默认）")
                configuredConnections.forEach { conn ->
                    val cid = conn["id"].stringValue
                    val cname = conn["name"].stringValue
                    val cmodel = conn["model"].stringValue
                    val visionTag = if ((roleKey == "conversation" || roleKey == "pi_session") && isVisionUnsupported(conn)) "（不支持看图）" else ""
                    add("$cid||$cmodel" to (if (cmodel.isNotBlank()) "$cname · $cmodel" else cname) + visionTag)
                }
            }
            val currentKey = if (currentConnId.isEmpty() && optionalFollowFast) "__follow_fast__" else "$currentConnId||$currentModel"
            val baseLabel = choices.firstOrNull { it.first == currentKey }?.second
                ?: if (currentConnId.isEmpty() && optionalFollowFast) "跟随快读（默认）"
                else {
                    val cname = configuredConnections.firstOrNull { it["id"].string == currentConnId }?.get("name")?.string ?: currentConnId
                    if (currentModel.isNotBlank()) "$cname · $currentModel" else cname.ifBlank { "默认" }
                }
            val currentLabel = baseLabel + thinkingSuffix
            var menuOpen by remember(roleKey) { mutableStateOf(false) }
            Box {
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(palette.surfaceElevated)
                        .clickable(enabled = !busy) { menuOpen = true }.padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(roleTitle, style = MaterialTheme.typography.bodyMedium)
                    Text(currentLabel, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }, modifier = Modifier.heightIn(max = 300.dp)) {
                    choices.forEach { (choiceKey, label) ->
                        DropdownMenuItem(text = { Text(label) }, onClick = {
                            menuOpen = false
                            perform {
                                val next = routing.obj.orEmpty().toMutableMap()
                                if (choiceKey == "__follow_fast__") {
                                    next[roleKey] = SummonJson.Null
                                } else {
                                    val parts = choiceKey.split("||", limit = 2)
                                    next[roleKey] = SummonJson.obj(
                                        "connection_id" to SummonJson.Str(parts.getOrElse(0) { "" }),
                                        "model" to SummonJson.Str(parts.getOrElse(1) { "" }),
                                        "thinking_level" to SummonJson.Null,
                                    )
                                }
                                data = store.request("/api/model-settings/routing", "POST", SummonJson.obj("roleRouting" to SummonJson.Obj(next), "merge" to SummonJson.Bool(true)))
                            }
                        })
                    }
                }
            }
        }
    }
}

@Composable
private fun ModelEditor.EngineTiers(enabledEngines: List<SummonJson>) {
    with(form) {
        Text("工作引擎分档（后台写代码与排障）", color = palette.textSecondary, style = MaterialTheme.typography.labelMedium)
        enabledEngines.forEach { eng ->
            val engId = eng["id"].stringValue
            val engName = eng["name"].stringValue
            val engModels = eng["models"].array.orEmpty()
            val tiers = eng["tiers"]
            listOf(Triple("standard", "常规", true), Triple("deep", "深度", false), Triple("fast", "轻量", false)).forEach { (tierKey, tierTitle, required) ->
                val curModel = tiers[tierKey]["model"].stringValue
                val curEffort = tiers[tierKey]["effort"].stringValue
                val label = if (curModel.isBlank()) "不启用" else if (curEffort.isBlank()) curModel else "$curModel ($curEffort)"
                var open by remember(engId, tierKey) { mutableStateOf(false) }
                Box {
                    Row(
                        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(palette.surfaceElevated)
                            .clickable(enabled = !busy && engModels.isNotEmpty()) { open = true }.padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text("$engName · $tierTitle", style = MaterialTheme.typography.bodyMedium)
                        Text(label, color = palette.textSecondary, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }, modifier = Modifier.heightIn(max = 300.dp)) {
                        if (!required) {
                            DropdownMenuItem(text = { Text("不启用") }, onClick = {
                                open = false
                                perform {
                                    data = store.request("/api/model-settings/routing", "POST", SummonJson.obj(
                                        "engineRouting" to SummonJson.obj(engId to SummonJson.obj(tierKey to SummonJson.Null)),
                                        "merge" to SummonJson.Bool(true),
                                    ))
                                }
                            })
                        }
                        engModels.forEach { m ->
                            val mid = m["id"].stringValue
                            val mname = m["name"].stringValue.ifBlank { mid }
                            DropdownMenuItem(text = { Text(mname) }, onClick = {
                                open = false
                                perform {
                                    val effort = curEffort.ifBlank { when (tierKey) { "deep" -> "xhigh"; "fast" -> "low"; else -> "high" } }
                                    data = store.request("/api/model-settings/routing", "POST", SummonJson.obj(
                                        "engineRouting" to SummonJson.obj(
                                            engId to SummonJson.obj(
                                                tierKey to SummonJson.obj("model" to SummonJson.Str(mid), "effort" to SummonJson.Str(effort))
                                            )
                                        ),
                                        "merge" to SummonJson.Bool(true),
                                    ))
                                }
                            })
                        }
                    }
                }
            }
        }
    }
}

package org.lin0.relay

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

suspend fun SummonStore.refreshModelUsage(force: Boolean = false): SummonJson =
    request("/api/model-settings/usage", "POST", SummonJson.obj("force" to SummonJson.Bool(force))).also { modelSummary = it }

suspend fun SummonStore.request(path: String, method: String = "GET", body: SummonJson? = null, clientID: String? = null): SummonJson {
    val connection = connectionGeneration
    val node = nodeGeneration
    val api = apiClient()
    try {
        val result = withContext(Dispatchers.IO) { api.requestJson(path, method, body, clientID) }
        if (connection != connectionGeneration || node != nodeGeneration) throw CancellationException()
        return result
    } catch (error: SummonApiException) {
        if (connection == connectionGeneration && node == nodeGeneration && error.interruptsProtocol) handle(error)
        throw error
    }
}

suspend fun SummonStore.read(ref: SummonReference, cursor: String? = null): SummonJson {
    val path = ref.path
    if (path != null) return request(path + (cursor?.let { "?cursor=" + SummonApiClient.component(it) }).orEmpty())
    return request("/api/platform/read", "POST", SummonJson.obj("arguments" to SummonJson.obj("ref" to ref.toJson())))["result"]
}

suspend fun SummonStore.executionPage(path: String, cursor: String? = null): SummonJson =
    request(path + (if ('?' in path) "&" else "?") + "order=recent" + (cursor?.let { "&cursor=" + SummonApiClient.component(it) } ?: ""))

suspend fun SummonStore.list(path: String): List<SummonJson> {
    val items = mutableListOf<SummonJson>()
    val visited = mutableSetOf<String>()
    var cursor: String? = null
    do {
        if (cursor != null && !visited.add(cursor)) break
        val endpoint = path + (cursor?.let { (if ("?" in path) "&" else "?") + "cursor=" + SummonApiClient.component(it) }).orEmpty()
        val page = request(endpoint)
        items += page["items"].array.orEmpty()
        cursor = page["next_cursor"].string
    } while (cursor != null)
    return items
}

internal fun SummonStore.apiClient(): SummonApiClient {
    val api = client ?: throw SummonApiException.noConnection
    if (!protocolReady) throw SummonApiException(protocolNotice ?: "正在连接实例。")
    return api
}

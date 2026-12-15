package org.lin0.relay

import android.graphics.BitmapFactory
import android.util.LruCache
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Share
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private object SummonImageCache {
    private val cache = object : LruCache<String, ImageBitmap>(32 * 1024 * 1024) {
        override fun sizeOf(key: String, value: ImageBitmap): Int =
            (value.width * value.height * 4).coerceAtLeast(1)
    }

    fun get(key: String): ImageBitmap? = cache.get(key)
    fun put(key: String, bitmap: ImageBitmap) { cache.put(key, bitmap) }

    fun decodeSampled(bytes: ByteArray, maxDim: Int = 640): ImageBitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
        var sample = 1
        while ((bounds.outWidth / sample) > maxDim * 2 || (bounds.outHeight / sample) > maxDim * 2) {
            sample *= 2
        }
        val opts = BitmapFactory.Options().apply { inSampleSize = sample }
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)?.asImageBitmap()
    }
}

internal data class ChatMediaItem(
    val id: String,
    val name: String,
    val thumbPath: String,
    val fullPath: String,
    val downloadPath: String,
)

internal fun extractChatMediaItems(message: SummonMessage): List<ChatMediaItem> {
    val result = mutableListOf<ChatMediaItem>()
    for (att in message.attachments) {
        if (!att.isImage) continue
        val preview = att.resolvedPreviewPath ?: continue
        val thumb = preview + (if (preview.contains("?")) "&" else "?") + "thumb=1"
        result += ChatMediaItem(
            id = "att:${att.id}",
            name = att.name,
            thumbPath = thumb,
            fullPath = preview,
            downloadPath = att.downloadPath,
        )
    }
    for (ref in message.references) {
        if (ref.kind != "workspace_file") continue
        val fp = ref.filePath?.takeIf { SummonAttachment.isImageFileName(it) } ?: continue
        val basePath = ref.path ?: continue
        val preview = basePath + (if (basePath.contains("?")) "&" else "?") + "preview=1"
        val thumb = "$preview&thumb=1"
        val name = fp.substringAfterLast('/').ifBlank { fp }
        result += ChatMediaItem(
            id = "ws:${ref.workspaceId.orEmpty()}:$fp",
            name = name,
            thumbPath = thumb,
            fullPath = preview,
            downloadPath = basePath,
        )
    }
    return result
}

@Composable
internal fun StagedImageThumb(store: SummonStore, item: SummonAttachment, onRemove: () -> Unit) {
    val palette = LocalSummonPalette.current
    var bitmap by remember(item.id) { mutableStateOf(SummonImageCache.get("staged:${item.id}")) }
    LaunchedEffect(item.id) {
        if (bitmap != null) return@LaunchedEffect
        val file = store.stagedAttachmentFile(item) ?: return@LaunchedEffect
        val decoded = withContext(Dispatchers.IO) {
            runCatching { SummonImageCache.decodeSampled(file.readBytes(), 180) }.getOrNull()
        }
        if (decoded != null) {
            SummonImageCache.put("staged:${item.id}", decoded)
            bitmap = decoded
        }
    }
    Box(Modifier.padding(top = 5.dp, end = 5.dp)) {
        Surface(
            shape = RoundedCornerShape(12.dp),
            color = palette.surface,
            border = BorderStroke(0.7.dp, palette.bubbleStroke),
            modifier = Modifier.size(60.dp),
        ) {
            val img = bitmap
            if (img != null) {
                Image(img, item.name, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            } else {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Icon(Icons.Filled.Image, null, tint = palette.textSecondary, modifier = Modifier.size(22.dp))
                }
            }
        }
        Box(
            modifier = Modifier
                .align(Alignment.TopEnd)
                .offset(x = 5.dp, y = (-5).dp)
                .size(20.dp)
                .clip(CircleShape)
                .background(Color.Black.copy(alpha = 0.76f))
                .clickable(onClick = onRemove),
            contentAlignment = Alignment.Center,
        ) {
            Icon(Icons.Filled.Close, "移除图片", tint = Color.White, modifier = Modifier.size(12.dp))
        }
    }
}

@Composable
private fun CachedMediaImage(
    store: SummonStore,
    item: ChatMediaItem,
    loadThumb: Boolean,
    maxDim: Int,
    modifier: Modifier = Modifier,
) {
    val palette = LocalSummonPalette.current
    val path = if (loadThumb) item.thumbPath else item.fullPath
    val cacheKey = "${store.activeNodeID.orEmpty()}:$path:$maxDim"
    var bitmap by remember(cacheKey) { mutableStateOf(SummonImageCache.get(cacheKey)) }
    var failed by remember(cacheKey) { mutableStateOf(false) }

    LaunchedEffect(cacheKey, store.protocolReady) {
        if (bitmap != null || !store.protocolReady) return@LaunchedEffect
        failed = false
        val decoded = runCatching {
            val bytes = store.imageBytes(path, thumb = loadThumb)
            withContext(Dispatchers.IO) { SummonImageCache.decodeSampled(bytes, maxDim) }
        }.getOrNull()
        if (decoded != null) {
            SummonImageCache.put(cacheKey, decoded)
            bitmap = decoded
        } else {
            failed = true
        }
    }

    Box(modifier, contentAlignment = Alignment.Center) {
        val img = bitmap
        when {
            img != null -> Image(
                bitmap = img,
                contentDescription = item.name,
                contentScale = ContentScale.Fit,
                modifier = Modifier.fillMaxSize(),
            )
            failed -> Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Icon(Icons.Filled.Image, null, tint = palette.textSecondary)
                Text(item.name, style = MaterialTheme.typography.labelSmall, color = palette.textSecondary, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            else -> CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
        }
    }
}

@Composable
internal fun ChatMediaGallery(store: SummonStore, items: List<ChatMediaItem>) {
    val palette = LocalSummonPalette.current
    var lightboxIndex by remember { mutableStateOf<Int?>(null) }

    if (items.size == 1) {
        val first = items.first()
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = palette.surface.copy(alpha = 0.72f),
            border = BorderStroke(0.7.dp, palette.bubbleStroke),
            modifier = Modifier
                .widthIn(max = 268.dp)
                .height(216.dp)
                .clip(RoundedCornerShape(16.dp))
                .clickable { lightboxIndex = 0 },
        ) {
            CachedMediaImage(store, first, loadThumb = true, maxDim = 640, modifier = Modifier.fillMaxSize())
        }
    } else if (items.size > 1) {
        ChatMediaPager(store, items) { lightboxIndex = it }
    }

    lightboxIndex?.let { startIdx ->
        ChatImageLightboxDialog(store, items, startIdx) { lightboxIndex = null }
    }
}

@Composable
private fun ChatMediaPager(store: SummonStore, items: List<ChatMediaItem>, onOpen: (Int) -> Unit) {
    val palette = LocalSummonPalette.current
    val pagerState = rememberPagerState(pageCount = { items.size })
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = palette.surface.copy(alpha = 0.72f),
        border = BorderStroke(0.7.dp, palette.bubbleStroke),
        modifier = Modifier.width(268.dp).height(216.dp),
    ) {
        Box(Modifier.fillMaxSize()) {
            HorizontalPager(
                state = pagerState,
                beyondViewportPageCount = 1,
                modifier = Modifier.fillMaxSize(),
            ) { page ->
                val item = items[page]
                CachedMediaImage(
                    store = store,
                    item = item,
                    loadThumb = true,
                    maxDim = 640,
                    modifier = Modifier
                        .fillMaxSize()
                        .clickable { onOpen(page) },
                )
            }
            Box(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(8.dp)
                    .clip(CircleShape)
                    .background(Color.Black.copy(alpha = 0.56f))
                    .padding(horizontal = 8.dp, vertical = 3.dp),
            ) {
                Text(
                    "${pagerState.currentPage + 1} / ${items.size}",
                    color = Color.White,
                    fontSize = 11.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
            if (items.size <= 8) {
                Row(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(bottom = 8.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.42f))
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    repeat(items.size) { idx ->
                        val active = idx == pagerState.currentPage
                        Box(
                            Modifier
                                .size(if (active) 6.dp else 5.dp)
                                .clip(CircleShape)
                                .background(if (active) Color.White else Color.White.copy(alpha = 0.45f)),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ChatImageLightboxDialog(
    store: SummonStore,
    items: List<ChatMediaItem>,
    initialIndex: Int,
    onDismiss: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val pagerState = rememberPagerState(initialPage = initialIndex.coerceIn(0, items.lastIndex), pageCount = { items.size })
    var saving by remember { mutableStateOf(false) }
    var saveError by remember { mutableStateOf<String?>(null) }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.94f))) {
            LightboxPages(pagerState, store, items)
            val current = items[pagerState.currentPage.coerceIn(0, items.lastIndex)]
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .statusBarsPadding()
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                IconButton(onClick = onDismiss) {
                    Icon(Icons.Filled.Close, "关闭", tint = Color.White)
                }
                Text(
                    text = if (items.size > 1) "${pagerState.currentPage + 1} / ${items.size} · ${current.name}" else current.name,
                    color = Color.White,
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
                )
                IconButton(
                    enabled = !saving && store.protocolReady,
                    onClick = {
                        scope.launch {
                            saving = true; saveError = null
                            try {
                                val saved = store.downloadMedia(current.downloadPath, current.name)
                                shareFile(context, saved, "image/*")
                            } catch (e: Exception) {
                                saveError = e.localizedMessage
                            } finally {
                                saving = false
                            }
                        }
                    },
                ) {
                    if (saving) CircularProgressIndicator(Modifier.size(18.dp), color = Color.White, strokeWidth = 2.dp)
                    else Icon(Icons.Filled.Download, "保存或分享原图", tint = Color.White)
                }
            }
            saveError?.let { msg ->
                Text(
                    msg,
                    color = Color.White,
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .navigationBarsPadding()
                        .padding(bottom = 24.dp)
                        .clip(CircleShape)
                        .background(Color(0xCCDC2626))
                        .padding(horizontal = 14.dp, vertical = 6.dp),
                )
            }
        }
    }
}

@Composable
private fun LightboxPages(pagerState: PagerState, store: SummonStore, items: List<ChatMediaItem>) {
    HorizontalPager(
        state = pagerState,
        beyondViewportPageCount = 1,
        modifier = Modifier.fillMaxSize().padding(vertical = 56.dp),
    ) { page ->
        CachedMediaImage(
            store = store,
            item = items[page],
            loadThumb = false,
            maxDim = 2048,
            modifier = Modifier.fillMaxSize().padding(8.dp),
        )
    }
}

@Composable
internal fun AttachmentRow(store: SummonStore, attachment: SummonAttachment) {
    val palette = LocalSummonPalette.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var downloading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var file by remember { mutableStateOf<java.io.File?>(null) }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Surface(
            shape = RoundedCornerShape(16.dp),
            color = palette.surface,
            border = BorderStroke(0.7.dp, palette.bubbleStroke),
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
                .clickable(enabled = !downloading && !attachment.staged && !attachment.unavailable && store.protocolReady) {
                    scope.launch {
                        downloading = true
                        try {
                            val saved = store.attachmentFile(attachment)
                            file = saved
                            shareFile(context, saved, attachment.mimeType)
                        } catch (exception: Exception) { error = exception.message }
                        finally { downloading = false }
                    }
                },
        ) {
            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                if (downloading) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp)
                else Icon(
                    if (attachment.mimeType.startsWith("image/")) Icons.Filled.Image else Icons.Filled.Description,
                    null,
                    tint = palette.textSecondary,
                )
                Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
                    Text(attachment.name, maxLines = 2)
                    Text(
                        if (attachment.unavailable) "附件不可用" else formatBytes(attachment.size),
                        color = palette.textSecondary,
                        style = MaterialTheme.typography.labelSmall,
                    )
                }
                Icon(Icons.Filled.Download, null, tint = palette.textSecondary)
            }
        }
        file?.let { saved ->
            TextButton(onClick = { shareFile(context, saved, attachment.mimeType) }) {
                Icon(Icons.Filled.Share, null); Spacer(Modifier.width(6.dp)); Text("分享文件")
            }
        }
        error?.let { Text(it, color = palette.warn, style = MaterialTheme.typography.bodySmall) }
    }
}

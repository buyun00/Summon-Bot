package org.lin0.relay

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PushPin
import androidx.compose.material.icons.filled.VisibilityOff
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

@Composable
internal fun HomeEntryAvatar(entry: HomeEntry, bots: List<SummonBot>, size: Dp) {
    val store = LocalSummonStore.current
    val sameNode = entry.nodeId.isEmpty() || entry.nodeId == store?.activeNodeID
    val workingIDs = if (sameNode && store?.isConnected == true && !entry.room.isArchived) {
        store.workingBotIDsForRoom(entry.room.id)
    } else emptySet()
    RoomAvatar(
        entry.room,
        bots,
        size,
        workingBotIDs = workingIDs,
        animated = sameNode && !entry.room.isArchived,
    )
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun HomeConversationRow(
    entry: HomeEntry,
    bots: List<SummonBot>,
    isPinned: Boolean,
    isSwipedOpen: Boolean,
    onSwipeOpenChanged: (Boolean) -> Unit,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    onTogglePin: () -> Unit,
    onHide: () -> Unit,
) {
    val palette = LocalSummonPalette.current
    val isDark = LocalSummonIsDark.current
    val density = LocalDensity.current
    val revealWidthPx = with(density) { 124.dp.toPx() }
    var dragOffset by remember(entry.key) { mutableFloatStateOf(0f) }
    var isDragging by remember(entry.key) { mutableStateOf(false) }

    LaunchedEffect(isSwipedOpen) {
        if (!isDragging) {
            dragOffset = if (isSwipedOpen) -revealWidthPx else 0f
        }
    }

    val animatedOffset by animateFloatAsState(
        targetValue = dragOffset,
        animationSpec = spring(dampingRatio = 0.85f, stiffness = 420f),
        label = "rowSwipeOffset",
    )
    val currentOffset = if (isDragging) dragOffset else animatedOffset

    Box(Modifier.fillMaxWidth()) {
        if (currentOffset < -1f) {
            SwipeButtons(isDark, isPinned, onTogglePin, onHide)
        }

        Row(
            Modifier
                .fillMaxWidth()
                .offset { IntOffset(currentOffset.roundToInt(), 0) }
                .background(palette.background)
                .pointerInput(entry.key, revealWidthPx) {
                    fun settleDrag() {
                        isDragging = false
                        val shouldOpen = dragOffset < -revealWidthPx * 0.42f
                        dragOffset = if (shouldOpen) -revealWidthPx else 0f
                        onSwipeOpenChanged(shouldOpen)
                    }
                    detectHorizontalDragGestures(
                        onDragStart = { isDragging = true },
                        onHorizontalDrag = { _, dragAmount ->
                            dragOffset = (dragOffset + dragAmount).coerceIn(-revealWidthPx, 0f)
                        },
                        onDragEnd = ::settleDrag,
                        onDragCancel = ::settleDrag,
                    )
                }
                .combinedClickable(
                    onClick = {
                        if (isSwipedOpen || dragOffset < -8f) {
                            dragOffset = 0f
                            onSwipeOpenChanged(false)
                        } else {
                            onClick()
                        }
                    },
                    onLongClick = {
                        dragOffset = 0f
                        onSwipeOpenChanged(false)
                        onLongClick()
                    },
                )
                .padding(horizontal = 20.dp, vertical = 15.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ConversationSummary(entry, bots)
        }
    }
}

@Composable
private fun BoxScope.SwipeButtons(
    isDark: Boolean, isPinned: Boolean, onTogglePin: () -> Unit, onHide: () -> Unit,
) {
    Row(
        Modifier.align(Alignment.CenterEnd).padding(end = 20.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Surface(
            shape = CircleShape,
            color = if (isDark) Color(0xFF565A63) else Color(0xFFA6AAB3),
            modifier = Modifier.size(46.dp).clip(CircleShape).clickable(onClick = onTogglePin),
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    Icons.Filled.PushPin,
                    if (isPinned) "取消置顶" else "置顶",
                    tint = Color.White,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
        Surface(
            shape = CircleShape,
            color = Color(0xFFE53935),
            modifier = Modifier.size(46.dp).clip(CircleShape).clickable(onClick = onHide),
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    Icons.Filled.VisibilityOff,
                    "隐藏",
                    tint = Color.White,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}

@Composable
private fun RowScope.ConversationSummary(entry: HomeEntry, bots: List<SummonBot>) {
    val palette = LocalSummonPalette.current
    Box {
        HomeEntryAvatar(entry, bots, 52.dp)
        if (entry.isWorking) {
            Box(
                Modifier.align(Alignment.BottomEnd)
                    .size(11.dp)
                    .clip(CircleShape)
                    .background(palette.warn)
                    .border(2.dp, palette.background, CircleShape),
            )
        }
    }
    Spacer(Modifier.width(15.dp))
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
                entry.title,
                style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.SemiBold),
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            entry.room.pendingPrompt?.takeIf { !entry.room.isArchived }?.let { pending ->
                Spacer(Modifier.width(6.dp))
                Surface(
                    shape = CircleShape,
                    color = if (pending.isStrongConfirm) Color(0xFFEA580C) else Color(0x33F59E0B),
                ) {
                    Text(
                        if (pending.isStrongConfirm) "待确认" else "等你回复",
                        color = if (pending.isStrongConfirm) Color.White else Color(0xFFD97706),
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Bold),
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                        maxLines = 1,
                    )
                }
            }
            if (entry.timestamp.isNotEmpty()) {
                Spacer(Modifier.width(8.dp))
                Text(entry.timestamp, color = palette.textTertiary, style = MaterialTheme.typography.labelSmall)
            }
        }
        Text(
            entry.preview,
            color = if (entry.isWorking) palette.warn else palette.textSecondary,
            style = MaterialTheme.typography.bodySmall,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

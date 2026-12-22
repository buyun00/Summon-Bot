package org.lin0.relay

import android.content.Context
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.foundation.Image
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlin.math.*

private object PaperAnimationSetting {
    private var initialized = false
    private var enabledState by mutableStateOf(true)

    fun isEnabled(context: Context): Boolean {
        if (!initialized) {
            initialized = true
            val resolver = context.applicationContext.contentResolver
            val setting = Settings.Global.ANIMATOR_DURATION_SCALE
            fun read() = Settings.Global.getFloat(resolver, setting, 1f) != 0f
            val current = read()
            if (enabledState != current) enabledState = current
            val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
                override fun onChange(selfChange: Boolean) {
                    enabledState = read()
                }
            }
            runCatching {
                resolver.registerContentObserver(Settings.Global.getUriFor(setting), false, observer)
            }
        }
        return enabledState
    }
}

@Composable
internal fun paperAnimationEnabled(): Boolean {
    return PaperAnimationSetting.isEnabled(LocalContext.current)
}

// Single shared Choreographer clock aligned to native 20fps clip cadence; read ONLY inside Canvas draw phase
// so animating avatars trigger ZERO Jetpack Compose recompositions and ZERO per-avatar coroutines.
internal object PaperClock {
    private const val DELAY_MS = 44L
    var tickNanos by mutableLongStateOf(0L)
        private set
    private var subscribers = 0
    private var running = false
    private val callback = object : android.view.Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            if (!running) return
            tickNanos = frameTimeNanos
            android.view.Choreographer.getInstance().postFrameCallbackDelayed(this, DELAY_MS)
        }
    }

    fun acquire() {
        subscribers += 1
        if (!running && subscribers > 0) {
            running = true
            android.view.Choreographer.getInstance().postFrameCallback(callback)
        }
    }

    fun release() {
        subscribers = (subscribers - 1).coerceAtLeast(0)
        if (subscribers == 0 && running) {
            running = false
            android.view.Choreographer.getInstance().removeFrameCallback(callback)
        }
    }
}

@Composable
fun BotAvatar(
    shape: String, color: String, image: String? = null,
    size: Dp = 48.dp, modifier: Modifier = Modifier, secondary: String? = null,
    ink: String? = null, paper: String? = null, motion: String? = "idle",
    animated: Boolean = false, groupOutline: Color? = null, identity: String = "",
) {
    val bitmap = remember(image) { decodeDataImage(image) }
    val inset = if (groupOutline == null) 0.dp else minOf(4.dp, size * .08f)
    if (bitmap != null) {
        val imageSize = size - inset * 2
        Box(modifier.size(size).padding(inset)) {
            Image(
                bitmap.asImageBitmap(), null,
                Modifier.size(imageSize).clip(RoundedCornerShape(imageSize * .22f))
                    .then(if (groupOutline != null) Modifier.border(inset, groupOutline, RoundedCornerShape(imageSize * .22f)) else Modifier),
                contentScale = ContentScale.Crop,
            )
        }
        return
    }
    val context = LocalContext.current
    val role = PaperLibrary.role(shape)
    val model = remember(role) { PaperLibrary.model(context, role) }
    val driver = remember(role, identity) { PaperMotion(model, identity) }
    val requested = motion ?: "idle"
    val targetLook = remember(role, color, secondary, ink, paper) { PaperLook.make(context, shape, color, secondary, ink, paper) }
    val lookState = remember { mutableStateOf(targetLook) }
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val isStaticPose = requested == "idle" || requested == "asleep" || requested == "sleep"
    val enabled = motion != null && paperAnimationEnabled() && lifecycle.isAtLeast(Lifecycle.State.RESUMED)
    val animateLook = enabled && (animated || !isStaticPose)

    val completionDuration = remember(model) {
        val work = model.work ?: return@remember null
        if (model.workBase == null) return@remember null
        model.clips[work.completionClip]?.duration
    }
    var previousMotion by remember(driver) { mutableStateOf(requested) }
    var completing by remember(driver) { mutableStateOf(false) }
    val startingCompletion = enabled && previousMotion == "work" && requested == "idle" && completionDuration != null

    AnimatePaperLook(lookState, targetLook, animateLook)

    LaunchedEffect(driver, requested, enabled) {
        val prev = previousMotion
        previousMotion = requested
        if (!enabled) {
            completing = false
            driver.reset(requested)
            return@LaunchedEffect
        }
        if (prev == "work" && requested == "idle" && completionDuration != null) {
            completing = true
            delay(((completionDuration + 0.15) * 1000.0).toLong().coerceAtLeast(100L))
            completing = false
        } else if (requested != "idle") {
            completing = false
        }
    }

    val shouldAnimate = enabled && (animated || !isStaticPose || completing || startingCompletion)
    DisposableEffect(shouldAnimate) {
        if (!shouldAnimate) return@DisposableEffect onDispose {}
        PaperClock.acquire()
        onDispose { PaperClock.release() }
    }

    val lookKey = remember(role, color, secondary, ink, paper) {
        "$role|$color|${secondary.orEmpty()}|${ink.orEmpty()}|${paper.orEmpty()}"
    }
    PaperAvatarCanvas(
        model, driver, requested, lookState, targetLook, color, lookKey,
        size, modifier, inset, groupOutline, animated, shouldAnimate,
    )
}

@Composable
private fun AnimatePaperLook(lookState: MutableState<PaperLook>, targetLook: PaperLook, animateLook: Boolean) {
    var look by lookState
    LaunchedEffect(targetLook, animateLook) {
        if (look === targetLook) return@LaunchedEffect
        if (!animateLook) {
            look = targetLook
            return@LaunchedEffect
        }
        val from = look
        val start = withFrameNanos { it }
        while (isActive) {
            val t = withFrameNanos { ((it - start) / 420_000_000f).coerceIn(0f, 1f) }
            look = targetLook.blend(from, 1 - (1 - t).pow(3))
            if (t >= 1f) break
        }
        look = targetLook
    }
}

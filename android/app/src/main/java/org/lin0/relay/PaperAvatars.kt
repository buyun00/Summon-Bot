package org.lin0.relay

import android.content.Context
import android.database.ContentObserver
import android.graphics.Path
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import org.json.JSONObject
import org.json.JSONArray
import androidx.compose.foundation.Canvas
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
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlin.math.*
import kotlin.random.Random

private fun buildOutlinePath(points: FloatArray, target: Path = Path()): Path {
    target.reset()
    if (points.size < 2) return target
    target.moveTo(points[0], points[1])
    var i = 2
    while (i + 5 < points.size) {
        target.cubicTo(points[i], points[i + 1], points[i + 2], points[i + 3], points[i + 4], points[i + 5])
        i += 6
    }
    target.close()
    return target
}

private class PaperLook(val points: FloatArray, val colors: List<Color>) {
    val cachedPath: Path by lazy(LazyThreadSafetyMode.NONE) { buildOutlinePath(points) }
    val argbColors: IntArray = IntArray(colors.size) { colors[it].toArgb() }

    fun blend(from: PaperLook, amount: Float) = PaperLook(
        FloatArray(points.size) { from.points[it] + (points[it] - from.points[it]) * amount },
        colors.mapIndexed { index, color -> lerp(from.colors[index], color, amount) },
    )

    companion object {
        private val cache = HashMap<String, PaperLook>()
        fun make(context: Context, shape: String, color: String, secondary: String?, ink: String?, paper: String?): PaperLook {
            val role = PaperLibrary.role(shape)
            val key = "$role|$color|${secondary.orEmpty()}|${ink.orEmpty()}|${paper.orEmpty()}"
            cache[key]?.let { return it }
            val outline = PaperLibrary.model(context, role).outline
            val pigment = summonColor(color)
            val light = pigment.red * .2126f + pigment.green * .7152f + pigment.blue * .0722f
            val built = PaperLook(
                outline,
                listOf(
                    pigment,
                    summonColor(secondary ?: "#E6DDC8"),
                    summonColor(ink ?: "#414A3C"),
                    summonColor(if (light > .69f) "#485346" else paper ?: "#FFFBF0"),
                ),
            )
            if (cache.size >= 256) cache.clear()
            cache[key] = built
            return built
        }
    }
}

object PaperLibrary {
    private fun path(commands: JSONArray): Path = Path().apply {
        for (index in 0 until commands.length()) {
            val command = commands.getJSONArray(index)
            fun coordinate(at: Int) = command.getDouble(at).toFloat()
            when (command.getString(0)) {
                "M" -> moveTo(coordinate(1), coordinate(2))
                "L" -> lineTo(coordinate(1), coordinate(2))
                "Q" -> quadTo(coordinate(1), coordinate(2), coordinate(3), coordinate(4))
                "C" -> cubicTo(coordinate(1), coordinate(2), coordinate(3), coordinate(4), coordinate(5), coordinate(6))
                "Z" -> close()
            }
        }
    }

    val ids = listOf("cercle", "galet", "squircle", "capsule", "triangle", "hexagone", "nuage", "goutte")
    val names = listOf("圆形", "卵石", "圆角方形", "胶囊", "三角形", "六边形", "云朵", "水滴")
    val defaultColors = listOf("#7D824B", "#B2634F", "#597C91", "#A87932", "#B2634F", "#4D5C69", "#867399", "#648468")
    private var loaded: JSONObject? = null
    private var cachedFiberLines: FloatArray? = null
    fun data(context: Context): JSONObject = loaded ?: JSONObject(context.assets.open("paper-avatars.json").bufferedReader().use { it.readText() }).also { loaded = it }
    fun fiberLines(context: Context): FloatArray = cachedFiberLines ?: run {
        val rows = data(context).getJSONArray("fibers")
        val out = FloatArray(rows.length() * 4)
        for (i in 0 until rows.length()) {
            val row = rows.getJSONArray(i)
            val x = row.getDouble(0).toFloat()
            val y = row.getDouble(1).toFloat()
            val dx = row.getDouble(2).toFloat()
            val dy = row.getDouble(3).toFloat()
            val base = i * 4
            out[base] = x
            out[base + 1] = y
            out[base + 2] = x + dx
            out[base + 3] = y + dy
        }
        out
    }.also { cachedFiberLines = it }

    fun role(shape: String) = if (shape in ids) shape else "cercle"
    fun floats(a: JSONArray) = FloatArray(a.length()) { a.getDouble(it).toFloat() }
    data class Dot(val x: Float, val y: Float, val radius: Float, val alpha: Float, val path: Path?, val rotation: Float)
    data class Frame(
        val body: FloatArray,
        val eyes: List<FloatArray>,
        val alpha: Float,
        val outline: FloatArray? = null,
        val dots: List<Dot> = emptyList(),
        val dotsBehind: Boolean = false,
        val arcs: List<Arc> = emptyList(),
        val notification: FloatArray? = null,
        val outlinePath: Path? = outline?.let { buildOutlinePath(it) },
    ) {
        val isIdentityBody: Boolean =
            body.size >= 6 &&
                abs(body[0] - 1f) < 5e-4f && abs(body[1]) < 5e-4f &&
                abs(body[2]) < 5e-4f && abs(body[3] - 1f) < 5e-4f &&
                abs(body[4]) < 5e-4f && abs(body[5]) < 5e-4f

        fun blend(from: Frame, k: Float): Frame {
            if (k <= 0.001f) return from
            if (k >= 0.999f) return this
            fun mix(a: FloatArray, b: FloatArray) = if (a.size != b.size) b else FloatArray(b.size) { a[it] + (b[it] - a[it]) * k }
            val mixedOutline = outline?.let { to -> from.outline?.let { mix(it, to) } ?: to }
            return Frame(
                body = mix(from.body, body),
                eyes = List(eyes.size) { i -> if (i < from.eyes.size) mix(from.eyes[i], eyes[i]) else eyes[i] },
                alpha = from.alpha + (alpha - from.alpha) * k,
                outline = mixedOutline,
                dots = dots,
                dotsBehind = dotsBehind,
                arcs = arcs,
                notification = notification,
                outlinePath = mixedOutline?.let { buildOutlinePath(it) },
            )
        }
    }
    data class Clip(val duration: Double, val once: Boolean, val pingpong: Boolean, val frames: List<Frame>) {
        fun frameAt(time: Double, fps: Double = 20.0, playOnce: Boolean = false): Frame {
            val position = when {
                once || playOnce -> min(time, duration)
                pingpong -> {
                    val phase = time % (duration * 2)
                    if (phase <= duration) phase else duration * 2 - phase
                }
                else -> time % duration
            }
            val x = min(max(0.0, position) * fps, frames.lastIndex.toDouble())
            val lo = x.toInt()
            val hi = min(lo + 1, frames.lastIndex)
            val frac = x - lo
            if (lo == hi || frac < 0.04) return frames[lo]
            if (frac > 0.96) return frames[hi]
            return frames[hi].blend(frames[lo], frac.toFloat())
        }
    }
    data class Work(
        val gestureChance: Double,
        val morph: Double,
        val gestures: List<String>,
        val completionClip: String,
        val completionMorph: Double,
        val fps: Double,
        val clips: Map<String, Clip>,
    )
    data class Model(
        val outline: FloatArray,
        val clips: Map<String, Clip>,
        val work: Work?,
        val workBase: Clip?,
        val outlinePath: Path = buildOutlinePath(outline),
    )
    data class Arc(val back: Path, val front: Path, val width: Float, val alpha: Float)
    private val models = mutableMapOf<String, Model>()
    private var rings: List<List<Arc>>? = null
    private fun arc(a: JSONObject) = Arc(path(a.getJSONArray("back")), path(a.getJSONArray("front")), a.getDouble("width").toFloat(), a.getDouble("opacity").toFloat())
    private fun parseFrame(row: JSONObject): Frame {
        val eyes = row.getJSONArray("eyes"); val dots = row.optJSONArray("dots"); val arcs = row.optJSONArray("arcs")
        val outline = row.optJSONArray("outline")?.let { floats(it) }
        return Frame(
            floats(row.getJSONArray("body")),
            (0 until eyes.length()).map { floats(eyes.getJSONArray(it)) },
            row.getDouble("alpha").toFloat(),
            outline,
            if (dots == null) emptyList() else (0 until dots.length()).map { i ->
                val d = dots.getJSONObject(i)
                Dot(d.getDouble("x").toFloat(), d.getDouble("y").toFloat(), d.getDouble("r").toFloat(), d.getDouble("alpha").toFloat(), d.optJSONArray("path")?.let { path(it) }, d.optDouble("rotation", 0.0).toFloat())
            },
            row.optBoolean("dotsBehind"),
            if (arcs == null) emptyList() else (0 until arcs.length()).map { arc(arcs.getJSONObject(it)) },
            row.optJSONArray("notification")?.let { floats(it) },
            outline?.let { buildOutlinePath(it) },
        )
    }
    private fun parseClip(clip: JSONObject): Clip {
        val rows = clip.getJSONArray("rows")
        val duration = clip.getDouble("duration")
        require(duration > 0 && rows.length() > 0)
        return Clip(duration, clip.getBoolean("once"), clip.getBoolean("pingpong"),
            (0 until rows.length()).map { parseFrame(rows.getJSONObject(it)) })
    }
    private var workConfig: Result<Work>? = null
    private fun work(context: Context): Work? = (workConfig ?: runCatching {
        val json = JSONObject(context.assets.open("paper-work.json").bufferedReader().use { it.readText() })
        val gestures = json.getJSONArray("gestures")
        val completion = json.getJSONObject("completion")
        val clips = json.getJSONObject("clips")
        val rollPeriod = json.getDouble("rollPeriod")
        val morph = json.getDouble("morph")
        val completionMorph = completion.getDouble("morph")
        val fps = json.getDouble("fps")
        require(rollPeriod > 0 && morph > 0 && completionMorph > 0 && fps > 0)
        val workClips = clips.keys().asSequence().associateWith { parseClip(clips.getJSONObject(it)) }
            .filterValues { it.duration == rollPeriod }
        Work(json.getDouble("gestureChance"), morph,
            (0 until gestures.length()).map { gestures.getString(it) }, completion.getString("clip"),
            completionMorph, fps, workClips)
    }.also { workConfig = it }).getOrNull()

    fun model(context: Context, role: String): Model = models.getOrPut(role) {
        val model = data(context).getJSONObject("characters").getJSONObject(role); val clips = model.getJSONObject("frames"); val shared = data(context).getJSONObject("sharedClips")
        val work = work(context)
        val commands = model.getJSONArray("body")
        val outline = buildList {
            for (index in 0 until commands.length()) {
                val command = commands.getJSONArray(index)
                for (coordinate in 1 until command.length()) add(command.getDouble(coordinate).toFloat())
            }
        }.toFloatArray()
        Model(outline, (clips.keys().asSequence().toList() + shared.keys().asSequence().toList()).associateWith { key ->
            parseClip(shared.optJSONObject(key) ?: clips.getJSONObject(key))
        }, work, work?.clips?.get(role))
    }
    fun frame(model: Model, state: String, time: Double): Frame {
        val resolvedState = if (state == "sleep") "asleep" else state
        if (resolvedState == "work" && model.workBase != null && model.work != null) {
            return model.workBase.frameAt(time, model.work.fps)
        }
        return (model.clips[resolvedState] ?: model.clips.getValue("idle")).frameAt(time)
    }
    fun completionDuration(context: Context, shape: String): Double? {
        val model = model(context, role(shape))
        val work = model.work ?: return null
        return model.workBase?.let { model.clips[work.completionClip]?.duration }
    }
    fun arcs(context: Context, time: Float): List<Arc> {
        val clips = rings ?: data(context).getJSONObject("rings").getJSONArray("rows").let { rows -> (0 until rows.length()).map { i -> val list = rows.getJSONArray(i); (0 until list.length()).map { j -> val a = list.getJSONObject(j); Arc(path(a.getJSONArray("back")), path(a.getJSONArray("front")), a.getDouble("width").toFloat(), a.getDouble("opacity").toFloat()) } } }.also { rings = it }
        return clips[min(((time % 4.3f) * 20).toInt(), clips.lastIndex)]
    }
}

private class PaperMotion(private val model: PaperLibrary.Model, private val identity: String) {
    private data class Gesture(val clip: PaperLibrary.Clip, val started: Double, val endsAt: Double)
    private data class Completion(val clip: PaperLibrary.Clip, val started: Double, val from: PaperLibrary.Frame)

    companion object {
        private val ambientClips = listOf("expression:curieux", "expression:heureux", "expression:attentif", "expression:timide", "wink")
        private fun identityHash(key: String): UInt =
            key.fold(2_166_136_261u) { acc, char -> (acc xor char.code.toUInt()) * 16_777_619u }
    }

    var frame: PaperLibrary.Frame = PaperLibrary.frame(model, "idle", 0.0)
        private set
    var age = 0.0
        private set
    val isCompleting: Boolean get() = completion != null
    private var lastSampleNow = -1.0
    private var lastSampleState = ""
    private var lastSampleAmbient = false
    private var current = "idle"
    private var previous: PaperLibrary.Frame? = null
    private var workStarted = 0.0
    private var phase = 0.0
    private var workRound = 0
    private var lastGesture: String? = null
    private var gesture: Gesture? = null
    private var completion: Completion? = null
    private val idlePhase: Double = (identityHash(identity.ifEmpty { "idle" }) % 1280u).toDouble() / 100.0
    private var nextAmbientAt = 0.0
    private var lastAmbient: String? = null
    private var ambientGesture: Gesture? = null

    fun reset(state: String) {
        current = "idle"
        age = 0.0
        lastSampleNow = -1.0
        lastSampleState = ""
        lastSampleAmbient = false
        previous = null
        gesture = null
        completion = null
        ambientGesture = null
        nextAmbientAt = 0.0
        lastAmbient = null
        frame = PaperLibrary.frame(model, state, 0.0)
    }

    fun sample(state: String, now: Double, ambient: Boolean = false): PaperLibrary.Frame {
        if (lastSampleNow == now && lastSampleState == state && lastSampleAmbient == ambient) {
            return frame
        }
        val dt = if (lastSampleNow < 0.0) 0.0 else (now - lastSampleNow).coerceIn(0.0, 0.08)
        lastSampleNow = now
        lastSampleState = state
        lastSampleAmbient = ambient
        step(state, now, dt, ambient)
        return frame
    }

    private fun morph(start: PaperLibrary.Frame, end: PaperLibrary.Frame, progress: Double): PaperLibrary.Frame {
        val clamped = progress.coerceIn(0.0, 1.0)
        if (clamped <= 0.001) return start
        if (clamped >= 0.999) return end
        val amount = (clamped * clamped * (3 - 2 * clamped)).toFloat()
        return when {
            start.outline == null && end.outline != null -> end.blend(start.copy(outline = model.outline, outlinePath = model.outlinePath), amount)
            start.outline != null && end.outline == null -> end.copy(outline = model.outline, outlinePath = model.outlinePath).blend(start, amount)
            else -> end.blend(start, amount)
        }
    }

    fun step(state: String, now: Double, dt: Double, ambient: Boolean = false) {
        val normalizedState = if (state == "sleep") "asleep" else state
        val work = model.work
        val base = model.workBase
        if (work != null && base != null) {
            if (normalizedState == "work") {
                ambientGesture = null
                nextAmbientAt = 0.0
                if (current != "work") {
                    current = "work"
                    previous = null
                    completion = null
                    val hash = identityHash(identity.ifEmpty { "work" })
                    phase = (hash % (base.duration * 100).roundToInt().coerceAtLeast(1).toUInt()).toDouble() / 100
                    workStarted = now
                    workRound = 0
                    lastGesture = null
                    gesture = null
                }
                val elapsed = now - workStarted + phase
                val round = (elapsed / base.duration).toInt()
                if (round > workRound) {
                    workRound = round
                    if (Random.nextDouble() < work.gestureChance) {
                        val name = work.gestures.filter { it != lastGesture }.randomOrNull()
                        val clip = name?.let(model.clips::get)
                        if (clip != null) {
                            lastGesture = name
                            gesture = Gesture(clip, now, now + clip.duration + 2 * work.morph)
                        }
                    }
                }
                val baseFrame = base.frameAt(elapsed, work.fps)
                val playing = gesture
                frame = if (playing != null && now < playing.endsAt) {
                    val t = now - playing.started
                    val target = playing.clip.frameAt(t - work.morph, work.fps, playOnce = true)
                    val blend = minOf(1.0, t / work.morph, (playing.endsAt - now) / work.morph)
                    morph(baseFrame, target, blend)
                } else {
                    gesture = null
                    baseFrame
                }
                return
            }
            if (normalizedState == "idle" && current == "work") {
                model.clips[work.completionClip]?.let { clip ->
                    completion = Completion(clip, now, frame)
                    current = "idle"
                    gesture = null
                    ambientGesture = null
                    nextAmbientAt = 0.0
                }
            }
            val finishing = completion
            if (finishing != null && normalizedState == "idle") {
                val elapsed = now - finishing.started
                if (elapsed < finishing.clip.duration) {
                    val target = finishing.clip.frameAt(elapsed, work.fps, playOnce = true)
                    val blend = min(1.0, elapsed / work.completionMorph)
                    frame = morph(finishing.from, target, blend)
                } else {
                    reset("idle")
                }
                return
            }
        }
        completion = null
        if (current != normalizedState) {
            previous = frame
            current = normalizedState
            age = 0.0
            ambientGesture = null
            nextAmbientAt = 0.0
        }
        age += dt
        if (current == "idle") {
            val baseFrame = PaperLibrary.frame(model, "idle", age + idlePhase)
            if (ambient) {
                if (nextAmbientAt == 0.0) {
                    val hash = identityHash("$identity|amb")
                    nextAmbientAt = now + 2.5 + (hash % 700u).toDouble() / 100.0
                }
                if (ambientGesture == null && now >= nextAmbientAt) {
                    val candidates = ambientClips.filter { it != lastAmbient && model.clips.containsKey(it) }
                    val name = candidates.randomOrNull()
                    val clip = name?.let(model.clips::get)
                    if (clip != null) {
                        lastAmbient = name
                        val hold = min(2.0, clip.duration)
                        val morphDur = 0.34
                        ambientGesture = Gesture(clip, now, now + hold + 2 * morphDur)
                        nextAmbientAt = now + hold + 2 * morphDur + 5.5 + Random.nextDouble() * 5.5
                    } else {
                        nextAmbientAt = now + 6.0 + Random.nextDouble() * 4.0
                    }
                }
                val activeAmb = ambientGesture
                if (activeAmb != null && now < activeAmb.endsAt) {
                    val morphDur = 0.34
                    val t = now - activeAmb.started
                    val target = activeAmb.clip.frameAt((t - morphDur).coerceAtLeast(0.0), 20.0, playOnce = true)
                    val blend = minOf(1.0, t / morphDur, (activeAmb.endsAt - now) / morphDur).coerceAtLeast(0.0)
                    val composed = morph(baseFrame, target, blend)
                    val from = previous
                    frame = if (from != null && age < 0.4) {
                        composed.blend(from, (1 - (1 - age / 0.4).pow(5)).toFloat())
                    } else {
                        previous = null
                        composed
                    }
                    return
                } else {
                    ambientGesture = null
                }
            }
            val from = previous
            frame = if (from != null && age < 0.4) {
                baseFrame.blend(from, (1 - (1 - age / 0.4).pow(5)).toFloat())
            } else {
                previous = null
                baseFrame
            }
            return
        }
        val target = PaperLibrary.frame(model, current, age)
        val from = previous
        frame = if (from != null && age < 0.4) {
            target.blend(from, (1 - (1 - age / 0.4).pow(5)).toFloat())
        } else {
            previous = null
            target
        }
    }
}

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
private object PaperClock {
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

private object PaperSpriteCache {
    private const val SIZE = 256
    private const val HALF = 128f
    val rect = android.graphics.RectF(-HALF, -HALF, HALF, HALF)
    val bitmapPaint = android.graphics.Paint(android.graphics.Paint.FILTER_BITMAP_FLAG or android.graphics.Paint.ANTI_ALIAS_FLAG)
    private val cache = android.util.LruCache<String, android.graphics.Bitmap>(64)

    fun lightBody(context: Context, key: String, outline: Path, fillArgb: Int, edgeArgb: Int): android.graphics.Bitmap {
        cache.get(key)?.let { return it }
        val bmp = android.graphics.Bitmap.createBitmap(SIZE, SIZE, android.graphics.Bitmap.Config.ARGB_8888)
        val c = android.graphics.Canvas(bmp)
        c.translate(HALF, HALF)
        val p = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
            strokeCap = android.graphics.Paint.Cap.ROUND
            strokeJoin = android.graphics.Paint.Join.ROUND
        }
        p.style = android.graphics.Paint.Style.FILL
        p.color = fillArgb
        c.drawPath(outline, p)

        p.style = android.graphics.Paint.Style.STROKE
        p.color = edgeArgb
        p.alpha = 40
        p.strokeWidth = 0.75f
        c.drawPath(outline, p)

        c.save()
        c.clipPath(outline)
        p.color = android.graphics.Color.WHITE
        p.alpha = 25
        p.strokeWidth = 0.45f
        c.drawLines(PaperLibrary.fiberLines(context), p)
        c.restore()

        cache.put(key, bmp)
        return bmp
    }

    fun darkBody(key: String, outline: Path, glass: DarkGlassPalette, strokeWidth: Float): android.graphics.Bitmap {
        cache.get(key)?.let { return it }
        val bmp = android.graphics.Bitmap.createBitmap(SIZE, SIZE, android.graphics.Bitmap.Config.ARGB_8888)
        val c = android.graphics.Canvas(bmp)
        c.translate(HALF, HALF)
        val p = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
            strokeCap = android.graphics.Paint.Cap.ROUND
            strokeJoin = android.graphics.Paint.Join.ROUND
        }
        p.style = android.graphics.Paint.Style.FILL
        p.alpha = 255
        p.shader = android.graphics.LinearGradient(
            0f, -115f, 0f, 115f,
            intArrayOf(glass.top, glass.mid, glass.bottom),
            floatArrayOf(0f, 0.48f, 1f),
            android.graphics.Shader.TileMode.CLAMP,
        )
        c.drawPath(outline, p)

        p.shader = null
        p.style = android.graphics.Paint.Style.STROKE
        p.color = glass.edge
        p.strokeWidth = strokeWidth
        c.drawPath(outline, p)

        cache.put(key, bmp)
        return bmp
    }
}

@Composable
fun BotAvatar(shape: String, color: String, image: String? = null, size: Dp = 48.dp, modifier: Modifier = Modifier, secondary: String? = null, ink: String? = null, paper: String? = null, motion: String? = "idle", animated: Boolean = false, groupOutline: Color? = null, identity: String = "") {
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
    var look by remember { mutableStateOf(targetLook) }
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

    val staticFrame = remember(model, requested) { PaperLibrary.frame(model, requested, 0.0) }
    val fiberLines = remember(context) { PaperLibrary.fiberLines(context) }
    val isDarkGlass = LocalSummonIsDark.current
    val pigmentHex = remember(color) { color.trim().uppercase() }
    val glass = remember(pigmentHex, look.colors[0]) { glassPaletteFor(pigmentHex, look.colors[0]) }
    val glassShader = remember(glass) {
        android.graphics.LinearGradient(
            0f, -115f, 0f, 115f,
            intArrayOf(glass.top, glass.mid, glass.bottom),
            floatArrayOf(0f, 0.48f, 1f),
            android.graphics.Shader.TileMode.CLAMP,
        )
    }
    val lookKey = remember(role, color, secondary, ink, paper) {
        "$role|$color|${secondary.orEmpty()}|${ink.orEmpty()}|${paper.orEmpty()}"
    }
    val paint = remember {
        android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
            strokeCap = android.graphics.Paint.Cap.ROUND
            strokeJoin = android.graphics.Paint.Join.ROUND
        }
    }
    val bodyMatrix = remember { android.graphics.Matrix() }
    val eyeMatrix = remember { android.graphics.Matrix() }
    val matrixVals = remember { FloatArray(9).apply { this[8] = 1f } }
    val scratchBodyPath = remember { Path() }
    val canUseSprite = look === targetLook && size <= 96.dp
    val density = LocalDensity.current
    val cachedSprite = remember(canUseSprite, isDarkGlass, lookKey, glass, size, inset, density) {
        if (!canUseSprite) return@remember null
        val outline = targetLook.cachedPath
        if (isDarkGlass) {
            val widthPx = with(density) { size.toPx() }
            val insetPx = with(density) { inset.toPx() }
            val scale = (widthPx - insetPx * 2f) / 316f * 1.5f
            val strokeW = max(2.2f, 2.0f / max(scale, 0.2f))
            val strokeBucket = (strokeW * 2f).roundToInt()
            PaperSpriteCache.darkBody("D|$lookKey|$strokeBucket", outline, glass, strokeBucket / 2f)
        } else {
            PaperSpriteCache.lightBody(context, "L|$lookKey", outline, targetLook.argbColors[0], targetLook.argbColors[2])
        }
    }
    val groupOutlineArgb = groupOutline?.toArgb()

    Canvas(modifier.size(size)) {
        val displayed = if (shouldAnimate) {
            val tick = PaperClock.tickNanos
            val now = (if (tick != 0L) tick else System.nanoTime()) / 1e9
            driver.sample(requested, now, ambient = animated)
        } else {
            staticFrame
        }
        drawIntoCanvas { wrapper ->
            // Reserve room for the paper backing and separator within this canvas.
            val scale = (this.size.width - inset.toPx() * 2) / 316 * 1.5f
            val c = wrapper.nativeCanvas
            val save = c.save()
            c.translate(this.size.width / 2, this.size.height / 2)
            c.scale(scale, scale)

            fun setAffine(m: android.graphics.Matrix, a: FloatArray, offset: Int) {
                matrixVals[0] = a[offset]
                matrixVals[1] = a[offset + 2]
                matrixVals[2] = a[offset + 4]
                matrixVals[3] = a[offset + 1]
                matrixVals[4] = a[offset + 3]
                matrixVals[5] = a[offset + 5]
                matrixVals[6] = 0f
                matrixVals[7] = 0f
                matrixVals[8] = 1f
                m.setValues(matrixVals)
            }

            fun fill(path: Path, slot: Int) {
                paint.shader = null
                paint.style = android.graphics.Paint.Style.FILL
                paint.color = look.argbColors[slot]
                c.drawPath(path, paint)
            }

            val decoColor = if (isDarkGlass) glass.edge else look.argbColors[0]
            val arcs = if (motion == "work" && model.workBase == null) {
                PaperLibrary.arcs(context, if (shouldAnimate) driver.age.toFloat() else 0f)
            } else {
                displayed.arcs
            }

            fun drawDots() {
                if (displayed.dots.isEmpty()) return
                paint.shader = null
                paint.style = android.graphics.Paint.Style.FILL
                for (dot in displayed.dots) {
                    paint.color = decoColor
                    paint.alpha = (dot.alpha * 255f).toInt().coerceIn(0, 255)
                    if (dot.path != null) {
                        val state = c.save()
                        c.translate(dot.x, dot.y)
                        if (dot.rotation != 0f) c.rotate(dot.rotation)
                        c.drawPath(dot.path, paint)
                        c.restoreToCount(state)
                    } else {
                        c.drawCircle(dot.x, dot.y, dot.radius, paint)
                    }
                }
                paint.alpha = 255
            }

            fun drawArcs(front: Boolean) {
                if (arcs.isEmpty()) return
                paint.shader = null
                paint.style = android.graphics.Paint.Style.STROKE
                for (a in arcs) {
                    paint.color = decoColor
                    paint.alpha = (a.alpha * 255f).toInt().coerceIn(0, 255)
                    paint.strokeWidth = a.width
                    c.drawPath(if (front) a.front else a.back, paint)
                }
                paint.alpha = 255
            }

            drawArcs(false)
            if (displayed.dotsBehind) drawDots()

            val needsLayer = displayed.alpha < 0.995f
            val material = if (needsLayer) c.saveLayerAlpha(null, (displayed.alpha * 255f).toInt().coerceIn(0, 255)) else -1

            val baseOutline = displayed.outlinePath ?: look.cachedPath
            val isIdentity = displayed.isIdentityBody
            val bodyPath = if (isIdentity) {
                baseOutline
            } else {
                setAffine(bodyMatrix, displayed.body, 0)
                scratchBodyPath.set(baseOutline)
                scratchBodyPath.transform(bodyMatrix)
                scratchBodyPath
            }

            if (groupOutlineArgb != null) {
                paint.shader = null
                paint.style = android.graphics.Paint.Style.FILL_AND_STROKE
                paint.color = groupOutlineArgb
                paint.strokeWidth = inset.toPx() / scale
                if (!isDarkGlass) {
                    val backOutline = c.save()
                    c.translate(4.5f, 5.5f)
                    c.rotate(-3f)
                    if (!isIdentity) c.concat(bodyMatrix)
                    c.drawPath(baseOutline, paint)
                    c.restoreToCount(backOutline)
                }
                c.drawPath(bodyPath, paint)
            }

            val sprite = if (displayed.outlinePath == null) cachedSprite else null
            if (sprite != null) {
                if (!isDarkGlass) {
                    val back = c.save()
                    c.translate(4.5f, 5.5f)
                    c.rotate(-3f)
                    if (!isIdentity) c.concat(bodyMatrix)
                    fill(baseOutline, 1)
                    c.restoreToCount(back)
                }
                val front = c.save()
                if (!isIdentity) c.concat(bodyMatrix)
                c.drawBitmap(sprite, null, PaperSpriteCache.rect, PaperSpriteCache.bitmapPaint)
                c.restoreToCount(front)
            } else if (isDarkGlass) {
                paint.style = android.graphics.Paint.Style.FILL
                paint.alpha = 255
                paint.shader = glassShader
                c.drawPath(bodyPath, paint)
                paint.shader = null
                paint.style = android.graphics.Paint.Style.STROKE
                paint.color = glass.edge
                paint.strokeWidth = max(2.2f, 2.0f / max(scale, 0.2f))
                c.drawPath(bodyPath, paint)
            } else {
                val back = c.save()
                c.translate(4.5f, 5.5f)
                c.rotate(-3f)
                if (!isIdentity) c.concat(bodyMatrix)
                fill(baseOutline, 1)
                c.restoreToCount(back)
                fill(bodyPath, 0)
                paint.style = android.graphics.Paint.Style.STROKE
                paint.color = look.argbColors[2]
                paint.alpha = 40
                paint.strokeWidth = .75f
                c.drawPath(bodyPath, paint)
                paint.alpha = 255
            }

            val face = c.save()
            c.clipPath(bodyPath)
            if (!isDarkGlass && sprite == null) {
                paint.shader = null
                paint.color = android.graphics.Color.WHITE
                paint.alpha = 25
                paint.style = android.graphics.Paint.Style.STROKE
                paint.strokeWidth = .45f
                c.drawLines(fiberLines, paint)
            }
            val eyeColor = if (isDarkGlass) 0xF5FFFFFF.toInt() else look.argbColors[3]
            val eyeAlphaScale = if (isDarkGlass) 245f else 255f
            paint.shader = null
            paint.style = android.graphics.Paint.Style.FILL
            for (e in displayed.eyes) {
                if (e.size < 11) continue
                val eye = c.save()
                setAffine(eyeMatrix, e, 4)
                c.concat(eyeMatrix)
                paint.color = eyeColor
                paint.alpha = (e[10] * eyeAlphaScale).toInt().coerceIn(0, 255)
                val r = min(e[2], e[3]) / 2
                c.drawRoundRect(e[0], e[1], e[0] + e[2], e[1] + e[3], r, r, paint)
                c.restoreToCount(eye)
            }
            paint.alpha = 255
            c.restoreToCount(face)
            if (needsLayer) c.restoreToCount(material)

            if (!displayed.dotsBehind) drawDots()
            displayed.notification?.let { n ->
                paint.shader = null
                paint.style = android.graphics.Paint.Style.FILL
                paint.color = android.graphics.Color.rgb(106, 146, 186)
                c.drawCircle(n[0], n[1], n[2], paint)
            }
            drawArcs(true)
            c.restoreToCount(save)
        }
    }
}

private data class DarkGlassPalette(val top: Int, val mid: Int, val bottom: Int, val edge: Int)

private val glassCache = HashMap<String, DarkGlassPalette>()

private val glassPresets: Map<String, Array<String>> = mapOf(
    "#867399" to arrayOf("#C6AEE3", "#9C84BA", "#745D91", "#DEC9F7"),
    "#597C91" to arrayOf("#8FC1DC", "#6594B0", "#466E87", "#B5DEF3"),
    "#7D824B" to arrayOf("#BFC680", "#949C5C", "#6A703B", "#DCE3A2"),
    "#B2634F" to arrayOf("#EC9982", "#C9735B", "#994D39", "#FFBDA9"),
    "#648468" to arrayOf("#98C49E", "#709D76", "#4E7453", "#BEE4C3"),
    "#4D5C69" to arrayOf("#8DA3B5", "#637788", "#445463", "#B5C9D9"),
    "#898B80" to arrayOf("#C2C5B8", "#9A9D90", "#717468", "#DEE1D4"),
    "#BC8053" to arrayOf("#F2B484", "#CE8E5E", "#9D663D", "#FFD2AE"),
    "#A87932" to arrayOf("#E4B465", "#BE8C3E", "#8E6322", "#F8D390"),
    "#AF7286" to arrayOf("#E9A8BE", "#C47E96", "#94566B", "#FFCADE"),
    "#927057" to arrayOf("#CCA68A", "#A68064", "#7C5B44", "#E7C6AE"),
    "#DED1B2" to arrayOf("#F7EDD4", "#DCD0B3", "#B0A282", "#FFF8E6"),
)

private fun glassPaletteFor(hex: String, fallback: Color): DarkGlassPalette {
    val cacheKey = "$hex|${fallback.toArgb()}"
    glassCache[cacheKey]?.let { return it }
    val preset = glassPresets[hex]
    val built = if (preset != null) {
        DarkGlassPalette(
            top = summonColor(preset[0]).copy(alpha = 0.86f).toArgb(),
            mid = summonColor(preset[1]).copy(alpha = 0.76f).toArgb(),
            bottom = summonColor(preset[2]).copy(alpha = 0.88f).toArgb(),
            edge = summonColor(preset[3]).copy(alpha = 0.76f).toArgb(),
        )
    } else {
        fun mix(c: Float, target: Float, t: Float): Float = (c + (target - c) * t).coerceIn(0f, 1f)
        val r = fallback.red; val g = fallback.green; val b = fallback.blue
        DarkGlassPalette(
            top = Color(mix(r, 1f, 0.36f), mix(g, 1f, 0.36f), mix(b, 1f, 0.36f), 0.86f).toArgb(),
            mid = Color(mix(r, 1f, 0.14f), mix(g, 1f, 0.14f), mix(b, 1f, 0.14f), 0.76f).toArgb(),
            bottom = Color(mix(r, 0f, 0.16f), mix(g, 0f, 0.16f), mix(b, 0f, 0.16f), 0.88f).toArgb(),
            edge = Color(mix(r, 1f, 0.54f), mix(g, 1f, 0.54f), mix(b, 1f, 0.54f), 0.76f).toArgb(),
        )
    }
    if (glassCache.size >= 128) glassCache.clear()
    glassCache[cacheKey] = built
    return built
}

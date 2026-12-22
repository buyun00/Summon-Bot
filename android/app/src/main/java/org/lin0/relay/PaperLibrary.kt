package org.lin0.relay

import android.content.Context
import android.graphics.Path
import org.json.JSONObject
import org.json.JSONArray
import kotlin.math.*

internal fun buildOutlinePath(points: FloatArray, target: Path = Path()): Path {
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

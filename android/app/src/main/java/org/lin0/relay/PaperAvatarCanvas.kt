package org.lin0.relay

import android.content.Context
import android.graphics.Path
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlin.math.*

internal class PaperLook(val points: FloatArray, val colors: List<Color>) {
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
internal fun PaperAvatarCanvas(
    model: PaperLibrary.Model, driver: PaperMotion, requested: String,
    lookState: State<PaperLook>, targetLook: PaperLook, color: String, lookKey: String,
    size: Dp, modifier: Modifier, inset: Dp, groupOutline: Color?, animated: Boolean, shouldAnimate: Boolean,
) {
    val context = LocalContext.current
    val look by lookState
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
    val painter = remember { PaperPainter() }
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

            val arcs = if (requested == "work" && model.workBase == null) {
                PaperLibrary.arcs(context, if (shouldAnimate) driver.age.toFloat() else 0f)
            } else {
                displayed.arcs
            }
            painter.draw(c, displayed, arcs, look, isDarkGlass, glass, glassShader, cachedSprite, groupOutlineArgb, inset.toPx(), scale, fiberLines)
            c.restoreToCount(save)
        }
    }
}

private class PaperPainter {
    private val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply {
        strokeCap = android.graphics.Paint.Cap.ROUND
        strokeJoin = android.graphics.Paint.Join.ROUND
    }
    private val bodyMatrix = android.graphics.Matrix()
    private val eyeMatrix = android.graphics.Matrix()
    private val matrixVals = FloatArray(9).apply { this[8] = 1f }
    private val scratchBodyPath = Path()

    private fun setAffine(m: android.graphics.Matrix, a: FloatArray, offset: Int) {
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

    private fun fill(c: android.graphics.Canvas, look: PaperLook, path: Path, slot: Int) {
        paint.shader = null
        paint.style = android.graphics.Paint.Style.FILL
        paint.color = look.argbColors[slot]
        c.drawPath(path, paint)
    }

    private fun drawDots(c: android.graphics.Canvas, displayed: PaperLibrary.Frame, decoColor: Int) {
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

    private fun drawArcs(c: android.graphics.Canvas, arcs: List<PaperLibrary.Arc>, decoColor: Int, front: Boolean) {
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

    fun draw(
        c: android.graphics.Canvas, displayed: PaperLibrary.Frame, arcs: List<PaperLibrary.Arc>,
        look: PaperLook, isDarkGlass: Boolean, glass: DarkGlassPalette, glassShader: android.graphics.Shader,
        cachedSprite: android.graphics.Bitmap?, groupOutlineArgb: Int?, insetPx: Float, scale: Float, fiberLines: FloatArray,
    ) {
    val decoColor = if (isDarkGlass) glass.edge else look.argbColors[0]
    drawArcs(c, arcs, decoColor, false)
    if (displayed.dotsBehind) drawDots(c, displayed, decoColor)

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
        paint.strokeWidth = insetPx / scale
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
        drawSurface(c, look, isDarkGlass, glass, glassShader, scale, sprite, baseOutline, bodyPath, isIdentity)
        drawFace(c, displayed, look, bodyPath, isDarkGlass, sprite, fiberLines)
    if (needsLayer) c.restoreToCount(material)

    if (!displayed.dotsBehind) drawDots(c, displayed, decoColor)
    displayed.notification?.let { n ->
        paint.shader = null
        paint.style = android.graphics.Paint.Style.FILL
        paint.color = android.graphics.Color.rgb(106, 146, 186)
        c.drawCircle(n[0], n[1], n[2], paint)
    }
    drawArcs(c, arcs, decoColor, true)
    }

    private fun drawSurface(
        c: android.graphics.Canvas, look: PaperLook, isDarkGlass: Boolean, glass: DarkGlassPalette,
        glassShader: android.graphics.Shader, scale: Float, sprite: android.graphics.Bitmap?,
        baseOutline: Path, bodyPath: Path, isIdentity: Boolean,
    ) {
    if (sprite != null) {
        if (!isDarkGlass) {
            val back = c.save()
            c.translate(4.5f, 5.5f)
            c.rotate(-3f)
            if (!isIdentity) c.concat(bodyMatrix)
            fill(c, look, baseOutline, 1)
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
        fill(c, look, baseOutline, 1)
        c.restoreToCount(back)
        fill(c, look, bodyPath, 0)
        paint.style = android.graphics.Paint.Style.STROKE
        paint.color = look.argbColors[2]
        paint.alpha = 40
        paint.strokeWidth = .75f
        c.drawPath(bodyPath, paint)
        paint.alpha = 255
    }
    }

    private fun drawFace(
        c: android.graphics.Canvas, displayed: PaperLibrary.Frame, look: PaperLook, bodyPath: Path,
        isDarkGlass: Boolean, sprite: android.graphics.Bitmap?, fiberLines: FloatArray,
    ) {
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

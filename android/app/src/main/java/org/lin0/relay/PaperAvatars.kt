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
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import kotlinx.coroutines.isActive
import kotlin.math.*
import kotlin.random.Random

private data class PaperLook(val points: FloatArray, val colors: List<Color>) {
    fun blend(from: PaperLook, amount: Float) = PaperLook(
        FloatArray(points.size) { from.points[it] + (points[it]-from.points[it])*amount },
        colors.mapIndexed { index, color -> lerp(from.colors[index], color, amount) })
    fun path() = Path().apply {
        moveTo(points[0],points[1])
        var i=2
        while(i+5<points.size){cubicTo(points[i],points[i+1],points[i+2],points[i+3],points[i+4],points[i+5]);i+=6}
        close()
    }
    companion object {
        fun make(context: Context, shape: String, color: String, secondary: String?, ink: String?, paper: String?): PaperLook {
            val outline = PaperLibrary.model(context, PaperLibrary.role(shape)).outline
            val pigment=summonColor(color)
            val light=pigment.red*.2126f+pigment.green*.7152f+pigment.blue*.0722f
            return PaperLook(outline,listOf(pigment,summonColor(secondary ?: "#E6DDC8"),summonColor(ink ?: "#414A3C"),summonColor(if(light>.69f)"#485346" else paper ?: "#FFFBF0")))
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

    val ids=listOf("cercle","galet","squircle","capsule","triangle","hexagone","nuage","goutte")
    val names=listOf("圆形","卵石","圆角方形","胶囊","三角形","六边形","云朵","水滴")
    val defaultColors=listOf("#7D824B","#B2634F","#597C91","#A87932","#B2634F","#4D5C69","#867399","#648468")
    private var loaded:JSONObject?=null
    fun data(context:Context):JSONObject=loaded ?: JSONObject(context.assets.open("paper-avatars.json").bufferedReader().use{it.readText()}).also{loaded=it}
    fun role(shape: String) = if (shape in ids) shape else "cercle"
    fun floats(a:JSONArray)=FloatArray(a.length()){a.getDouble(it).toFloat()}
    data class Dot(val x:Float,val y:Float,val radius:Float,val alpha:Float,val path:Path?,val rotation:Float)
    data class Frame(val body:FloatArray,val eyes:List<FloatArray>,val alpha:Float,val outline:FloatArray?=null,val dots:List<Dot> = emptyList(),val dotsBehind:Boolean=false,val arcs:List<Arc> = emptyList(),val notification:FloatArray?=null) {
        fun blend(from:Frame,k:Float):Frame {
            fun mix(a:FloatArray,b:FloatArray)=if(a.size!=b.size)b else FloatArray(b.size){a[it]+(b[it]-a[it])*k}
            return copy(body=mix(from.body,body),eyes=eyes.mapIndexed{i,e->if(i<from.eyes.size)mix(from.eyes[i],e) else e},alpha=from.alpha+(alpha-from.alpha)*k,outline=outline?.let{to->from.outline?.let{mix(it,to)} ?: to})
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
            return frames[min(lo + 1, frames.lastIndex)].blend(frames[lo], (x - lo).toFloat())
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
    data class Model(val outline: FloatArray, val clips: Map<String, Clip>, val work: Work?, val workBase: Clip?)
    data class Arc(val back:Path,val front:Path,val width:Float,val alpha:Float)
    private val models=mutableMapOf<String,Model>()
    private var rings:List<List<Arc>>?=null
    private fun arc(a:JSONObject)=Arc(path(a.getJSONArray("back")),path(a.getJSONArray("front")),a.getDouble("width").toFloat(),a.getDouble("opacity").toFloat())
    private fun parseFrame(row:JSONObject):Frame {
        val eyes=row.getJSONArray("eyes");val dots=row.optJSONArray("dots");val arcs=row.optJSONArray("arcs")
        return Frame(floats(row.getJSONArray("body")),(0 until eyes.length()).map{floats(eyes.getJSONArray(it))},row.getDouble("alpha").toFloat(),
            row.optJSONArray("outline")?.let{floats(it)},
            if(dots==null)emptyList() else (0 until dots.length()).map{i->val d=dots.getJSONObject(i);Dot(d.getDouble("x").toFloat(),d.getDouble("y").toFloat(),d.getDouble("r").toFloat(),d.getDouble("alpha").toFloat(),d.optJSONArray("path")?.let{path(it)},d.optDouble("rotation",0.0).toFloat())},
            row.optBoolean("dotsBehind"),if(arcs==null)emptyList() else (0 until arcs.length()).map{arc(arcs.getJSONObject(it))},row.optJSONArray("notification")?.let{floats(it)})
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

    fun model(context:Context,role:String):Model=models.getOrPut(role){
        val model=data(context).getJSONObject("characters").getJSONObject(role);val clips=model.getJSONObject("frames");val shared=data(context).getJSONObject("sharedClips")
        val work = work(context)
        val commands = model.getJSONArray("body")
        val outline = buildList {
            for (index in 0 until commands.length()) {
                val command = commands.getJSONArray(index)
                for (coordinate in 1 until command.length()) add(command.getDouble(coordinate).toFloat())
            }
        }.toFloatArray()
        Model(outline,(clips.keys().asSequence().toList()+shared.keys().asSequence().toList()).associateWith{key->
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
    fun arcs(context:Context,time:Float):List<Arc>{
        val clips=rings ?: data(context).getJSONObject("rings").getJSONArray("rows").let{rows->(0 until rows.length()).map{i->val list=rows.getJSONArray(i);(0 until list.length()).map{j->val a=list.getJSONObject(j);Arc(path(a.getJSONArray("back")),path(a.getJSONArray("front")),a.getDouble("width").toFloat(),a.getDouble("opacity").toFloat())}}}.also{rings=it}
        return clips[min(((time%4.3f)*20).toInt(),clips.lastIndex)]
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

    var frame by mutableStateOf(PaperLibrary.frame(model, "idle", 0.0))
        private set
    var age = 0.0
        private set
    val isCompleting: Boolean get() = completion != null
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
        previous = null
        gesture = null
        completion = null
        ambientGesture = null
        nextAmbientAt = 0.0
        lastAmbient = null
        frame = PaperLibrary.frame(model, state, 0.0)
    }

    private fun morph(start: PaperLibrary.Frame, end: PaperLibrary.Frame, progress: Double): PaperLibrary.Frame {
        val amount = (progress * progress * (3 - 2 * progress)).toFloat()
        return when {
            start.outline == null && end.outline != null -> end.blend(start.copy(outline = model.outline), amount)
            start.outline != null && end.outline == null -> end.copy(outline = model.outline).blend(start, amount)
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

@Composable
internal fun paperAnimationEnabled(): Boolean {
    val resolver = LocalContext.current.contentResolver
    val setting = Settings.Global.ANIMATOR_DURATION_SCALE
    fun enabled() = Settings.Global.getFloat(resolver, setting, 1f) != 0f
    val initial = remember(resolver) { enabled() }
    val value by produceState(initial, resolver) {
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) {
                value = enabled()
            }
        }
        resolver.registerContentObserver(Settings.Global.getUriFor(setting), false, observer)
        value = enabled()
        awaitDispose { resolver.unregisterContentObserver(observer) }
    }
    return value
}

@Composable
fun BotAvatar(shape:String,color:String,image:String?=null,size:Dp=48.dp,modifier:Modifier=Modifier,secondary:String?=null,ink:String?=null,paper:String?=null,motion:String?="idle",animated:Boolean=false,groupOutline:Color?=null,identity:String=""){
    val bitmap=remember(image){decodeDataImage(image)}
    val inset=if(groupOutline==null) 0.dp else minOf(4.dp,size*.08f)
    if(bitmap!=null){
        val imageSize=size-inset*2
        Box(modifier.size(size).padding(inset)) {
            Image(bitmap.asImageBitmap(),null,Modifier.size(imageSize).clip(RoundedCornerShape(imageSize*.22f))
                .then(if(groupOutline!=null) Modifier.border(inset,groupOutline,RoundedCornerShape(imageSize*.22f)) else Modifier),contentScale=ContentScale.Crop)
        }
        return
    }
    val context=LocalContext.current;val role=PaperLibrary.role(shape)
    val model=remember(role){PaperLibrary.model(context,role)}
    val driver = remember(role, identity) { PaperMotion(model, identity) }
    val requested = motion ?: "idle"
    val targetLook=remember(shape,color,secondary,ink,paper){PaperLook.make(context,shape,color,secondary,ink,paper)}
    var look by remember{mutableStateOf(targetLook)}
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val isStaticPose = requested == "idle" || requested == "asleep" || requested == "sleep"
    val enabled = motion != null && paperAnimationEnabled() && lifecycle.isAtLeast(Lifecycle.State.RESUMED)
    val animateLook = enabled && (animated || !isStaticPose)
    LaunchedEffect(targetLook, animateLook){
        if(look === targetLook)return@LaunchedEffect
        if(!animateLook){look=targetLook;return@LaunchedEffect}
        val from=look;val start=withFrameNanos{it}
        while(isActive){val t=withFrameNanos{((it-start)/420_000_000f).coerceIn(0f,1f)};look=targetLook.blend(from,1-(1-t).pow(3));if(t>=1f)break}
    }
    LaunchedEffect(driver, motion, animated, enabled) {
        if (!enabled) {
            driver.reset(requested)
            return@LaunchedEffect
        }
        var last = withFrameNanos { it }
        driver.step(requested, last / 1e9, 0.0, ambient = animated)
        if (!animated && isStaticPose && !driver.isCompleting) {
            driver.reset(requested)
            return@LaunchedEffect
        }
        while (isActive && (animated || !isStaticPose || driver.isCompleting)) {
            val minStep = if (requested == "work" || driver.isCompleting) 1.0 / 30.0 else 1.0 / 20.0
            withFrameNanos { now ->
                val dt = (now - last) / 1e9
                if (dt >= minStep) {
                    driver.step(requested, now / 1e9, dt.coerceAtMost(0.064), ambient = animated)
                    last = now
                }
            }
        }
    }
    val displayed = if (enabled) driver.frame else remember(model, requested) { PaperLibrary.frame(model, requested, 0.0) }
    val outline=displayed.outline?.let{points->Path().apply{moveTo(points[0],points[1]);var i=2;while(i+5<points.size){cubicTo(points[i],points[i+1],points[i+2],points[i+3],points[i+4],points[i+5]);i+=6};close()}} ?: remember(look){look.path()}
    val fibers=remember{val rows=PaperLibrary.data(context).getJSONArray("fibers");(0 until rows.length()).map{PaperLibrary.floats(rows.getJSONArray(it))}}
    val isDarkGlass=LocalSummonIsDark.current
    val pigmentHex=remember(color){color.trim().uppercase()}
    val glass=remember(pigmentHex,look.colors[0]){glassPaletteFor(pigmentHex,look.colors[0])}
    Canvas(modifier.size(size)){
        drawIntoCanvas{wrapper->
            // Reserve room for the paper backing and separator within this canvas.
            val scale=(this.size.width-inset.toPx()*2)/316*1.5f
            val c=wrapper.nativeCanvas;val save=c.save();c.translate(this.size.width/2,this.size.height/2);c.scale(scale,scale)
            val paint=android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply{strokeCap=android.graphics.Paint.Cap.ROUND;strokeJoin=android.graphics.Paint.Join.ROUND}
            fun fill(path:Path,slot:Int){paint.shader=null;paint.style=android.graphics.Paint.Style.FILL;paint.color=look.colors[slot].toArgb();c.drawPath(path,paint)}
            fun matrix(a:FloatArray)=android.graphics.Matrix().apply{setValues(floatArrayOf(a[0],a[2],a[4],a[1],a[3],a[5],0f,0f,1f))}
            val decoColor=if(isDarkGlass) glass.edge else look.colors[0].toArgb()
            val arcs = if (motion == "work" && model.workBase == null) {
                PaperLibrary.arcs(context, if (enabled) driver.age.toFloat() else 0f)
            } else displayed.arcs
            fun drawDots(){paint.shader=null;for(dot in displayed.dots){paint.style=android.graphics.Paint.Style.FILL;paint.color=decoColor;paint.alpha=(dot.alpha*255).toInt();if(dot.path!=null){val state=c.save();c.translate(dot.x,dot.y);c.rotate(dot.rotation);c.drawPath(dot.path,paint);c.restoreToCount(state)}else c.drawCircle(dot.x,dot.y,dot.radius,paint)};paint.alpha=255}
            fun drawArcs(front:Boolean){paint.shader=null;for(a in arcs){paint.style=android.graphics.Paint.Style.STROKE;paint.color=decoColor;paint.alpha=(a.alpha*255).toInt();paint.strokeWidth=a.width;c.drawPath(if(front)a.front else a.back,paint)};paint.alpha=255}
            drawArcs(false)
            if(displayed.dotsBehind)drawDots()
            val material=c.saveLayerAlpha(null,(displayed.alpha*255).toInt())
            if(groupOutline!=null){
                paint.shader=null;paint.style=android.graphics.Paint.Style.FILL_AND_STROKE;paint.color=groupOutline.toArgb();paint.strokeWidth=inset.toPx()/scale
                if(!isDarkGlass){
                    val backOutline=c.save();c.translate(4.5f,5.5f);c.rotate(-3f);c.concat(matrix(displayed.body));c.drawPath(outline,paint);c.restoreToCount(backOutline)
                }
                c.drawPath(Path(outline).apply{transform(matrix(displayed.body))},paint)
            }
            val body=Path(outline).apply{transform(matrix(displayed.body))}
            if(isDarkGlass){
                paint.style=android.graphics.Paint.Style.FILL
                paint.alpha=255
                paint.shader=android.graphics.LinearGradient(0f,-115f,0f,115f,intArrayOf(glass.top,glass.mid,glass.bottom),floatArrayOf(0f,0.48f,1f),android.graphics.Shader.TileMode.CLAMP)
                c.drawPath(body,paint)
                paint.shader=null
                paint.style=android.graphics.Paint.Style.STROKE
                paint.color=glass.edge
                paint.strokeWidth=max(2.2f, 2.0f / max(scale, 0.2f))
                c.drawPath(body,paint)
            } else {
                val back=c.save();c.translate(4.5f,5.5f);c.rotate(-3f);c.concat(matrix(displayed.body));fill(outline,1);c.restoreToCount(back)
                fill(body,0);paint.style=android.graphics.Paint.Style.STROKE;paint.color=look.colors[2].toArgb();paint.alpha=40;paint.strokeWidth=.75f;c.drawPath(body,paint);paint.alpha=255
            }
            val face=c.save();c.clipPath(body)
            if(!isDarkGlass){
                paint.shader=null;paint.color=android.graphics.Color.WHITE;paint.alpha=25;paint.style=android.graphics.Paint.Style.STROKE;paint.strokeWidth=.45f
                for(f in fibers){c.drawLine(f[0],f[1],f[0]+f[2],f[1]+f[3],paint)}
            }
            val eyeColor = if(isDarkGlass) 0xF5FFFFFF.toInt() else look.colors[3].toArgb()
            paint.shader=null
            for(e in displayed.eyes){if(e.size<11)continue;val eye=c.save();c.concat(matrix(e.copyOfRange(4,10)));paint.style=android.graphics.Paint.Style.FILL;paint.color=eyeColor;paint.alpha=(e[10]*(if(isDarkGlass) 245f else 255f)).toInt();val r=min(e[2],e[3])/2;c.drawRoundRect(e[0],e[1],e[0]+e[2],e[1]+e[3],r,r,paint);c.restoreToCount(eye)}
            paint.alpha=255;c.restoreToCount(face);c.restoreToCount(material)
            if(!displayed.dotsBehind)drawDots()
            displayed.notification?.let{n->paint.shader=null;paint.style=android.graphics.Paint.Style.FILL;paint.color=android.graphics.Color.rgb(106,146,186);c.drawCircle(n[0],n[1],n[2],paint)}
            drawArcs(true);c.restoreToCount(save)
        }
    }
}

private data class DarkGlassPalette(val top: Int, val mid: Int, val bottom: Int, val edge: Int)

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
    val preset = glassPresets[hex]
    if (preset != null) {
        return DarkGlassPalette(
            top = summonColor(preset[0]).copy(alpha = 0.86f).toArgb(),
            mid = summonColor(preset[1]).copy(alpha = 0.76f).toArgb(),
            bottom = summonColor(preset[2]).copy(alpha = 0.88f).toArgb(),
            edge = summonColor(preset[3]).copy(alpha = 0.76f).toArgb(),
        )
    }
    fun mix(c: Float, target: Float, t: Float): Float = (c + (target - c) * t).coerceIn(0f, 1f)
    val r = fallback.red; val g = fallback.green; val b = fallback.blue
    return DarkGlassPalette(
        top = Color(mix(r, 1f, 0.36f), mix(g, 1f, 0.36f), mix(b, 1f, 0.36f), 0.86f).toArgb(),
        mid = Color(mix(r, 1f, 0.14f), mix(g, 1f, 0.14f), mix(b, 1f, 0.14f), 0.76f).toArgb(),
        bottom = Color(mix(r, 0f, 0.16f), mix(g, 0f, 0.16f), mix(b, 0f, 0.16f), 0.88f).toArgb(),
        edge = Color(mix(r, 1f, 0.54f), mix(g, 1f, 0.54f), mix(b, 1f, 0.54f), 0.76f).toArgb(),
    )
}

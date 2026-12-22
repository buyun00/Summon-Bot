package org.lin0.relay

import kotlin.math.*
import kotlin.random.Random

internal class PaperMotion(private val model: PaperLibrary.Model, private val identity: String) {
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
                stepWork(work, base, now)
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
            stepIdle(now, ambient)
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

    private fun stepWork(work: PaperLibrary.Work, base: PaperLibrary.Clip, now: Double) {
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
    }

    private fun stepIdle(now: Double, ambient: Boolean) {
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
    }
}

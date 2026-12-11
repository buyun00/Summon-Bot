import SwiftUI
import UIKit

@MainActor enum AvatarPalette {
    static var shapes:[(id:String,label:String)] {Array(zip(PaperLibrary.ids,PaperLibrary.names)).map {($0.0,$0.1)}}
    static var colors:[String] {PaperLibrary.templates.compactMap {$0["color"]}}
}

struct BotAvatar:View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @StateObject private var driver = PaperMotion()
    @State private var look: PaperLook?
    @State private var lookSignature: String = ""
    @State private var isMorphingLook = false
    @State private var completing = false
    @State private var isScrollVisible = true
    let shape:String
    let color:String
    var image:String?=nil
    var size:CGFloat=48
    var secondary:String?=nil
    var ink:String?=nil
    var paper:String?=nil
    var motion:String?="idle"
    var animated:Bool=false
    var groupOutline:Color?=nil
    var identity:String=""
    private var role:String {PaperLibrary.role(shape)}
    private var requestedMotion: String { motion ?? "idle" }
    private var isStaticPose: Bool { requestedMotion == "idle" || requestedMotion == "asleep" || requestedMotion == "sleep" }
    private var canAnimate: Bool { motion != nil && !reduceMotion && decodedImage == nil && scenePhase == .active }
    private var shouldAnimate: Bool { canAnimate && isScrollVisible && (animated || !isStaticPose || completing) }
    private var currentLookSignature: String { "\(role)|\(color)|\(secondary ?? "")|\(ink ?? "")|\(paper ?? "")" }
    @MainActor private static let decodedImageCache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 128
        return cache
    }()
    @MainActor private static let bodySpriteCache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 64
        return cache
    }()
    private static let spriteRect = CGRect(x: -128, y: -128, width: 256, height: 256)
    private var decodedImage:UIImage? {
        guard let image else { return nil }
        let key = image as NSString
        if let cached = Self.decodedImageCache.object(forKey: key) { return cached }
        guard let comma=image.firstIndex(of:","),["data:image/png;base64","data:image/jpeg;base64","data:image/webp;base64"].contains(String(image[..<comma])),let bytes=Data(base64Encoded:String(image[image.index(after:comma)...])), let decoded = UIImage(data:bytes) else {return nil}
        Self.decodedImageCache.setObject(decoded, forKey: key)
        return decoded
    }
    var body:some View {
        let inset = groupOutline == nil ? 0 : min(4, size * 0.08)
        let imageSize = size - inset * 2
        let canvasSize = shouldAnimate ? size * 1.5 : size
        let scale = (size - inset * 2) / 316 * 1.5
        let appearance = look ?? PaperLook.make(shape: shape, color: color, secondary: secondary, ink: ink, paper: paper)
        let isDarkGlass = colorScheme == .dark
        let glass = isDarkGlass ? Self.glassStyle(for: color, fallback: appearance.color(0)) : nil
        let strokeW = max(2.2, 2.0 / max(scale, 0.2))
        let strokeBucket = Int((strokeW * 2).rounded())
        let cachedSprite: Image? = (decodedImage == nil && !isMorphingLook && size <= 96)
            ? Self.bodySprite(
                key: isDarkGlass ? "D|\(currentLookSignature)|\(strokeBucket)" : "L|\(currentLookSignature)",
                body: appearance.body,
                appearance: appearance,
                glass: glass,
                isDarkGlass: isDarkGlass,
                strokeWidth: CGFloat(strokeBucket) / 2
            )
            : nil
        Group {
            if let bitmap=decodedImage {
                Image(uiImage:bitmap).resizable().scaledToFill().frame(width:imageSize,height:imageSize)
                    .clipShape(RoundedRectangle(cornerRadius:imageSize*0.22))
                    .overlay { if let groupOutline { RoundedRectangle(cornerRadius:imageSize*0.22).stroke(groupOutline,lineWidth:inset) } }
                    .padding(inset)
            } else if shouldAnimate {
                // TimelineView drives Canvas directly on vsync with ZERO BotAvatar.body SwiftUI re-evaluations!
                TimelineView(.animation(minimumInterval: 0.05, paused: !shouldAnimate)) { timeline in
                    Canvas { context, bounds in
                        let now = timeline.date.timeIntervalSinceReferenceDate
                        let frame = driver.sample(role: role, identity: identity, state: requestedMotion, now: now, ambient: animated)
                        draw(context, bounds, frame: frame, appearance: appearance, glass: glass, isDarkGlass: isDarkGlass, inset: inset, cachedSprite: cachedSprite)
                    }
                    .frame(width: canvasSize, height: canvasSize)
                }
            } else {
                let staticFrame = PaperLibrary.frame(role: role, state: requestedMotion, time: 0)
                Canvas { context, bounds in
                    draw(context, bounds, frame: staticFrame, appearance: appearance, glass: glass, isDarkGlass: isDarkGlass, inset: inset, cachedSprite: cachedSprite)
                }
                .frame(width: canvasSize, height: canvasSize)
            }
        }.frame(width:size,height:size).accessibilityHidden(true)
        .onScrollVisibilityChange(threshold: 0.01) { visible in
            if isScrollVisible != visible {
                isScrollVisible = visible
            }
        }
        .onChange(of: requestedMotion) { oldMotion, newMotion in
            if oldMotion == "work", newMotion == "idle", canAnimate, PaperLibrary.completionDuration(for: shape) != nil {
                completing = true
            } else if newMotion == "work" {
                completing = false
            }
        }
        .task(id: completing) {
            guard completing else { return }
            let dur = PaperLibrary.completionDuration(for: shape) ?? 0
            if dur > 0 {
                do { try await Task.sleep(for: .milliseconds(Int((dur + 0.08) * 1000))) } catch { return }
            }
            completing = false
        }
        .task(id: currentLookSignature) {
            let sig = currentLookSignature
            let target = PaperLook.make(shape: shape, color: color, secondary: secondary, ink: ink, paper: paper)
            guard !lookSignature.isEmpty, lookSignature != sig, let start = look, shouldAnimate else {
                look = target
                lookSignature = sig
                isMorphingLook = false
                return
            }
            lookSignature = sig
            isMorphingLook = true
            defer { isMorphingLook = false }
            let began = Date.timeIntervalSinceReferenceDate
            while !Task.isCancelled {
                let t = min(1, (Date.timeIntervalSinceReferenceDate - began)/0.42)
                look = target.blended(from: start, amount: 1-pow(1-t,3))
                if t >= 1 { break }
                do { try await Task.sleep(for: .milliseconds(33)) } catch { break }
            }
        }
    }

    private func draw(_ input: GraphicsContext, _ bounds: CGSize, frame: PaperFrame, appearance: PaperLook, glass: GlassPalette?, isDarkGlass: Bool, inset: CGFloat, cachedSprite: Image?) {
        let body = frame.outlinePath ?? appearance.body
        let paint = appearance.color(0), backing = appearance.color(1), edge = appearance.color(2), eyes = appearance.color(3)
        // Keep the silhouette, paper backing and separator inside the nominal size while allowing animated arcs to orbit freely.
        let scale = (size - inset * 2) / 316 * 1.5
        var context = input
        context.translateBy(x: bounds.width / 2, y: bounds.height / 2)
        context.scaleBy(x: scale, y: scale)
        let arcs: [PaperLibrary.Arc] = (motion == "work" && PaperLibrary.work?.clips[role] == nil)
            ? PaperLibrary.arcs(time: shouldAnimate ? driver.age : 0)
            : frame.arcs
        let decoColor = glass?.edge ?? paint
        func drawDots(_ input: GraphicsContext) {
            for dot in frame.dots {
                var c = input
                c.opacity = dot.alpha
                if let p = dot.path {
                    c.translateBy(x: dot.x, y: dot.y)
                    if dot.rotation != 0 { c.rotate(by: .degrees(dot.rotation)) }
                    c.fill(p, with: .color(decoColor))
                } else {
                    c.fill(Path(ellipseIn: CGRect(x: dot.x - dot.radius, y: dot.y - dot.radius, width: dot.radius * 2, height: dot.radius * 2)), with: .color(decoColor))
                }
            }
        }
        for arc in arcs {
            var c = context
            c.opacity = arc.opacity
            c.stroke(arc.back, with: .color(decoColor), style: StrokeStyle(lineWidth: arc.width, lineCap: .round))
        }
        if frame.dotsBehind && !frame.dots.isEmpty { drawDots(context) }
        let decorationContext = context
        if frame.alpha < 0.999 { context.opacity = frame.alpha }
        let transform = frame.transform
        let isIdentity = frame.isIdentityTransform
        if let groupOutline {
            let stroke = StrokeStyle(lineWidth: inset / scale, lineJoin: .round)
            if !isDarkGlass {
                var backOutline = context
                backOutline.translateBy(x: 4.5, y: 5.5)
                backOutline.rotate(by: .degrees(-3))
                if !isIdentity { backOutline.concatenate(transform) }
                backOutline.fill(body, with: .color(groupOutline))
                backOutline.stroke(body, with: .color(groupOutline), style: stroke)
            }
            var outlineCtx = context
            if !isIdentity { outlineCtx.concatenate(transform) }
            outlineCtx.fill(body, with: .color(groupOutline))
            outlineCtx.stroke(body, with: .color(groupOutline), style: stroke)
        }
        if frame.outlinePath == nil, let sprite = cachedSprite {
            if !isDarkGlass {
                var back = context
                back.translateBy(x: 4.5, y: 5.5)
                back.rotate(by: .degrees(-3))
                if !isIdentity { back.concatenate(transform) }
                back.fill(body, with: .color(backing))
                back.stroke(body, with: .color(Self.paperEdgeColor), lineWidth: 0.65)
            }
            var material = context
            if !isIdentity { material.concatenate(transform) }
            material.draw(sprite, in: Self.spriteRect)
        } else if let glass, isDarkGlass {
            var material = context
            if !isIdentity { material.concatenate(transform) }
            material.fill(body, with: .linearGradient(glass.gradient, startPoint: CGPoint(x: 0, y: -115), endPoint: CGPoint(x: 0, y: 115)))
            material.stroke(body, with: .color(glass.edge), style: StrokeStyle(lineWidth: max(2.2, 2.0 / max(scale, 0.2)), lineJoin: .round))
        } else {
            var back = context
            back.translateBy(x: 4.5, y: 5.5)
            back.rotate(by: .degrees(-3))
            if !isIdentity { back.concatenate(transform) }
            back.fill(body, with: .color(backing))
            back.stroke(body, with: .color(Self.paperEdgeColor), lineWidth: 0.65)
            var material = context
            if !isIdentity { material.concatenate(transform) }
            material.fill(body, with: .color(paint))
            material.stroke(body, with: .color(edge.opacity(0.16)), lineWidth: 0.75)
            var grain = material
            grain.clip(to: body)
            grain.stroke(PaperLibrary.fibersPath, with: .color(.white.opacity(0.10)), lineWidth: 0.45)
        }
        let eyeFill = isDarkGlass ? Self.darkEyeFill : eyes
        var face = context
        face.clip(to: isIdentity ? body : body.applying(transform))
        for eye in frame.eyes where eye.count >= 11 {
            var c = face
            c.opacity = eye[10]
            c.concatenate(CGAffineTransform(a: eye[4], b: eye[5], c: eye[6], d: eye[7], tx: eye[8], ty: eye[9]))
            c.fill(Path(roundedRect: CGRect(x: eye[0], y: eye[1], width: eye[2], height: eye[3]), cornerRadius: min(eye[2], eye[3]) / 2), with: .color(eyeFill))
        }
        context = decorationContext
        if !frame.dotsBehind && !frame.dots.isEmpty { drawDots(context) }
        if let n = frame.notification {
            context.fill(Path(ellipseIn: CGRect(x: n.x - n.radius, y: n.y - n.radius, width: n.radius * 2, height: n.radius * 2)), with: .color(Self.notifDotColor))
        }
        for arc in arcs {
            var c = context
            c.opacity = arc.opacity
            c.stroke(arc.front, with: .color(decoColor), style: StrokeStyle(lineWidth: arc.width, lineCap: .round))
        }
    }

    @MainActor private static func bodySprite(
        key: String,
        body: Path,
        appearance: PaperLook,
        glass: GlassPalette?,
        isDarkGlass: Bool,
        strokeWidth: CGFloat
    ) -> Image {
        let cacheKey = key as NSString
        if let hit = bodySpriteCache.object(forKey: cacheKey) {
            return Image(uiImage: hit)
        }
        let cgBody = body.cgPath
        let cgFibers = PaperLibrary.fibersPath.cgPath
        let cgTop = glass.map { UIColor($0.top).cgColor }
        let cgMid = glass.map { UIColor($0.mid).cgColor }
        let cgBottom = glass.map { UIColor($0.bottom).cgColor }
        let cgGlassEdge = glass.map { UIColor($0.edge).cgColor }
        let cgFill = UIColor(appearance.color(0)).cgColor
        let cgEdge = UIColor(appearance.color(2).opacity(0.16)).cgColor
        let cgFiberColor = UIColor.white.withAlphaComponent(0.10).cgColor
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 256, height: 256), format: format)
        let rendered = renderer.image { ctx in
            let cg = ctx.cgContext
            cg.translateBy(x: 128, y: 128)
            if isDarkGlass, let cgTop, let cgMid, let cgBottom, let cgGlassEdge {
                cg.saveGState()
                cg.addPath(cgBody)
                cg.clip()
                let colors = [cgTop, cgMid, cgBottom] as CFArray
                let locations: [CGFloat] = [0.0, 0.48, 1.0]
                if let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: locations) {
                    cg.drawLinearGradient(
                        gradient,
                        start: CGPoint(x: 0, y: -115),
                        end: CGPoint(x: 0, y: 115),
                        options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
                    )
                }
                cg.restoreGState()
                cg.setStrokeColor(cgGlassEdge)
                cg.setLineWidth(strokeWidth)
                cg.setLineJoin(.round)
                cg.addPath(cgBody)
                cg.strokePath()
            } else {
                cg.setFillColor(cgFill)
                cg.addPath(cgBody)
                cg.fillPath()
                cg.setStrokeColor(cgEdge)
                cg.setLineWidth(0.75)
                cg.addPath(cgBody)
                cg.strokePath()
                cg.saveGState()
                cg.addPath(cgBody)
                cg.clip()
                cg.setStrokeColor(cgFiberColor)
                cg.setLineWidth(0.45)
                cg.addPath(cgFibers)
                cg.strokePath()
                cg.restoreGState()
            }
        }
        bodySpriteCache.setObject(rendered, forKey: cacheKey)
        return Image(uiImage: rendered)
    }

    private static let paperEdgeColor = Color(summonHex: "#CFC4AB")
    private static let darkEyeFill = Color.white.opacity(0.96)
    private static let notifDotColor = Color(summonHex: "#6A92BA")

    private struct GlassPalette {
        let top: Color
        let mid: Color
        let bottom: Color
        let gradient: Gradient
        let edge: Color
    }

    @MainActor private static var glassCache: [String: GlassPalette] = [:]

    private static let glassPresets: [String: (String, String, String, String)] = [
        "#867399": ("#C6AEE3", "#9C84BA", "#745D91", "#DEC9F7"),
        "#597C91": ("#8FC1DC", "#6594B0", "#466E87", "#B5DEF3"),
        "#7D824B": ("#BFC680", "#949C5C", "#6A703B", "#DCE3A2"),
        "#B2634F": ("#EC9982", "#C9735B", "#994D39", "#FFBDA9"),
        "#648468": ("#98C49E", "#709D76", "#4E7453", "#BEE4C3"),
        "#4D5C69": ("#8DA3B5", "#637788", "#445463", "#B5C9D9"),
        "#898B80": ("#C2C5B8", "#9A9D90", "#717468", "#DEE1D4"),
        "#BC8053": ("#F2B484", "#CE8E5E", "#9D663D", "#FFD2AE"),
        "#A87932": ("#E4B465", "#BE8C3E", "#8E6322", "#F8D390"),
        "#AF7286": ("#E9A8BE", "#C47E96", "#94566B", "#FFCADE"),
        "#927057": ("#CCA68A", "#A68064", "#7C5B44", "#E7C6AE"),
        "#DED1B2": ("#F7EDD4", "#DCD0B3", "#B0A282", "#FFF8E6")
    ]

    @MainActor private static func glassStyle(for hex: String, fallback: Color) -> GlassPalette {
        let key = hex.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if let hit = glassCache[key] { return hit }
        let top: Color
        let mid: Color
        let bottom: Color
        let edge: Color
        if let preset = glassPresets[key] {
            top = Color(summonHex: preset.0).opacity(0.86)
            mid = Color(summonHex: preset.1).opacity(0.76)
            bottom = Color(summonHex: preset.2).opacity(0.88)
            edge = Color(summonHex: preset.3).opacity(0.76)
        } else {
            let digits = key.replacingOccurrences(of: "#", with: "")
            if digits.count == 6, let rgb = UInt32(digits, radix: 16) {
                let r = Double((rgb >> 16) & 255) / 255
                let g = Double((rgb >> 8) & 255) / 255
                let b = Double(rgb & 255) / 255
                func mix(_ c: Double, to target: Double, _ t: Double) -> Double { min(1, max(0, c + (target - c) * t)) }
                top = Color(.sRGB, red: mix(r, to: 1, 0.36), green: mix(g, to: 1, 0.36), blue: mix(b, to: 1, 0.36), opacity: 0.86)
                mid = Color(.sRGB, red: mix(r, to: 1, 0.14), green: mix(g, to: 1, 0.14), blue: mix(b, to: 1, 0.14), opacity: 0.76)
                bottom = Color(.sRGB, red: mix(r, to: 0, 0.16), green: mix(g, to: 0, 0.16), blue: mix(b, to: 0, 0.16), opacity: 0.88)
                edge = Color(.sRGB, red: mix(r, to: 1, 0.54), green: mix(g, to: 1, 0.54), blue: mix(b, to: 1, 0.54), opacity: 0.76)
            } else {
                top = fallback.opacity(0.86)
                mid = fallback.opacity(0.74)
                bottom = fallback.opacity(0.88)
                edge = Color.white.opacity(0.62)
            }
        }
        let built = GlassPalette(
            top: top,
            mid: mid,
            bottom: bottom,
            gradient: Gradient(stops: [
                .init(color: top, location: 0.0),
                .init(color: mid, location: 0.48),
                .init(color: bottom, location: 1.0)
            ]),
            edge: edge
        )
        if glassCache.count < 128 { glassCache[key] = built }
        return built
    }
}

extension Color {
    init(summonHex:String) {
        let digits=summonHex.trimmingCharacters(in:.whitespacesAndNewlines).replacingOccurrences(of:"#",with:"")
        let rgb=digits.count == 6 ? UInt32(digits,radix:16) ?? 0x7D824B : 0x7D824B
        self.init(.sRGB,red:Double((rgb>>16)&255)/255,green:Double((rgb>>8)&255)/255,blue:Double(rgb&255)/255,opacity:1)
    }
}

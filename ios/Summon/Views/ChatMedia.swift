import SwiftUI
import UIKit
import ImageIO
import QuickLook

final class SummonImageCache: @unchecked Sendable {
    static let shared = SummonImageCache()
    private let cache: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 120
        c.totalCostLimit = 48 * 1024 * 1024
        return c
    }()

    func image(for key: String) -> UIImage? {
        cache.object(forKey: key as NSString)
    }

    func store(_ image: UIImage, for key: String) {
        let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
        cache.setObject(image, forKey: key as NSString, cost: max(1, cost))
    }

    nonisolated static func downsample(data: Data, maxPixelSize: Int = 640) -> UIImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, options) else {
            return UIImage(data: data)
        }
        let thumbOptions = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ] as CFDictionary
        if let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions) {
            return UIImage(cgImage: cgImage)
        }
        return UIImage(data: data)
    }
}

struct ChatMediaItem: Identifiable, Hashable {
    let id: String
    let name: String
    let thumbPath: String
    let fullPath: String
    let downloadPath: String

    static func extract(from message: SummonMessage) -> [ChatMediaItem] {
        var result: [ChatMediaItem] = []
        for att in message.attachments {
            guard att.isImage, let preview = att.resolvedPreviewPath else { continue }
            let thumb = preview + (preview.contains("?") ? "&" : "?") + "thumb=1"
            result.append(ChatMediaItem(
                id: "att:\(att.id)",
                name: att.name,
                thumbPath: thumb,
                fullPath: preview,
                downloadPath: att.downloadPath
            ))
        }
        for ref in message.references {
            guard ref.kind == "workspace_file",
                  let fp = ref.filePath,
                  SummonAttachment.isImageFileName(fp),
                  let basePath = ref.path else { continue }
            let preview = basePath + (basePath.contains("?") ? "&" : "?") + "preview=1"
            let thumb = preview + "&thumb=1"
            let name = (fp as NSString).lastPathComponent
            result.append(ChatMediaItem(
                id: "ws:\(ref.workspaceId ?? ""):\(fp)",
                name: name.isEmpty ? fp : name,
                thumbPath: thumb,
                fullPath: preview,
                downloadPath: basePath
            ))
        }
        return result
    }
}

struct StagedImageThumbView: View {
    @Environment(SummonStore.self) private var store
    let item: SummonAttachment
    let onRemove: () -> Void
    @State private var thumb: UIImage?

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Group {
                if let thumb {
                    Image(uiImage: thumb)
                        .resizable()
                        .scaledToFill()
                } else {
                    ZStack {
                        SummonTheme.surface
                        Image(systemName: "photo")
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .frame(width: 60, height: 60)
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .overlay { RoundedRectangle(cornerRadius: 12).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }

            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 20, height: 20)
                    .background(Color.black.opacity(0.75), in: Circle())
                    .overlay { Circle().stroke(SummonTheme.background, lineWidth: 1.5) }
            }
            .buttonStyle(.plain)
            .offset(x: 5, y: -5)
            .accessibilityLabel("移除图片 \(item.name)")
        }
        .padding(.top, 5)
        .padding(.trailing, 5)
        .task(id: item.id) {
            guard let url = store.attachmentStaging.stagedAttachmentURL(item) else { return }
            let key = "staged:\(item.id)"
            if let cached = SummonImageCache.shared.image(for: key) {
                thumb = cached
                return
            }
            let decoded: UIImage? = await Task.detached(priority: .userInitiated) {
                guard let data = try? Data(contentsOf: url) else { return nil }
                return SummonImageCache.downsample(data: data, maxPixelSize: 180)
            }.value
            if let decoded {
                SummonImageCache.shared.store(decoded, for: key)
                thumb = decoded
            }
        }
    }
}

private struct CachedThumbImageView: View {
    @Environment(SummonStore.self) private var store
    let item: ChatMediaItem
    let maxPixelSize: Int
    let loadThumb: Bool
    @State private var image: UIImage?
    @State private var failed = false

    private var cacheKey: String {
        "\(store.activeNodeID ?? "local"):\(loadThumb ? item.thumbPath : item.fullPath):\(maxPixelSize)"
    }

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
            } else if failed {
                VStack(spacing: 6) {
                    Image(systemName: "photo")
                        .font(.title3)
                        .foregroundStyle(.secondary)
                    Text(item.name)
                        .summonFont(.caption2)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                .padding(12)
            } else {
                ProgressView()
                    .controlSize(.small)
            }
        }
        .task(id: "\(cacheKey):\(store.protocolReady)") {
            if let cached = SummonImageCache.shared.image(for: cacheKey) {
                image = cached
                return
            }
            guard store.protocolReady else { return }
            failed = false
            do {
                let data = try await store.imageData(path: loadThumb ? item.thumbPath : item.fullPath, thumb: loadThumb)
                guard !Task.isCancelled else { return }
                let px = maxPixelSize
                let decoded = await Task.detached(priority: .userInitiated) {
                    SummonImageCache.downsample(data: data, maxPixelSize: px)
                }.value
                guard !Task.isCancelled else { return }
                if let decoded {
                    SummonImageCache.shared.store(decoded, for: cacheKey)
                    image = decoded
                } else {
                    failed = true
                }
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
    }
}

struct ChatMediaGalleryView: View {
    let items: [ChatMediaItem]
    @State private var currentIndex = 0
    @State private var lightboxIndex: Int?

    var body: some View {
        Group {
            if items.count == 1, let first = items.first {
                Button { lightboxIndex = 0 } label: {
                    CachedThumbImageView(item: first, maxPixelSize: 640, loadThumb: true)
                        .frame(maxWidth: 268, minHeight: 110, maxHeight: 240)
                        .background(SummonTheme.surface.opacity(0.65))
                        .clipShape(RoundedRectangle(cornerRadius: 16))
                        .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }
                }
                .buttonStyle(.plain)
            } else if items.count > 1 {
                ZStack {
                    TabView(selection: $currentIndex) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                            Button { lightboxIndex = idx } label: {
                                CachedThumbImageView(item: item, maxPixelSize: 640, loadThumb: true)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                            }
                            .buttonStyle(.plain)
                            .tag(idx)
                        }
                    }
                    .tabViewStyle(.page(indexDisplayMode: .never))
                    .frame(width: 268, height: 220)
                    .background(SummonTheme.surface.opacity(0.65))
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                    .overlay { RoundedRectangle(cornerRadius: 16).stroke(SummonTheme.bubbleStroke, lineWidth: 0.7) }

                    VStack {
                        HStack {
                            Spacer()
                            Text("\(currentIndex + 1) / \(items.count)")
                                .font(.system(size: 11, weight: .semibold).monospacedDigit())
                                .foregroundStyle(.white)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(Color.black.opacity(0.56), in: Capsule())
                        }
                        Spacer()
                        if items.count <= 8 {
                            HStack(spacing: 5) {
                                ForEach(0..<items.count, id: \.self) { idx in
                                    Circle()
                                        .fill(idx == currentIndex ? Color.white : Color.white.opacity(0.45))
                                        .frame(width: idx == currentIndex ? 6 : 5, height: idx == currentIndex ? 6 : 5)
                                }
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Color.black.opacity(0.4), in: Capsule())
                        }
                    }
                    .padding(8)
                    .frame(width: 268, height: 220)
                    .allowsHitTesting(false)
                }
            }
        }
        .sheet(isPresented: Binding(get: { lightboxIndex != nil }, set: { if !$0 { lightboxIndex = nil } })) {
            ChatImageLightboxSheet(items: items, initialIndex: lightboxIndex ?? 0)
        }
    }
}

private struct ChatImageLightboxSheet: View {
    @Environment(SummonStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let items: [ChatMediaItem]
    @State private var index: Int
    @State private var savedURL: URL?
    @State private var saving = false
    @State private var saveError: String?

    init(items: [ChatMediaItem], initialIndex: Int) {
        self.items = items
        _index = State(initialValue: max(0, min(items.count - 1, initialIndex)))
    }

    private var current: ChatMediaItem { items[max(0, min(items.count - 1, index))] }

    var body: some View {
        NavigationStack {
            ZStack {
                Color.black.ignoresSafeArea()
                TabView(selection: $index) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                        CachedThumbImageView(item: item, maxPixelSize: 2048, loadThumb: false)
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                            .padding(8)
                            .tag(idx)
                    }
                }
                .tabViewStyle(.page(indexDisplayMode: items.count > 1 ? .automatic : .never))
            }
            .navigationTitle(items.count > 1 ? "\(index + 1) / \(items.count) · \(current.name)" : current.name)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    if let savedURL {
                        ShareLink(item: savedURL) {
                            Image(systemName: "square.and.arrow.up")
                        }
                    } else {
                        Button {
                            Task {
                                saving = true; saveError = nil
                                defer { saving = false }
                                do { savedURL = try await store.downloadMedia(path: current.downloadPath, name: current.name) }
                                catch { saveError = error.localizedDescription }
                            }
                        } label: {
                            if saving { ProgressView().controlSize(.small) }
                            else { Image(systemName: "arrow.down.circle") }
                        }
                        .disabled(saving || !store.protocolReady)
                    }
                }
            }
            .onChange(of: index) { _, _ in savedURL = nil; saveError = nil }
            .overlay(alignment: .bottom) {
                if let saveError {
                    Text(saveError)
                        .summonFont(.caption)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(Color.red.opacity(0.85), in: Capsule())
                        .padding(.bottom, 24)
                }
            }
        }
    }
}

struct AttachmentRow: View {
    @Environment(SummonStore.self) private var store
    let attachment: SummonAttachment
    @State private var fileURL: URL?
    @State private var previewURL: URL?
    @State private var errorMessage: String?
    @State private var downloading = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                Task {
                    downloading = true
                    defer { downloading = false }
                    do { let url = try await store.attachmentFileURL(attachment); fileURL = url; previewURL = url }
                    catch { errorMessage = error.localizedDescription }
                }
            } label: {
                HStack(spacing: 10) {
                    if downloading { ProgressView() }
                    else { Image(systemName: attachment.mimeType?.hasPrefix("image/") == true ? "photo" : "doc") }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(attachment.name).summonFont(.subheadline).lineLimit(2)
                        Text(attachment.formattedSize).summonFont(.caption2).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 4)
                    Image(systemName: "arrow.down.circle").foregroundStyle(.secondary)
                }.padding(12).background(SummonTheme.surface, in: RoundedRectangle(cornerRadius: 16))
            }.buttonStyle(.plain).disabled(downloading || attachment.staged == true || attachment.unavailable == true || !store.protocolReady)
            if attachment.unavailable == true { Text("附件不可用").summonFont(.caption2) }
            if let fileURL { ShareLink(item: fileURL) { Label("分享文件", systemImage: "square.and.arrow.up") }.summonFont(.caption) }
            if let errorMessage { InlineError(message: errorMessage) }
        }
        .quickLookPreview($previewURL)
    }
}

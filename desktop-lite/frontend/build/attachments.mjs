import { replaceExactOnce } from './transform.mjs';

const streamUploadNodeUrlAndFramingSafetySource = [
  '    const mimeType = item.file.type || \'application/octet-stream\';',
  '    const useStream = item.file.size > attachmentStreamThreshold || /^(?:video|audio)\\//i.test(mimeType);',
  '    let attachment;',
  '    if (useStream) {',
  "      const baseUrl = window.SummonHub?.apiPath?.('/api/attachments', nodeId) || '/api/attachments';",
  "      const sep = baseUrl.includes('?') ? '&' : '?';",
  "      const targetUrl = `${baseUrl}${sep}name=${encodeURIComponent(item.name || 'attachment')}`;",
  '      const response = await fetch(targetUrl, {',
  "        method: 'POST',",
  '        headers: {',
  "          'X-Summon-Protocol': String(protocolVersion),",
  "          'X-Summon-Client-Id': item.key,",
  "          'Content-Type': mimeType,",
  "          'X-Attachment-Name': encodeURIComponent(item.name || 'attachment'),",
  '        },',
  '        body: item.file,',
  '      });',
  '      const data = await response.json().catch(() => ({}));',
  '      if (!response.ok) throw new Error(data?.error?.message || data?.error || `附件上传失败（${response.status}）`);',
  '      attachment = data;',
].join('\n');

const streamUploadNodeUrlAndFramingSafetyLite = [
  '    const maxMb = Number(window.SummonHub?.state?.maxUploadMb) || Math.round(attachmentMaxBytes / (1024 * 1024));',
  '    if (item.file.size > maxMb * 1024 * 1024) throw new Error(`文件超过中枢 ${maxMb} MB 上传限制`);',
  "    const mimeType = item.file.type || 'application/octet-stream';",
  '    const useStream = item.file.size > attachmentStreamThreshold || /^(?:video|audio)\\//i.test(mimeType);',
  '    let attachment;',
  '    if (useStream) {',
  "      const baseUrl = window.SummonHub.apiPath('/api/attachments', nodeId);",
  "      const sep = baseUrl.includes('?') ? '&' : '?';",
  "      const targetUrl = `${baseUrl}${sep}name=${encodeURIComponent(item.name || 'attachment')}`;",
  "      const streamContentType = /^application\\/json\\b/i.test(mimeType) ? 'application/octet-stream' : mimeType;",
  '      const response = await fetch(targetUrl, {',
  "        method: 'POST',",
  '        headers: {',
  "          'X-Summon-Protocol': String(protocolVersion),",
  "          'X-Summon-Client-Id': item.key,",
  "          'Content-Type': streamContentType,",
  "          'X-Attachment-Name': encodeURIComponent(item.name || 'attachment'),",
  '        },',
  '        body: item.file,',
  '      });',
  '      const data = await response.json().catch(() => ({}));',
  "      if (response.status === 401 || (response.status === 409 && data?.code === 'session_changed')) {",
  '        void window.SummonHub?.handleUnauthorized?.();',
  "        throw new Error('请重新登录 Summon Bot 账号');",
  '      }',
  '      if (response.status === 413) throw new Error(data?.error?.message || data?.error || `文件超过中枢 ${maxMb} MB 上传上限`);',
  '      if (!response.ok) throw new Error(data?.error?.message || data?.error || `附件上传失败（${response.status}）`);',
  '      attachment = data;',
].join('\n');

// Enforce Hub maxUploadMb (20 MiB) & raw binary stream upload in app/attachments.js.
export function limitUploads(code, label) {
  let out = code;
  out = replaceExactOnce(
    out,
    label,
    'dynamic-hub-max-upload-size-check',
    '    if (file.size > attachmentMaxBytes) { toast(`${file.name} 超过 100 MB，请选择小一些的文件。`, true); continue; }',
    [
      '    const maxMb = Number(window.SummonHub?.state?.maxUploadMb) || Math.round(attachmentMaxBytes / (1024 * 1024));',
      '    const maxBytes = maxMb * 1024 * 1024;',
      '    if (file.size > maxBytes) { toast(`${file.name} 超过中枢 ${maxMb} MB 上传上限，请选择小一些的文件。`, true); continue; }',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'stream-upload-node-url-and-framing-safety',
    streamUploadNodeUrlAndFramingSafetySource,
    streamUploadNodeUrlAndFramingSafetyLite,
  );
  return out;
}

// Update native file drop size message in app/editor-events.js (consistent 20 MB copy).
export function updateDropLimit(code, label) {
  return replaceExactOnce(
    code,
    label,
    'drop-max-bytes-copy',
    "      toast(`${meta?.name || '文件'} 超过 100 MB，请选择小一些的文件。`, true);",
    "      toast(`${meta?.name || '文件'} 超过中枢 20 MB 上传上限，请选择小一些的文件。`, true);",
  );
}

// Route open-attachment through in-app SummonLitePreview (no window.open('_blank')) in app/actions/room.js.
export function openAttachment(code, label) {
  return replaceExactOnce(
    code,
    label,
    'in-app-attachment-preview',
    [
      "  async 'open-attachment'({ element }) {",
      "    const url = element?.dataset?.url || '';",
      "    const view = element?.dataset?.view || '';",
      "    const fileId = element?.dataset?.fileId || '';",
      "    const name = element?.dataset?.name || 'file';",
      '    if (window.SummonDesktop?.openAttachment && url) {',
      '      try {',
      '        await window.SummonDesktop.openAttachment({ url, name });',
      '      } catch (error) {',
      "        const message = String(error?.message || '').replace(/^Error invoking remote method '[^']+':\\s*(?:Error:\\s*)?/i, '').trim();",
      "        toast(message || '无法使用默认程序打开文件', true);",
      '      }',
      '      return;',
      '    }',
      "    if (fileId) return openReference({ kind: 'file', id: fileId });",
      "    if (view) { window.open(view, '_blank', 'noopener,noreferrer'); return; }",
      "    if (url) { window.open(url, '_blank', 'noopener,noreferrer'); return; }",
      '    return;',
      '  },',
    ].join('\n'),
    [
      "  async 'open-attachment'({ element }) {",
      "    const url = element?.dataset?.url || '';",
      "    const view = element?.dataset?.view || '';",
      "    const fileId = element?.dataset?.fileId || '';",
      "    const name = element?.dataset?.name || 'file';",
      '    if (window.SummonLitePreview?.openAttachment) {',
      '      return window.SummonLitePreview.openAttachment({ url, view, fileId, name, openReference });',
      '    }',
      "    if (fileId) return openReference({ kind: 'file', id: fileId });",
      '  },',
    ].join('\n'),
  );
}

const workspaceFileInAppPreviewAndDirectDownloadLite = [
  "    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.apng']);",
  "    const videoExts = new Set(['.mp4', '.webm', '.mov', '.m4v']);",
  "    const audioExts = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac']);",
  "    const textExts = new Set(['.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.htm', '.svg', '.xml', '.yml', '.yaml', '.csv', '.py', '.sh', '.ps1', '.swift', '.kt', '.java', '.go', '.rs', '.c', '.h', '.cpp', '.sql', '.log', '.toml', '.ini', '.env']);",
  "    let previewHtml = '';",
  '    if (imageExts.has(ext)) {',
  '      previewHtml = `<div class="ws-preview-box"><img class="ws-preview-image" src="${esc(previewUrl)}" alt="${esc(fileName)}"></div>`;',
  '    } else if (videoExts.has(ext)) {',
  '      previewHtml = `<div class="lite-preview-media"><video controls preload="metadata" src="${esc(downloadUrl)}"></video></div>`;',
  '    } else if (audioExts.has(ext)) {',
  '      previewHtml = `<div class="lite-preview-media"><audio controls preload="metadata" src="${esc(downloadUrl)}"></audio></div>`;',
  '    } else if (textExts.has(ext) && contentLength <= 262144) {',
  '      try {',
  '        const res = await fetch(previewUrl);',
  '        if (res.ok) previewHtml = `<pre class="execution-output ws-preview-text">${esc(await res.text())}</pre>`;',
  '      } catch {}',
  '    }',
  "    return openModal('远端工作区活文件', ws?.name || ref.workspace_id,",
  '      `<p><strong>${esc(fileName)}</strong></p><p><small>${esc(ref.path)}</small></p>` +',
  '      previewHtml +',
  '      `<div class="lite-preview-actions">',
  '         <a class="primary-button" href="${esc(downloadUrl)}" download="${esc(fileName)}">下载到当前电脑</a>',
  '       </div>`);',
].join('\n');

// Workspace live-file preview & direct same-origin /nodes/... <a download> in app/references.js.
export function previewReference(code, label) {
  return replaceExactOnce(
    code,
    label,
    'workspace-file-in-app-preview-and-direct-download',
    [
      "    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);",
      "    const textExts = new Set(['.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.htm', '.xml', '.yml', '.yaml', '.csv', '.py', '.sh', '.ps1', '.swift', '.kt', '.java', '.go', '.rs', '.c', '.h', '.cpp', '.sql', '.log', '.toml', '.ini', '.env']);",
      "    let previewHtml = '';",
      '    if (imageExts.has(ext)) {',
      '      previewHtml = `<div class="ws-preview-box"><img class="ws-preview-image" src="${esc(previewUrl)}" alt="${esc(fileName)}"></div>`;',
      '    } else if (textExts.has(ext) && contentLength <= 131072) {',
      '      try {',
      '        const res = await fetch(previewUrl);',
      '        if (res.ok) previewHtml = `<pre class="execution-output ws-preview-text">${esc(await res.text())}</pre>`;',
      '      } catch {}',
      '    }',
      "    return openModal('工作区活文件', ws?.name || ref.workspace_id,",
      '      `<p><strong>${esc(fileName)}</strong></p><p><small>${esc(ref.path)}</small></p>` +',
      '      previewHtml +',
      '      `<div style="display:flex;gap:10px;margin-top:14px">',
      '         <a class="primary-button" href="${esc(previewUrl)}" target="_blank" rel="noopener noreferrer">新标签页预览</a>',
      '         <a class="secondary-button" href="${esc(downloadUrl)}" download="${esc(fileName)}">流式下载</a>',
      '       </div>`);',
    ].join('\n'),
    workspaceFileInAppPreviewAndDirectDownloadLite,
  );
}

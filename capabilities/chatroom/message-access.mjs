import { fail } from '../shared/validation.mjs';
import { identity } from '../platform/contract.mjs';
import { enrichAttachmentMedia, references, rowMessage } from './message-data.mjs';

// Opening a group never reuses an existing room's attachment grant.
export class MessageAccess {
  constructor({ store, attachments, messageRow, currentUserName, deletedName, platformFile, checkShare, commitShare = null }) {
    this.store = store;
    this.attachments = attachments;
    this.messageRow = messageRow;
    this.currentUserName = currentUserName;
    this.deletedName = deletedName;
    this.platformFile = platformFile;
    this.checkShare = checkShare;
    this.commitShare = commitShare;
    this.attachmentMessages = store.db.prepare(`
      SELECT DISTINCT json_extract(records.data,'$.roomId') AS roomId
      FROM records,json_each(records.data,'$.attachments') AS attachment
      WHERE records.kind='messages' AND json_extract(attachment.value,'$.id')=?
        AND COALESCE(json_extract(attachment.value,'$.grants_room_access'),1)=1
    `);
  }

  project(row, userName = this.currentUserName()) {
    const message = rowMessage(row, userName);
    if (!message) return null;
    if (!message.senderName && message.senderId && message.senderId !== 'user' && message.senderId !== 'system') {
      const live = this.store.get('platform-bots', message.senderId);
      message.senderName = live?.name || this.deletedName(message.senderId) || null;
    }
    message.attachments = message.attachments.map(file => {
      if (!file.url) return file;
      if (file.url.startsWith('/api/files/')) {
        const stored = this.platformFile(file.id);
        return stored ? file : { ...file, unavailable: true };
      }
      const stored = this.attachments.find(file.id);
      return stored ? file : { ...file, unavailable: true };
    });
    return message;
  }

  assertShareable(ref, room, actor, members = room.members) {
    if (ref.kind === 'event') {
      const message = rowMessage(this.messageRow.get(ref.id), this.currentUserName());
      if (message?.roomId === room.id) return message;
    }
    return this.checkShare(ref, { actor, room, members });
  }

  commitShares(refs, room, actor, members = room?.members) {
    if (!this.commitShare || !room?.id || !Array.isArray(refs) || !refs.length) return;
    for (const ref of refs) {
      if (!ref || typeof ref !== 'object') continue;
      this.commitShare(ref, { actor, room, members });
    }
  }

  attachmentRooms(id) {
    return this.attachmentMessages.all(id).map(row => this.store.get('rooms', row.roomId)).filter(Boolean);
  }

  resolveAttachments(input, actor, room, { existingRoomId, members }) {
    const attachmentRefs = references(input.attachments, '附件', 'file');
    return this.attachments.resolve(attachmentRefs, (ref, file) => {
      const sameRoom = existingRoomId !== undefined && this.attachmentRooms(ref.id).some(source => source.id === existingRoomId);
      const owned = file?.ownerId === actor;
      if (file && (sameRoom || owned)) return { ...this.attachments.project(file), grants_room_access: true };
      const sharedFile = this.assertShareable(ref, room, actor, members);
      if (file) return { ...this.attachments.project(file), grants_room_access: false };
      if (!sharedFile?.name && !sharedFile?.path) fail('附件不存在', 404);
      return enrichAttachmentMedia({
        id: ref.id,
        ref,
        name: sharedFile.name ?? sharedFile.path,
        size: sharedFile.size,
        ...(sharedFile.revision !== undefined ? { revision: sharedFile.revision } : {}),
        url: sharedFile.url || `/api/files/${encodeURIComponent(ref.id)}/download`,
      });
    });
  }

  sharedWith(raw, actorId) {
    return Array.isArray(raw.shared_rooms) && raw.shared_rooms.some(rid => {
      const sharedRoom = this.store.get('rooms', rid);
      return sharedRoom && (actorId === 'user' || sharedRoom.members.includes(actorId));
    });
  }

  requireAttachment(id, actor) {
    const principal = identity(actor);
    const actorId = principal.id;
    const file = this.attachments.get(id);
    const owned = file.ownerId === actorId || principal.kind === 'user';
    const rooms = this.attachmentRooms(id);
    const shared = rooms.some(room =>
      room.members.includes(actorId) || (principal.kind === 'bot' && room.mode === 'group'),
    );
    if (!owned && !shared) fail('无权读取这个附件', 403);
    return file;
  }
}

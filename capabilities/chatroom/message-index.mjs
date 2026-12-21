import { visibleToUserMessage } from './message-data.mjs';

// Statements read by the timeline, direct event lookup, replies and client-id replay.
export class MessageIndex {
  constructor(db) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS records_room ON records(kind,json_extract(data,'$.roomId'),created_at);
      CREATE INDEX IF NOT EXISTS room_message_sequence ON records(kind) WHERE kind='messages';
      CREATE INDEX IF NOT EXISTS room_message_updated ON records(json_extract(data,'$.roomId'),updated_at) WHERE kind='messages';
      CREATE INDEX IF NOT EXISTS records_message_client ON records(
        json_extract(data,'$.roomId'),json_extract(data,'$.senderId'),json_extract(data,'$.clientId')
      ) WHERE kind='messages' AND json_extract(data,'$.clientId') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS records_room_summary ON records(
        json_extract(data,'$.roomId'),json_extract(data,'$.messageId')
      ) WHERE kind='room-message-summaries';
      CREATE INDEX IF NOT EXISTS records_room_reply ON records(
        json_extract(data,'$.roomId'),json_extract(data,'$.senderId'),json_extract(data,'$.replyTo')
      ) WHERE kind='messages' AND json_extract(data,'$.replyTo') IS NOT NULL;
    `);
    this.roomMessages = db.prepare(`
      SELECT rowid AS sequence,data FROM records
      WHERE kind='messages' AND json_extract(data,'$.roomId')=? ORDER BY created_at,rowid
    `);
    this.messagePage = db.prepare(`
      SELECT rowid AS sequence,data FROM records
      WHERE kind='messages' AND json_extract(data,'$.roomId')=?
        AND COALESCE(json_extract(data,'$.card.private_to_user'),0)!=1
        AND (? IS NULL OR (created_at,rowid)<(?,?))
      ORDER BY created_at DESC,rowid DESC LIMIT ?
    `);
    this.userMessagePage = db.prepare(`
      SELECT rowid AS sequence,data FROM records
      WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND ${visibleToUserMessage}
        AND json_extract(data,'$.foldedIntoRoomId') IS NULL
        AND (? IS NULL OR (created_at,rowid)<(?,?))
      ORDER BY created_at DESC,rowid DESC LIMIT ?
    `);
    this.latestMessage = db.prepare(`
      SELECT rowid AS sequence,data FROM records
      WHERE kind='messages' AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.promptResponse') IS NULL
        AND json_extract(data,'$.foldedIntoRoomId') IS NULL
        AND ${visibleToUserMessage}
      ORDER BY created_at DESC,rowid DESC LIMIT 1
    `);
    this.messageRow = db.prepare("SELECT rowid AS sequence,created_at,data FROM records WHERE kind='messages' AND id=?");
    this.sentReply = db.prepare(`SELECT rowid AS sequence,data FROM records WHERE kind='messages'
      AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.senderId')=? AND json_extract(data,'$.replyTo')=?
      ORDER BY rowid LIMIT 1`);
    this.replies = db.prepare(`SELECT rowid AS sequence,data FROM records WHERE kind='messages'
      AND json_extract(data,'$.roomId')=? AND (json_extract(data,'$.replyTo')=? OR json_extract(data,'$.originMessageId')=?)
      ORDER BY rowid`);
    this.messageByClient = db.prepare(`
      SELECT rowid AS sequence,data FROM records WHERE kind='messages'
      AND json_extract(data,'$.roomId')=? AND json_extract(data,'$.senderId')=? AND json_extract(data,'$.clientId')=?
      ORDER BY created_at,rowid LIMIT 1
    `);
  }

  page(roomId, before, limit, visibleOnly) {
    const query = visibleOnly ? this.userMessagePage : this.messagePage;
    return query.all(roomId, before?.sequence ?? null, before?.created_at ?? null, before?.sequence ?? null, limit + 1);
  }
}

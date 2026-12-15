import { MAX_INITIAL_ITEMS, botCacheKey, botRoleBadge, botRoleOrder, ctx, cv } from './state.js';

function collectData() {
  const { state } = ctx;
  const allBots = [...(state.bots || []), ...(state.archivedBots || [])];
  const botMap = new Map(allBots.map(b => [b.id, b]));
  const activeRooms = (state.rooms || []).filter(r => r.mode === 'group' && !r.archived_at);
  const archivedRooms = [
    ...(state.archivedRooms || []).filter(r => r.mode === 'group'),
    ...(state.rooms || []).filter(r => r.mode === 'group' && r.archived_at),
  ];
  const allExecutions = state.executions || [];
  const allFiles = state.files || [];

  const { execsByRoom, execsByRoomBot, orphanExecs } = indexExecutions(allExecutions);

  // Index files by roomId and botId
  const filesByRoom = new Map();
  const filesByBot = new Map();
  const deletedRoomFiles = [];
  for (const file of allFiles) {
    if (file.deleted_room) {
      deletedRoomFiles.push(file);
    } else if (file.space?.kind === 'room') {
      if (!filesByRoom.has(file.space.id)) filesByRoom.set(file.space.id, []);
      filesByRoom.get(file.space.id).push(file);
    } else if (file.space?.kind === 'bot') {
      if (!filesByBot.has(file.space.id)) filesByBot.set(file.space.id, []);
      filesByBot.get(file.space.id).push(file);
    }
  }

  // Merge room_files when /api/files hasn't returned them yet
  const mergeFiles = (primary = [], fallback = []) => {
    const map = new Map();
    for (const f of [...primary, ...fallback]) {
      if (f?.id && !map.has(f.id)) map.set(f.id, f);
    }
    return [...map.values()];
  };

  // Find bots not in any active group
  const activeBotIds = new Set();
  for (const room of activeRooms) {
    for (const id of room.members || []) if (id !== 'user') activeBotIds.add(id);
  }
  const unassignedBots = (state.bots || []).filter(b => !activeBotIds.has(b.id));
  const archivedBots = state.archivedBots || [];

  // Sort active rooms: live executions first, then recent activity
  const sortedActiveRooms = [...activeRooms].sort((a, b) => {
    const aLive = (execsByRoom.get(a.id) || []).some(e => ctx.LIVE_EXEC_STATUSES.has(e.status)) ? 0 : 1;
    const bLive = (execsByRoom.get(b.id) || []).some(e => ctx.LIVE_EXEC_STATUSES.has(e.status)) ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;
    return String(b.lastMessage?.createdAt || b.updatedAt || '').localeCompare(String(a.lastMessage?.createdAt || a.updatedAt || ''));
  });

  return {
    botMap,
    activeRooms: sortedActiveRooms,
    archivedRooms,
    execsByRoom,
    execsByRoomBot,
    orphanExecs,
    filesByRoom,
    filesByBot,
    deletedRoomFiles,
    unassignedBots,
    archivedBots,
    mergeFiles,
  };
}

function buildBotNode(room, bot, data) {
  const roomId = room ? room.id : '__unassigned__';
  const nodeId = `bot:${roomId}:${bot.id}`;
  const execs = room
    ? (data.execsByRoomBot.get(`${room.id}::${bot.id}`) || [])
    : data.orphanExecs.filter(e => (e.execution_actor?.id || e.bot_id) === bot.id);
  const cachedDetail = cv.botDetailsCache.get(botCacheKey(bot.id))?.detail;
  const allMems = bot.memory_items || cachedDetail?.memory_items || [];
  const mems = room
    ? allMems.filter(m => {
        const scopes = Array.isArray(m.applies_to) ? m.applies_to : [];
        if (!scopes.length) return true;
        return scopes.some(s => s.kind === 'bot' || (s.kind === 'room' && s.id === room.id));
      })
    : allMems;
  const privateFiles = data.filesByBot.get(bot.id) || [];
  const liveExecs = execs.filter(e => ctx.LIVE_EXEC_STATUSES.has(e.status));
  const needsInput = execs.some(e => ['needs_input', 'awaiting_input'].includes(e.status));

  const categories = [];
  if (execs.length) {
    categories.push(executionCategory(room, roomId, bot, execs, liveExecs, needsInput));
  }
  if (mems.length) {
    categories.push(memoryCategory(room, roomId, bot, mems));
  }
  if (privateFiles.length) {
    categories.push(fileCategory(room, roomId, bot, privateFiles));
  }

  return {
    id: nodeId,
    kind: 'bot',
    w: 266,
    h: 88,
    live: liveExecs.length > 0,
    data: {
      bot,
      room,
      badge: botRoleBadge(room, bot),
      execCount: execs.length,
      liveCount: liveExecs.length,
      needsInput,
      memCount: mems.length,
      fileCount: privateFiles.length,
    },
    children: categories,
  };
}

function buildRoomNode(room, data) {
  const nodeId = `room:${room.id}`;
  const members = (room.members || [])
    .filter(id => id !== 'user')
    .map(id => data.botMap.get(id))
    .filter(Boolean)
    .sort((a, b) => botRoleOrder(room, a) - botRoleOrder(room, b));
  const roomFiles = data.mergeFiles(data.filesByRoom.get(room.id), room.room_files);
  const roomExecs = data.execsByRoom.get(room.id) || [];
  const liveCount = roomExecs.filter(e => ctx.LIVE_EXEC_STATUSES.has(e.status)).length;

  const children = members.map(bot => buildBotNode(room, bot, data));
  if (roomFiles.length) {
    const catId = `cat:rfiles:${room.id}`;
    const showAll = cv.showAll.has(catId);
    const visible = showAll ? roomFiles : roomFiles.slice(0, MAX_INITIAL_ITEMS);
    const fileChildren = visible.map(file => ({
      id: `file:${catId}:${file.id}`,
      kind: 'file',
      w: 256,
      h: 68,
      data: { file, room, scope: 'room' },
      children: [],
    }));
    if (!showAll && roomFiles.length > MAX_INITIAL_ITEMS) {
      fileChildren.push({
        id: `more:${catId}`,
        kind: 'more',
        w: 196,
        h: 44,
        data: { targetId: catId, remaining: roomFiles.length - MAX_INITIAL_ITEMS },
        children: [],
      });
    }
    children.push({
      id: catId,
      kind: 'category',
      w: 224,
      h: 58,
      data: { catType: 'rfiles', icon: 'knowledge', title: '群共享资料', count: roomFiles.length },
      children: fileChildren,
    });
  }

  return {
    id: nodeId,
    kind: 'room',
    w: 282,
    h: 88,
    live: liveCount > 0,
    data: {
      room,
      memberCount: members.length,
      execCount: roomExecs.length,
      liveCount,
      fileCount: roomFiles.length,
    },
    children,
  };
}

function buildTree() {
  const data = collectData();
  const roots = data.activeRooms.map(room => buildRoomNode(room, data));

  const archiveChildren = [];
  for (const room of data.archivedRooms) {
    archiveChildren.push(buildRoomNode(room, data));
  }
  for (const bot of [...data.unassignedBots, ...data.archivedBots]) {
    archiveChildren.push(buildBotNode(null, bot, data));
  }
  if (data.deletedRoomFiles.length) {
    const catId = 'cat:deleted-files';
    archiveChildren.push({
      id: catId,
      kind: 'category',
      w: 224,
      h: 58,
      data: { catType: 'dfiles', icon: 'archive', title: '已删群资料', count: data.deletedRoomFiles.length },
      children: data.deletedRoomFiles.slice(0, MAX_INITIAL_ITEMS).map(file => ({
        id: `file:${catId}:${file.id}`,
        kind: 'file',
        w: 256,
        h: 68,
        data: { file, scope: 'deleted' },
        children: [],
      })),
    });
  }

  if (archiveChildren.length) {
    roots.push({
      id: 'bucket:archive',
      kind: 'archive-bucket',
      w: 282,
      h: 68,
      data: {
        archivedRooms: data.archivedRooms.length,
        otherBots: data.unassignedBots.length + data.archivedBots.length,
        deletedFiles: data.deletedRoomFiles.length,
      },
      children: archiveChildren,
    });
  }

  return roots;
}

function indexExecutions(allExecutions) {
  // Index executions by roomId and botId
  const execsByRoom = new Map();
  const execsByRoomBot = new Map();
  const orphanExecs = [];
  for (const ex of allExecutions) {
    const rId = ex.space?.kind === 'room' ? ex.space.id : null;
    const bId = ex.execution_actor?.id || ex.bot_id || null;
    if (rId) {
      if (!execsByRoom.has(rId)) execsByRoom.set(rId, []);
      execsByRoom.get(rId).push(ex);
      if (bId) {
        const k = `${rId}::${bId}`;
        if (!execsByRoomBot.has(k)) execsByRoomBot.set(k, []);
        execsByRoomBot.get(k).push(ex);
      }
    } else {
      orphanExecs.push(ex);
    }
  }
  const sortExecs = list => list.sort((a, b) => {
    const aLive = ctx.LIVE_EXEC_STATUSES.has(a.status) ? 0 : 1;
    const bLive = ctx.LIVE_EXEC_STATUSES.has(b.status) ? 0 : 1;
    if (aLive !== bLive) return aLive - bLive;
    return String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || ''));
  });
  for (const list of execsByRoom.values()) sortExecs(list);
  for (const list of execsByRoomBot.values()) sortExecs(list);
  sortExecs(orphanExecs);
  return { execsByRoom, execsByRoomBot, orphanExecs };
}

function executionCategory(room, roomId, bot, execs, liveExecs, needsInput) {
  const catId = `cat:execs:${roomId}:${bot.id}`;
  const showAll = cv.showAll.has(catId);
  const visible = showAll ? execs : execs.slice(0, MAX_INITIAL_ITEMS);
  const execChildren = visible.map(ex => {
    const key = ctx.refKey(ex.execution_ref);
    return {
      id: `exec:${roomId}:${bot.id}:${key}`,
      kind: 'execution',
      w: 304,
      h: 92,
      data: { exec: ex, room, bot },
      live: ctx.LIVE_EXEC_STATUSES.has(ex.status),
      children: [],
    };
  });
  if (!showAll && execs.length > MAX_INITIAL_ITEMS) {
    execChildren.push({
      id: `more:${catId}`,
      kind: 'more',
      w: 196,
      h: 44,
      data: { targetId: catId, remaining: execs.length - MAX_INITIAL_ITEMS },
      children: [],
    });
  }
  return {
    id: catId,
    kind: 'category',
    w: 224,
    h: 58,
    live: liveExecs.length > 0,
    data: {
      catType: 'execs',
      icon: 'computer',
      title: '执行对话',
      count: execs.length,
      liveCount: liveExecs.length,
      needsInput,
    },
    children: execChildren,
  };
}

function memoryCategory(room, roomId, bot, mems) {
  const catId = `cat:mems:${roomId}:${bot.id}`;
  const showAll = cv.showAll.has(catId);
  const visible = showAll ? mems : mems.slice(0, MAX_INITIAL_ITEMS);
  const memChildren = visible.map((mem, idx) => ({
    id: `mem:${roomId}:${bot.id}:${mem.id || idx}`,
    kind: 'memory',
    w: 284,
    h: 84,
    data: { memory: mem, room, bot },
    children: [],
  }));
  if (!showAll && mems.length > MAX_INITIAL_ITEMS) {
    memChildren.push({
      id: `more:${catId}`,
      kind: 'more',
      w: 196,
      h: 44,
      data: { targetId: catId, remaining: mems.length - MAX_INITIAL_ITEMS },
      children: [],
    });
  }
  return {
    id: catId,
    kind: 'category',
    w: 224,
    h: 58,
    data: { catType: 'mems', icon: 'spark', title: '沉淀记忆', count: mems.length },
    children: memChildren,
  };
}

function fileCategory(room, roomId, bot, privateFiles) {
  const catId = `cat:bfiles:${roomId}:${bot.id}`;
  const showAll = cv.showAll.has(catId);
  const visible = showAll ? privateFiles : privateFiles.slice(0, MAX_INITIAL_ITEMS);
  const fileChildren = visible.map(file => ({
    id: `file:${catId}:${file.id}`,
    kind: 'file',
    w: 256,
    h: 68,
    data: { file, room, bot, scope: 'bot' },
    children: [],
  }));
  if (!showAll && privateFiles.length > MAX_INITIAL_ITEMS) {
    fileChildren.push({
      id: `more:${catId}`,
      kind: 'more',
      w: 196,
      h: 44,
      data: { targetId: catId, remaining: privateFiles.length - MAX_INITIAL_ITEMS },
      children: [],
    });
  }
  return {
    id: catId,
    kind: 'category',
    w: 224,
    h: 58,
    data: { catType: 'bfiles', icon: 'knowledge', title: '私有资料', count: privateFiles.length },
    children: fileChildren,
  };
}

export { buildTree };

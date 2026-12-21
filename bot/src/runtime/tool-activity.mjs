export function compactActivityText(value, maxLen = 44) {
  if (typeof value !== 'string') return null;
  const text = value
    .replace(/\[([^\]\r\n]+)\]\([^)\r\n]*\)/g, '$1')
    .replace(/\[([^\]\r\n]{1,40})$/g, '$1')
    .replace(/(?:^|\s)#{1,6}\s+/g, ' ')
    .replace(/(?:^|\s)[-*•]\s+/g, ' ')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[。！？!?,，；;…\.]+$/u, '');
  if (!text) return null;
  return text.length > maxLen ? `${text.slice(0, maxLen - 1)}…` : text;
}

export function ensureDoingText(value, maxLen = 44) {
  return compactActivityText(value, maxLen);
}

function shortPathLabel(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim().replace(/[\\/]+$/, '');
  if (!cleaned) return '';
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return compactActivityText(parts.at(-1) || cleaned, 22) || '';
}

export function describeToolActivity(name, args = {}, platform = null) {
  switch (name) {
    case 'configure_room': {
      if (args.attached_workspaces !== undefined) {
        const list = Array.isArray(args.attached_workspaces) ? args.attached_workspaces : [];
        if (!list.length) return '正在解绑附属工作区';
        const labels = list.slice(0, 2).map(item => {
          const rawWs = typeof item === 'string' ? item : item?.id;
          const wsRecord = rawWs && platform?.store?.get('platform-workspaces', rawWs);
          return compactActivityText(wsRecord?.name || shortPathLabel(wsRecord?.path || rawWs || ''), 16);
        }).filter(Boolean);
        const suffix = list.length > 2 ? ` 等 ${list.length} 个` : '';
        return labels.length ? `正在绑定附属工作区 ${labels.join('、')}${suffix}` : '正在绑定附属工作区';
      }
      if (args.add_members?.length || args.remove_members?.length) return '正在调整群成员';
      if (args.title) return '正在更新群名称';
      if (args.pin_add?.length || args.pin_remove?.length) return '正在更新群置顶';
      return '正在更新群配置';
    }
    case 'open_session': {
      if (args.work_summary) return ensureDoingText(args.work_summary, 44);
      const engine = typeof args.engine === 'string' ? args.engine.trim() : '';
      if (engine === 'exec') {
        const label = args.input?.script || 'exec';
        return `正在执行 ${compactActivityText(label, 22)}`;
      }
      if (engine && engine !== 'pi') {
        return `正在通过 ${compactActivityText(engine, 18)} 执行任务`;
      }
      return '正在启动执行任务';
    }
    case 'configure_session':
      return args.work_summary ? ensureDoingText(args.work_summary, 44) : '正在更新任务状态';
    case 'update_task':
      return args.title ? `正在更新任务：${compactActivityText(args.title, 26)}` : '正在更新任务状态与步骤';
    case 'send_input':
      return args.kind === 'reply' ? '正在回应执行请求' : '正在向执行会话发送指令';
    case 'stop_session':
      return '正在停止执行任务';
    case 'find': {
      const kind = args.kind;
      if (kind === 'workspace') return '正在查找工作区';
      if (kind === 'file') return args.query ? `正在搜索资料 ${compactActivityText(args.query, 18)}` : '正在查找资料';
      if (kind === 'bot') return '正在查看成员列表';
      if (kind === 'engine') return '正在查看工作引擎';
      if (kind === 'capability') return '正在查看平台能力';
      if (kind === 'knowledge') return args.query ? `正在检索共享笔记 ${compactActivityText(args.query, 18)}` : '正在查看共享知识库';
      if (kind === 'execution') return '正在查看执行状态';
      if (kind === 'event') return '正在检索群记录';
      if (kind === 'wakeup') return '正在查看提醒规则';
      return '正在检索信息';
    }
    case 'read': {
      const refKind = args.ref?.kind;
      if (refKind === 'workspace') {
        if (args.path) return `正在读取 ${shortPathLabel(args.path)}`;
        if (args.directory) return `正在查看目录 ${shortPathLabel(args.directory)}`;
        return '正在查看工作区目录';
      }
      if (refKind === 'file') return '正在读取资料';
      if (refKind === 'session' || refKind === 'conversation') return '正在查看执行输出';
      if (refKind === 'event') return '正在查看消息详情';
      if (refKind === 'bot') return args.path ? `正在读取 ${shortPathLabel(args.path)}` : '正在查看成员配置';
      if (refKind === 'engine') return args.path ? `正在读取工作引擎 ${shortPathLabel(args.path)}` : '正在查看工作引擎';
      if (refKind === 'capability') return args.path ? `正在读取能力文件 ${shortPathLabel(args.path)}` : '正在读取能力说明';
      if (refKind === 'knowledge') return `正在读取共享笔记 ${shortPathLabel(args.path || args.ref?.id || '')}`;
      if (refKind === 'room') return '正在读取群信息';
      return '正在读取内容';
    }
    case 'save_file': {
      const target = shortPathLabel(args.path || args.name || '');
      return target ? `正在写入 ${target}` : '正在保存资料';
    }
    case 'create_bot':
      return args.name ? `正在创建成员 ${compactActivityText(args.name, 16)}` : '正在创建成员';
    case 'configure_bot':
      return args.name ? `正在更新成员名称为 ${compactActivityText(args.name, 16)}` : '正在更新成员配置';
    case 'create_room':
      return '正在创建会话';
    case 'set_wakeup':
      return args.remove ? '正在删除提醒与订阅' : '正在设置提醒与订阅';
    case 'configure_workspace':
      return args.remove ? '正在移除工作目录' : args.name ? `正在登记工作目录 ${compactActivityText(args.name, 16)}` : '正在登记工作目录';
    case 'manage_settings': {
      switch (args.action) {
        case 'get': return '正在查看系统设置';
        case 'update_profile': return '正在更新用户资料';
        case 'update_ui_preferences': return '正在调整界面外观与显示';
        case 'import_local_subscription': return `正在导入本机 ${args.kind === 'grok' ? 'Grok' : 'Codex'} 订阅`;
        case 'save_model_connection': return '正在保存聊天模型连接';
        case 'set_active_model': return '正在切换默认聊天模型';
        case 'remove_model_connection': return '正在移除聊天模型连接';
        case 'test_model_connection': return '正在测试模型连接连通性';
        case 'discover_model_choices': return '正在拉取模型目录';
        case 'start_model_oauth': return '正在发起订阅授权';
        case 'check_model_oauth': return '正在检查订阅授权进度';
        case 'cancel_model_oauth': return '正在取消订阅授权';
        case 'refresh_usage': return '正在刷新模型与引擎额度';
        case 'set_model_routing': return '正在更新模型与引擎分配';
        case 'auto_recommend_models': return '正在自动推荐模型配置';
        case 'set_engine_enabled': return args.enabled === false ? `正在停用工作引擎 ${args.engine_id || ''}`.trim() : `正在启用工作引擎 ${args.engine_id || ''}`.trim();
        case 'save_acp_engine': return `正在保存 ACP 工作引擎 ${args.name || args.engine_id || args.command || ''}`.trim();
        case 'remove_engine': return `正在移除工作引擎 ${args.engine_id || ''}`.trim();
        case 'discover_engine_models': return `正在刷新工作引擎模型列表`;
        case 'check_work_engine': return `正在自检工作工具 ${args.engine_id || ''}`.trim();
        case 'record_capability_memory': return args.discover ? '正在发现本机工具与能力' : '正在更新本机活经验与能力记录';
        case 'list_env_keys': return '正在查看本机凭据键名';
        case 'delete_env_key': return `正在删除凭据 ${args.env_name || ''}`.trim();
        default: return '正在调整系统设置';
      }
    }
    case 'manage_hub': {
      if (args.action === 'status') return '正在检查云端中枢状态';
      if (args.action === 'login' || args.action === 'register') return '正在连接云端中枢';
      if (args.action === 'disconnect') return '正在断开云端中枢';
      if (args.action === 'rename_node') return '正在修改本机名称';
      if (args.action === 'list_devices') return '正在查看已登录设备';
      if (args.action === 'revoke_device') return '正在下线指定设备';
      return '正在管理云端中枢';
    }
    case 'manage_update': {
      if (args.action === 'status') return '正在查看本机更新状态';
      if (args.action === 'check') return '正在检查 Summon Bot 新版本';
      if (args.action === 'download') return '正在后台下载新版安装包';
      if (args.action === 'install') return '正在安排本机自更新';
      return '正在处理本机更新';
    }
    case 'manage_webhooks': {
      if (args.action === 'list') return '正在查看本群入站钩子';
      if (args.action === 'create') return args.name ? `正在创建入站钩子 ${compactActivityText(args.name, 16)}` : '正在创建入站钩子';
      if (args.action === 'update') return '正在更新入站钩子配置';
      if (args.action === 'rotate') return '正在轮换入站钩子 Token';
      if (args.action === 'delete') return '正在删除入站钩子';
      if (args.action === 'test') return '正在测试入站钩子连通性';
      if (args.action === 'logs') return '正在查看入站钩子触发记录';
      return '正在管理入站钩子';
    }
    case 'record_memory': {
      const topic = args.topic ? `「${compactActivityText(args.topic, 18)}」` : '';
      if (args.remove === true) return `正在清理记忆槽位${topic}`;
      if (args.scope === 'host_experience') return `正在更新全局活经验${topic}`;
      if (args.scope === 'host_profile') return `正在更新个人画像${topic}`;
      return `正在更新项目活规矩${topic}`;
    }
    case 'manage_field': {
      if (args.action === 'post') return '正在记录关注事项';
      if (args.action === 'claim_delivery') return '正在认领交付主责';
      if (args.action === 'claim_step' || args.action === 'contribute_step') return '正在提交子步成果';
      if (args.action === 'resolve') return '正在消解关注事项';
      if (args.action === 'record_idea') return '正在沉淀后台建议';
      if (args.action === 'signal') return '正在同步脱敏近况';
      if (args.action === 'set_room_horizon') return args.resurface_at ? '正在设置时间回浮节点' : '正在取消时间回浮节点';
      return '正在更新共享状态';
    }
    case 'web_search':
      return args.source === 'x'
        ? `正在检索 X 原帖：${compactActivityText(args.query || '', 18)}`
        : `正在实时联网搜索：${compactActivityText(args.query || '', 18)}`;
    case 'detach_to_focus':
      return args.title ? `正在展开轻量主题「${compactActivityText(args.title, 18)}」` : '正在展开轻量关注主题';
    case 'promote_focus':
      return args.title ? `正在原地升级为正式群「${compactActivityText(args.title, 18)}」` : '正在将当前轻量主题升级为正式群聊';
    case 'send':
      return args.prompt ? '正在发送确认卡片' : '正在整理并回复';
    default:
      return '正在处理任务';
  }
}

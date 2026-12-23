import { getCurrentTools, normalizeContext } from '@earendil-works/pi-ai';

// Native tools are added later by provider-wire. Only application declarations
// and their transcript references cross this boundary.
const wireName = name => `summon_${name}`;
const declaration = tool => ({ ...tool, name: wireName(tool.name) });

export function prepareProviderTools(context) {
  const { messages } = normalizeContext(context);
  const tools = getCurrentTools(messages);
  const names = new Map(tools.map(tool => [wireName(tool.name), tool.name]));
  const guidance = 'Summon 自定义工具统一使用 summon_ 前缀。上下文、技能和历史记录中的平台工具简称须按下列对应关系调用。供应商原生工具、引擎名和参数值保持原样。仅使用本轮声明的工具。\n'
    + tools.map(tool => `${tool.name} → ${wireName(tool.name)}`).join('、');
  const wireMessages = messages.map((message, index) => {
    if (message.role === 'system') {
      const system = { ...message };
      if (message.toolsAdded) system.toolsAdded = message.toolsAdded.map(declaration);
      if (message.toolsRemoved) system.toolsRemoved = message.toolsRemoved.map(declaration);
      if (index === 0 && tools.length) {
        system.content = Array.isArray(message.content)
          ? [...message.content, { type: 'text', text: guidance }]
          : [message.content, guidance].filter(Boolean).join('\n\n');
        if (message.systemSections?.length) system.systemSections = [...message.systemSections, guidance];
      }
      return system;
    }
    if (message.role === 'toolResult') return { ...message, toolName: wireName(message.toolName) };
    if (message.role === 'assistant' && Array.isArray(message.content)) {
      return { ...message, content: message.content.map(part => part.type === 'toolCall' ? declaration(part) : part) };
    }
    return message;
  });

  // SDK partials may be mutated as subsequent chunks arrive. Never rename in place.
  function restoreCall(part) {
    return part.type === 'toolCall' && names.has(part.name) ? { ...part, name: names.get(part.name) } : part;
  }
  function restoreEvent(event) {
    const key = event.type === 'done' ? 'message' : event.type === 'error' ? 'error' : 'partial';
    const message = event[key];
    if (!names.size || !Array.isArray(message?.content)) return event;
    return {
      ...event,
      [key]: { ...message, content: message.content.map(restoreCall) },
      ...(event.toolCall ? { toolCall: restoreCall(event.toolCall) } : {}),
    };
  }
  return { context: { messages: wireMessages }, customToolCount: tools.length, restoreEvent };
}

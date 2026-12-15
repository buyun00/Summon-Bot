import { activeRunStates, executionRef, sessionRef } from '../storage/runtime-records.mjs';

export class ConversationControls {
  constructor({ platform }) {
    this.platform = platform;
  }

  registered(conversation) {
    return this.platform.executions.record(executionRef(conversation.id));
  }

  register(inbox, conversation) {
    const current = this.platform.executions.registerConversation(conversation);
    return inbox.putConversation({ ...conversation, registered: true, control: current.control });
  }

  syncConversationControl(inbox, conversation) {
    if (!conversation) return;
    const control = this.registered(conversation)?.control;
    if (!control || JSON.stringify(control) === JSON.stringify(conversation.control)) return;
    inbox.store.transaction(() => {
      inbox.putConversation({ id: conversation.id, control });
      if (control.state !== 'active') return;
      for (const run of inbox.runs(conversation.id)) {
        if (activeRunStates.has(run.state) && run.control_version !== control.control_version)
          inbox.putRun({ id: run.id, control_version: control.control_version });
      }
    });
  }

  conversationActive(conversation) {
    const control = this.registered(conversation)?.control || conversation.control;
    return control.state === 'active' && !this.targetPaused(conversation.session_id && sessionRef(conversation.session_id));
  }

  targetPaused(target) { return Boolean(target && this.platform.executions.record(target)?.control?.state === 'paused'); }
}

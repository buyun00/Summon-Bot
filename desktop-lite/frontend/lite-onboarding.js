(() => {
  'use strict';

  // Summon Bot Lite connects to remote work machines via Hub and never prompts local machine AI setup.
  window.SummonOnboarding = Object.freeze({
    bind() {},
    preopen() {},
    syncState() {},
    notifyUpdate() {},
    startPreview() {},
    isActive: () => false,
    SUMMON_ROOM_ID: 'room-default-bot-maintenance',
  });
})();

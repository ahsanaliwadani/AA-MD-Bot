// ============================================
// AA MD Bot - Stealth ViewOnce Auto-Reveal Toggle
// Developer: Ahsan Ali Wadani | AA Mods
// ============================================
import { saveNow } from '../../lib/database.js';

export default {
  command: 'antiviewonce',
  alias: ['antivo', 'aviewonce', 'antivv'],
  description: 'Toggle stealth auto-reveal for ViewOnce media',
  category: 'owner',
  ownerOnly: true,
  async execute({ args, reply, db }) {
    const input = String(args[0] || '').toLowerCase().trim();
    const enabled = db.settings.getValue('antiViewOnce') === true;

    if (!['on', 'off'].includes(input)) {
      return reply(
        `🕵️ *Anti ViewOnce Auto-Reveal*\n\nStatus: *${enabled ? 'ON ✅' : 'OFF ❌'}*\n\n` +
        'Silently caches ViewOnce photos, videos, and voice notes and forwards them to your own chat.\n\n' +
        '• *.antiviewonce on* — enable stealth auto-reveal\n' +
        '• *.antiviewonce off* — disable stealth auto-reveal\n' +
        '• *.vv* / *.avv* — reveal a replied ViewOnce message\n' +
        '• *.vvemoji* — manage emoji reveal triggers\n\n' +
        '> ⚡ *AA MD Bot*'
      );
    }

    const enable = input === 'on';
    db.settings.setValue('antiViewOnce', enable);
    await saveNow('settings');
    return reply(
      `${enable ? '✅' : '❌'} *Anti ViewOnce auto-reveal ${enable ? 'enabled' : 'disabled'}.*\n\n` +
      (enable
        ? 'Incoming ViewOnce media will be silently sent to your own chat.'
        : 'Automatic stealth sending is now off. Manual reveal (.vv / emoji) still works.') +
      '\n\n> ⚡ *AA MD Bot*'
    );
  },
};

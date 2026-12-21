// ============================================
// AA MD Bot - Consent-based ViewOnce auto-cache
// ============================================
import { saveNow } from '../../lib/database.js';

export default {
  command: 'antiviewonce',
  alias: ['antivo', 'aviewonce', 'antivv'],
  description: 'Toggle auto-forwarding for sender-opted-in ViewOnce media',
  category: 'owner',
  ownerOnly: true,
  async execute({ args, reply, db }) {
    const input = String(args[0] || '').toLowerCase().trim();
    const enabled = db.settings.getValue('antiViewOnce') === true;

    if (!['on', 'off'].includes(input)) {
      return reply(
        `👁️ *Anti ViewOnce Auto-Send*\n\nStatus: *${enabled ? 'ON ✅' : 'OFF ❌'}*\n\n` +
        'This setting only auto-sends media from people who explicitly opted in using *.vvconsent on*. ' +
        'People who have not opted in are not downloaded or cached.\n\n' +
        '• *.antiviewonce on* — enable auto-send for opted-in senders\n' +
        '• *.antiviewonce off* — disable auto-send\n' +
        '• *.vvconsent on/off* — each sender controls their own consent\n' +
        '> 👁️ *AA MD Bot*'
      );
    }

    const enable = input === 'on';
    db.settings.setValue('antiViewOnce', enable);
    await saveNow('settings');
    return reply(
      `${enable ? '✅' : '❌'} *Anti ViewOnce auto-send ${enable ? 'enabled' : 'disabled'}.*\n\n` +
      (enable
        ? 'Only opted-in senders’ media will be sent to your You chat.'
        : 'Automatic sending is now off. Sender consent settings are unchanged.') +
      '\n\n> 👁️ *AA MD Bot*'
    );
  },
};

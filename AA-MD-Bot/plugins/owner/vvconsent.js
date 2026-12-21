// Sender-controlled consent for optional ViewOnce caching.
// Any sender may opt in/out for their own messages; this is not owner-only.
import { db, saveNow } from '../../lib/database.js';
import { purgeViewOnceForSender } from '../../lib/antiViewOnce.js';

function senderKey(jid) {
  if (!jid) return null;
  return String(jid).split('@')[0].split(':')[0];
}

export default {
  command: 'vvconsent',
  alias: ['viewonceconsent'],
  description: 'Opt in or out of ViewOnce caching for your own messages',
  category: 'utility',
  usage: '.vvconsent on | off | status',

  async execute({ args, senderJid, jid, reply }) {
    const key = senderKey(senderJid || jid);
    if (!key) return reply('❌ Could not identify your WhatsApp account.');
    const current = db.settings.getValue('viewOnceConsent');
    const consent = Array.isArray(current) ? current : [];
    const action = String(args[0] || 'status').toLowerCase();

    if (!['on', 'off', 'status'].includes(action)) {
      return reply('Usage: *.vvconsent on*, *.vvconsent off*, or *.vvconsent status*');
    }

    const enabled = consent.includes(key);
    if (action === 'status') {
      return reply(
        `🔐 *ViewOnce consent status:* ${enabled ? 'ON ✅' : 'OFF ❌'}\n\n` +
        'When ON, the bot may cache your ViewOnce media for the configured retention period. ' +
        'When OFF, new media from you is not downloaded or stored.\n\n' +
        'Use *.vvconsent off* to withdraw consent and purge cached copies.'
      );
    }

    const next = consent.filter((item) => item !== key);
    if (action === 'on') next.push(key);
    db.settings.setValue('viewOnceConsent', [...new Set(next)]);
    await saveNow('settings');

    let purged = 0;
    if (action === 'off') purged = purgeViewOnceForSender(key);

    return reply(
      action === 'on'
        ? '✅ You opted in. Future ViewOnce media you send may be cached while the bot is running and for the configured short retention period.'
        : `✅ Consent withdrawn. New media will not be cached. ${purged} cached item(s) were purged.`
    );
  },
};

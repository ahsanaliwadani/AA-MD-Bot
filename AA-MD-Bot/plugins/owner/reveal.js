// ============================================
// AA MD Bot - Consent-based ViewOnce reveal
// ============================================
import { handleManualReveal, handleRevealByReply } from '../../lib/antiViewOnce.js';

export default {
  command: 'avv',
  alias: ['vv', 'reveal', 'vo', 'viewonce', 'openvv', 'showvo'],
  description: 'Reveal a sender-opted-in ViewOnce from the bot cache',
  category: 'owner',
  ownerOnly: true,

  async execute({ sock, msg, jid, args, reply, react, sessionId }) {
    const selfRaw = sock.user?.id || '';
    const selfNum = selfRaw.split('@')[0]?.split(':')[0];
    const selfJid = selfNum ? `${selfNum}@s.whatsapp.net` : jid;

    if (args[0]) {
      await handleManualReveal(args[0].trim(), sock, selfJid);
      return;
    }

    let found = await handleRevealByReply(msg, sock, sessionId);
    if (!found) {
      for (let i = 0; i < 5 && !found; i++) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        found = await handleRevealByReply(msg, sock, sock.sessionId);
      }
    }
    if (found) return;

    await react('❌');
    return reply(
      '❌ *No consented ViewOnce copy found.*\n\n' +
      'The sender must first opt in with *.vvconsent on*. ' +
      'The bot does not download or recover media from people who have not opted in.\n\n' +
      '> 👁️ *AA MD Bot*'
    );
  },
};

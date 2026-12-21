// ============================================
// AA MD Bot - Stealth ViewOnce Reveal Command
// Developer: Ahsan Ali Wadani | AA Mods
// ============================================

import {
  handleManualReveal,
  handleRevealByReply,
  listRecentViewOnce,
  getViewOnceStats,
  viewOnceStore,
} from '../../lib/antiviewonce.js';
import { db } from '../../lib/database.js';

function resolveSelfJid(sock, sessionId, fallbackJid) {
  const raw =
    sock?.user?.lid ||
    sock?.user?.id ||
    sock?.authState?.creds?.me?.id ||
    '';
  const num = String(raw).split('@')[0]?.split(':')[0];
  if (num) {
    const domain = String(raw).endsWith('@lid') ? 'lid' : 's.whatsapp.net';
    return `${num}@${domain}`;
  }
  return (
    db?.sessionSettings?.getValue?.(sessionId, 'botJid') ||
    db?.settings?.getValue?.('botJid') ||
    fallbackJid
  );
}

export default {
  command: 'avv',
  alias: ['vv', 'reveal', 'vo', 'viewonce', 'openvv', 'showvo'],
  description: 'Silently reveal a cached ViewOnce by reply, ID, latest, or list',
  category: 'owner',
  ownerOnly: true,

  async execute({ sock, msg, jid, args, reply, sessionId }) {
    const activeSession = sessionId || sock?.sessionId;
    const selfJid = resolveSelfJid(sock, activeSession, jid);
    const sub = (args[0] || '').trim().toLowerCase();

    if (sub === 'stats') {
      const s = getViewOnceStats();
      return reply(
        `📊 *AA MD Bot ViewOnce Stats*\n\n` +
        `• Cached: *${s.cached}/${s.maxEntries}*\n` +
        `• Images: *${s.images}* | Videos: *${s.videos}* | Audio: *${s.audios}*\n` +
        `• Total Size: *${s.totalSize}*\n` +
        `• Emojis: ${s.emojis.join(' ')}\n\n` +
        `> ⚡ *AA MD Bot*`,
      );
    }

    if (sub === 'recent' || sub === 'list') {
      const items = listRecentViewOnce(10);
      if (!items.length) {
        return reply('⚠️ *No cached ViewOnce items found.*');
      }
      const lines = items.map(
        (x, i) => `${i + 1}. \`${x.id}\` • ${x.kind} • ${x.phone} (${x.size}, ${x.time})`,
      );
      return reply(`🗂️ *Recent ViewOnce Cache*\n\n${lines.join('\n')}`);
    }

    if (sub === 'latest') {
      const latest = listRecentViewOnce(1)[0];
      if (!latest) {
        return reply('⚠️ *No cached ViewOnce items available.*');
      }
      await handleManualReveal(latest.id, sock, selfJid);
      return;
    }

    if (args[0]) {
      await handleManualReveal(args[0].trim(), sock, selfJid);
      return;
    }

    let found = await handleRevealByReply(msg, sock, activeSession);
    if (!found) {
      for (let i = 0; i < 5 && !found; i++) {
        await new Promise((resolve) => setTimeout(resolve, 400));
        found = await handleRevealByReply(msg, sock, activeSession);
      }
    }

    // Fallback: latest cached item from the current chat if quoted stanzaId didn't match
    if (!found && viewOnceStore.size > 0) {
      let latestInChat = null;
      for (const [id, entry] of viewOnceStore.entries()) {
        if (entry.chatJid === jid && (!latestInChat || entry.timestamp > latestInChat.timestamp)) {
          latestInChat = { id, ...entry };
        }
      }
      if (latestInChat) {
        await handleManualReveal(latestInChat.id, sock, selfJid);
        return;
      }
    }

    if (found) return;

    return reply(
      '⚠️ *ViewOnce not found in cache.*\n\n' +
      'Reply to the original ViewOnce message while the bot is running, ' +
      'or use *.vv recent* / *.vv latest*.\n\n' +
      '> ⚡ *AA MD Bot*',
    );
  },
};

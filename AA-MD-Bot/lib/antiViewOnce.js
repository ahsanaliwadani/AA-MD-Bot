// ============================================
// AA MD Bot - Anti View Once (v4.1 - Stealth Fixed)
// Developer: Ahsan Ali Wadani | AA Mods
// Zero sender trace: no auto-reply, no reaction, no presence.
// Auto-Reveal + Emoji Reply + Reaction + Manual + Anti-Revoke
// + Same-Chat Fallback + Search, Sender Filter & Digest Queue
// ============================================

import fs from "fs";
import path from "path";
import moment from "moment-timezone";
import { jidNormalizedUser, downloadContentFromMessage } from "@whiskeysockets/baileys";
import { logger } from "./logger.js";
import { db } from "./database.js";
import config from "../config.js";

// ── Constants ────────────────────────────────────────────────────────────────
const DISK_TTL = 2 * 60 * 60 * 1000; // 2 hours
const MAX_ENTRIES = 300;
const MAX_TOTAL_BYTES = 250 * 1024 * 1024; // 250 MB RAM fallback cap
const MAX_ITEM_BYTES = 64 * 1024 * 1024; // 64 MB per file
const PROCESSED_MAX = 800;
const DEFAULT_EMOJIS = ["👀", "🔓", "💠", "🔥", "🫠"];

const DISK_DIR = path.join(process.cwd(), "cache", "viewonce");
try { fs.mkdirSync(DISK_DIR, { recursive: true }); } catch {}

// ── State ────────────────────────────────────────────────────────────────────
export const viewOnceStore = new Map();
let totalBytes = 0;
const processed = new Set();
const inflight = new Set();
const recent = new Map();
const groupNameCache = new Map();
const digestQueue = [];
let cleanupTimer = null;

// ── Small utils ──────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function safe(fn, fallback = undefined) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function claim(key, ms = 3500) {
  const now = Date.now();
  const prev = recent.get(key);
  if (prev && now - prev < ms) return false;
  recent.set(key, now);
  if (recent.size > 400) {
    for (const [k, v] of recent) if (now - v > ms) recent.delete(k);
  }
  return true;
}

function stamp() {
  const tz = config.timezone || "Asia/Karachi";
  const m = moment().tz(tz);
  return { date: m.format("DD/MM/YYYY"), timeStr: m.format("HH:mm:ss") };
}

function formatBytes(bytes = 0) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function mediaType(isVid, isAudio) {
  return isAudio ? "audio" : isVid ? "video" : "image";
}

function safeId(id) {
  return String(id || "").replace(/[^a-zA-Z0-9_-]/g, "_");
}

function stripDevice(jid = "") {
  return String(jid || "").split("@")[0].split(":")[0];
}

// ── Disk + RAM Cache ─────────────────────────────────────────────────────────
function getFromDisk(id) {
  try {
    const sid = safeId(id);
    const metaPath = path.join(DISK_DIR, `${sid}.json`);
    const binPath = path.join(DISK_DIR, `${sid}.bin`);
    if (!fs.existsSync(metaPath) || !fs.existsSync(binPath)) return null;
    const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    if (Date.now() - (meta.timestamp || 0) > DISK_TTL) {
      storeDelete(id);
      return null;
    }
    const buf = fs.readFileSync(binPath);
    return { ...meta, buf };
  } catch {
    return null;
  }
}

function storeGet(id) {
  if (!id) return null;
  const mem = viewOnceStore.get(id) || null;
  if (mem?.buf) return mem;
  const disk = getFromDisk(id);
  if (disk?.buf) return mem ? { ...mem, ...disk } : disk;
  return null;
}

function storeDelete(id) {
  if (!id) return;
  const mem = viewOnceStore.get(id);
  if (mem?.buf) totalBytes = Math.max(0, totalBytes - mem.buf.length);
  viewOnceStore.delete(id);
  try {
    const sid = safeId(id);
    fs.unlinkSync(path.join(DISK_DIR, `${sid}.json`));
    fs.unlinkSync(path.join(DISK_DIR, `${sid}.bin`));
  } catch {}
}

function storeAdd(id, entry) {
  if (!id || !entry?.buf?.length) return;
  if (viewOnceStore.has(id)) {
    const old = viewOnceStore.get(id);
    if (old?.buf) totalBytes = Math.max(0, totalBytes - old.buf.length);
    viewOnceStore.delete(id);
  }

  let persisted = false;
  try {
    const sid = safeId(id);
    const binPath = path.join(DISK_DIR, `${sid}.bin`);
    const metaPath = path.join(DISK_DIR, `${sid}.json`);
    const { buf, ...meta } = entry;
    fs.writeFileSync(`${binPath}.tmp`, buf);
    fs.renameSync(`${binPath}.tmp`, binPath);
    fs.writeFileSync(`${metaPath}.tmp`, JSON.stringify(meta));
    fs.renameSync(`${metaPath}.tmp`, metaPath);
    persisted = true;
  } catch (e) {
    logger.warn({ err: e.message }, "ViewOnce disk write failed; using RAM fallback");
  }

  const { buf, ...metaOnly } = entry;
  if (persisted) {
    viewOnceStore.set(id, metaOnly);
  } else if (buf.length <= MAX_TOTAL_BYTES) {
    while (totalBytes + buf.length > MAX_TOTAL_BYTES && viewOnceStore.size) {
      storeDelete(viewOnceStore.keys().next().value);
    }
    totalBytes += buf.length;
    viewOnceStore.set(id, entry);
  }

  while (viewOnceStore.size > MAX_ENTRIES && viewOnceStore.size > 1) {
    storeDelete(viewOnceStore.keys().next().value);
  }
}

export function cleanViewOnceStore() {
  const now = Date.now();
  for (const [key, val] of viewOnceStore.entries()) {
    if (now - (val.timestamp || 0) > DISK_TTL) storeDelete(key);
  }
  try {
    for (const file of fs.readdirSync(DISK_DIR)) {
      if (!file.endsWith(".json")) continue;
      const full = path.join(DISK_DIR, file);
      const stat = fs.statSync(full);
      if (now - stat.mtimeMs > DISK_TTL) {
        storeDelete(file.slice(0, -5));
      }
    }
  } catch {}
}

async function waitForStored(id, tries = 10, step = 250) {
  for (let i = 0; i <= tries; i++) {
    const s = storeGet(id);
    if (s) return s;
    if (i < tries) await sleep(step);
  }
  return null;
}

function getLatestInChat(chatJid) {
  if (!chatJid) return null;
  let bestId = null;
  let bestMeta = null;
  for (const [id, meta] of viewOnceStore.entries()) {
    if (meta.chatJid === chatJid && (!bestMeta || (meta.timestamp || 0) > (bestMeta.timestamp || 0))) {
      bestId = id;
      bestMeta = meta;
    }
  }
  return bestId ? (storeGet(bestId) || { ...bestMeta, msgId: bestId }) : null;
}

// ── Download with retry ──────────────────────────────────────────────────────
async function downloadBuffer(mediaMsg, type, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const stream = await downloadContentFromMessage(mediaMsg, type);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      const buf = Buffer.concat(chunks);
      if (buf.length) return buf;
      lastErr = new Error("empty buffer");
    } catch (e) {
      lastErr = e;
    }
    if (i < tries - 1) await sleep(450 * (i + 1));
  }
  throw lastErr;
}

// ── Unified Media Finder ─────────────────────────────────────────────────────
function findMedia(message, requireViewOnce) {
  const VO_WRAPPERS = ["viewOnceMessage", "viewOnceMessageV2", "viewOnceMessageV2Extension"];
  const PLAIN_WRAPPERS = ["ephemeralMessage", "documentWithCaptionMessage", "editedMessage"];

  function scan(node, insideVO, depth) {
    if (!node || typeof node !== "object" || depth > 10) return null;

    for (const w of VO_WRAPPERS) {
      if (node[w]?.message) {
        const f = scan(node[w].message, true, depth + 1);
        if (f) return f;
      }
    }
    for (const w of PLAIN_WRAPPERS) {
      if (node[w]?.message) {
        const f = scan(node[w].message, insideVO, depth + 1);
        if (f) return f;
      }
    }

    const kinds = [
      ["imageMessage", false, false, "image/jpeg"],
      ["videoMessage", true, false, "video/mp4"],
      ["audioMessage", false, true, "audio/mp4"],
    ];
    for (const [key, isVid, isAudio, defMime] of kinds) {
      const m = node[key];
      if (m && (!requireViewOnce || insideVO || m.viewOnce)) {
        return { mediaMsg: m, isVid, isAudio, mime: m.mimetype || defMime };
      }
    }
    return null;
  }

  return scan(message, false, 0);
}

// ── JID & Filter Helpers ─────────────────────────────────────────────────────
function getPhoneNum(jid) {
  if (!jid) return null;
  return stripDevice(jid) || null;
}

function formatPhone(num) {
  if (!num) return "Unknown";
  return num.startsWith("+") ? num : `+${num}`;
}

function resolveSender(key) {
  const inGroup = Boolean(key?.remoteJid?.endsWith("@g.us"));
  const cands = [
    key?.participant,
    key?.participantAlt,
    key?.participantPn,
    key?.senderPn,
    key?.remoteJidAlt,
    inGroup ? null : key?.remoteJid,
  ].filter(Boolean);
  return cands.find((j) => !String(j).includes("@lid")) || cands[0] || "";
}

function isOptEnabled(val) {
  if (val === true || val === 1) return true;
  if (typeof val === "string") {
    return ["true", "on", "1", "enabled", "yes", "active"].includes(val.trim().toLowerCase());
  }
  return false;
}

function isBlockedSender(senderJid) {
  const blocked = safe(() => db.settings?.getValue("voBlockedSenders"));
  if (!Array.isArray(blocked) || !senderJid) return false;
  const target = stripDevice(senderJid);
  return blocked.some((item) => item === senderJid || stripDevice(item) === target);
}

function isMutedChat(chatJid) {
  const muted = safe(() => db.settings?.getValue("voMutedChats"));
  if (!Array.isArray(muted) || !chatJid) return false;
  return muted.includes(chatJid);
}

function toUserJid(value) {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return null;
  const s = String(raw);
  if (s.includes("@")) return jidNormalizedUser(s);
  const num = s.replace(/\D/g, "");
  return num ? jidNormalizedUser(`${num}@s.whatsapp.net`) : null;
}

function getSelfJid(sock, sessionId) {
  const rawJid =
    sock?.user?.id ||
    sock?.user?.jid ||
    sock?.authState?.creds?.me?.id ||
    sock?.user?.lid;
  if (rawJid) {
    const normalized = jidNormalizedUser(rawJid);
    if (normalized) return normalized;
  }
  return (
    toUserJid(safe(() => db?.sessionSettings?.getValue(sessionId, "botJid"))) ||
    toUserJid(safe(() => db?.settings?.getValue("botJid"))) ||
    toUserJid(config?.ownerNumber) ||
    toUserJid(config?.superOwner) ||
    null
  );
}

async function getGroupName(sock, jid) {
  if (groupNameCache.has(jid)) return groupNameCache.get(jid);
  try {
    const meta = await Promise.race([sock.groupMetadata(jid), sleep(1500).then(() => null)]);
    if (meta?.subject) {
      if (groupNameCache.size > 200) groupNameCache.delete(groupNameCache.keys().next().value);
      groupNameCache.set(jid, meta.subject);
      return meta.subject;
    }
  } catch {}
  return null;
}

// ── Settings & Keyword Check ─────────────────────────────────────────────────
function isAntiVOActive(sessionId, chatJid, inGroup) {
  if (isMutedChat(chatJid)) return false;
  const gs = inGroup ? safe(() => db.groups?.get(sessionId, chatJid)) : null;
  const groupVal = gs?.antiviewonce ?? gs?.antiViewOnce;
  if (groupVal === false) return false;

  const globalVal = safe(
    () =>
      db.settings?.getValue("antiViewOnce") ??
      db.settings?.getValue("antiviewonce") ??
      db.settings?.getValue("autoViewOnce"),
  );
  const sessVal = safe(
    () =>
      db.sessionSettings?.getValue(sessionId, "antiViewOnce") ??
      db.sessionSettings?.getValue(sessionId, "antiviewonce"),
  );

  return isOptEnabled(groupVal) || isOptEnabled(globalVal) || isOptEnabled(sessVal);
}

function hasCaptionKeyword(caption) {
  const kw = safe(() => db.settings?.getValue("voKeyword"));
  if (!kw || typeof kw !== "string" || !caption) return false;
  return caption.toLowerCase().includes(kw.trim().toLowerCase());
}

// ── Emoji Helpers ────────────────────────────────────────────────────────────
const EMOJI_TEST = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;

function graphemes(text) {
  if (!text) return [];
  try {
    const seg = new Intl.Segmenter("und", { granularity: "grapheme" });
    return [...seg.segment(text)].map((s) => s.segment);
  } catch {
    return [...text];
  }
}

function emojiSegmentsFromText(text) {
  return graphemes(text).filter((g) => EMOJI_TEST.test(g));
}

function isOnlyEmoji(text) {
  const parts = graphemes(text).filter((g) => g.trim());
  return parts.length > 0 && parts.every((g) => EMOJI_TEST.test(g));
}

function normalizeEmojiKey(emoji) {
  return String(emoji || "").replace(/[\uFE0E\uFE0F]/g, "").trim();
}

function getConfiguredVvEmojis() {
  const saved = safe(() => db.settings?.getValue("vvEmojiSet"));
  let emojis = [];
  if (Array.isArray(saved)) emojis = saved.flatMap((i) => emojiSegmentsFromText(String(i)));
  else if (typeof saved === "string") emojis = emojiSegmentsFromText(saved);
  if (!emojis.length) emojis = DEFAULT_EMOJIS;
  return [...new Set(emojis.map(normalizeEmojiKey))];
}

function hasConfiguredVvEmoji(text) {
  const allowed = new Set(getConfiguredVvEmojis());
  const input = emojiSegmentsFromText(text).map(normalizeEmojiKey);
  return input.some((e) => allowed.has(e));
}

function extractMsgText(message) {
  if (!message) return "";
  const m =
    message?.ephemeralMessage?.message ||
    message?.viewOnceMessage?.message ||
    message?.viewOnceMessageV2?.message ||
    message;
  return (
    m?.conversation ||
    m?.extendedTextMessage?.text ||
    m?.imageMessage?.caption ||
    m?.videoMessage?.caption ||
    ""
  ).trim();
}

// ── Context Info ─────────────────────────────────────────────────────────────
function extractContextInfo(m) {
  if (!m) return null;
  const found = [];
  const KINDS = ["extendedTextMessage", "imageMessage", "videoMessage", "documentMessage", "audioMessage"];
  const WRAPS = [
    "ephemeralMessage",
    "documentWithCaptionMessage",
    "viewOnceMessage",
    "viewOnceMessageV2",
    "viewOnceMessageV2Extension",
    "editedMessage",
  ];

  (function walk(obj, depth) {
    if (!obj || typeof obj !== "object" || depth > 8) return;
    for (const k of KINDS) if (obj[k]?.contextInfo) found.push(obj[k].contextInfo);
    for (const w of WRAPS) {
      if (obj[w]?.message) walk(obj[w].message, depth + 1);
      else if (obj[w]) walk(obj[w], depth + 1);
    }
  })(m, 0);

  return found.find((c) => c?.stanzaId || c?.quotedStanzaId) || found[0] || null;
}

// ── Caption & Silent Delivery ────────────────────────────────────────────────
function mediaBadge(stored) {
  if (stored.isAudio) return stored.ptt ? "Voice Note (PTT)" : "Audio";
  if (stored.isVid) return "Video";
  return "Image";
}

function buildCaption(title, stored, extra = {}) {
  const { date, timeStr } = stamp();
  const lines = [`🕵️ *${title}*`, ""];
  if (stored?.phone) {
    const label =
      stored.senderName && stored.senderName !== stored.phone
        ? `${stored.senderName} (${stored.phone})`
        : stored.phone;
    lines.push(`👤 *From:* ${label}`);
  }
  lines.push(
    `📦 *Type:* ${mediaBadge(stored || {})} • ${formatBytes(stored?.sizeBytes || stored?.buf?.length || 0)}`,
    `🕐 *Time:* ${timeStr}`,
    `📅 *Date:* ${date}`,
  );
  if (typeof stored?.inGroup === "boolean") {
    lines.push(
      `📍 *Chat:* ${stored.inGroup ? `Group${stored.groupName ? ` (${stored.groupName})` : ""}` : "DM"}`,
    );
  }
  if (extra.trigger) lines.push(`🔑 *Trigger:* ${extra.trigger}`);
  if (stored?.caption) lines.push(`💬 *Caption:* "${stored.caption}"`);
  if (stored?.msgId) lines.push(`🆔 *ID:* \`${stored.msgId}\``);
  lines.push("", "> ⚡ *AA MD Bot (Stealth)*");
  return lines.join("\n");
}

async function sendSilent(sock, to, stored, cap) {
  const once = async () => {
    if (stored.isAudio) {
      await sock.sendMessage(to, { text: cap });
      await sock.sendMessage(to, { audio: stored.buf, mimetype: stored.mime, ptt: Boolean(stored.ptt) });
    } else if (stored.isVid) {
      await sock.sendMessage(to, { video: stored.buf, caption: cap, mimetype: stored.mime });
    } else {
      await sock.sendMessage(to, { image: stored.buf, caption: cap, mimetype: stored.mime });
    }
  };
  try {
    await once();
    return true;
  } catch {
    await sleep(750);
    try {
      await once();
      return true;
    } catch (e2) {
      logger.error({ err: e2.message, to }, "ViewOnce silent send failed");
      return false;
    }
  }
}

// ── Digest Queue Helpers ─────────────────────────────────────────────────────
export function queueDigestItem(msgId) {
  if (!msgId || digestQueue.includes(msgId)) return;
  digestQueue.push(msgId);
  if (digestQueue.length > 100) digestQueue.shift();
}

export async function flushDigestQueue(sock, sessionId) {
  const selfJid = getSelfJid(sock, sessionId);
  if (!selfJid || !digestQueue.length) return 0;
  const ids = digestQueue.splice(0, digestQueue.length);
  let sent = 0;
  for (const id of ids) {
    const stored = storeGet(id);
    if (!stored) continue;
    const ok = await sendSilent(sock, selfJid, stored, buildCaption("View-Once Digest", stored, { trigger: "digest" }));
    if (ok) sent++;
  }
  return sent;
}

// ── Main Capture + Silent Auto-Reveal ────────────────────────────────────────
export async function handleViewOnceMessage(msg, sock, sessionId) {
  if (!msg?.message || !msg?.key?.id) return;
  if (msg.key.fromMe) return;

  const msgId = msg.key.id;
  if (processed.has(msgId) || inflight.has(msgId)) return;

  const extracted = findMedia(msg.message, true);
  if (!extracted) return;

  const chatJid = msg.key.remoteJid;
  const senderJid = resolveSender(msg.key);
  if (isBlockedSender(senderJid)) return;

  inflight.add(msgId);
  try {
    const { mediaMsg, isVid, isAudio, mime } = extracted;
    const reportedSize = Number(mediaMsg.fileLength || 0);
    if (reportedSize && reportedSize > MAX_ITEM_BYTES) {
      logger.warn({ reportedSize, msgId }, "ViewOnce skipped (size limit)");
      processed.add(msgId);
      return;
    }

    let buf;
    try {
      buf = await downloadBuffer(mediaMsg, mediaType(isVid, isAudio));
    } catch (e) {
      logger.warn({ err: e.message, msgId }, "ViewOnce download failed");
      return;
    }

    processed.add(msgId);
    if (processed.size > PROCESSED_MAX) processed.delete(processed.values().next().value);

    const inGroup = Boolean(chatJid?.endsWith("@g.us"));
    const num = senderJid.includes("@lid") ? null : getPhoneNum(senderJid);
    const phone = num ? formatPhone(num) : `LID:${getPhoneNum(senderJid) || "unknown"}`;
    const senderName =
      msg.pushName || sock.contacts?.[senderJid]?.name || sock.contacts?.[senderJid]?.notify || phone;
    const caption = mediaMsg.caption || "";
    const { timeStr } = stamp();

    const entry = {
      msgId,
      buf,
      sizeBytes: buf.length,
      mime,
      isVid,
      isAudio,
      ptt: Boolean(mediaMsg.ptt),
      num,
      phone,
      inGroup,
      caption,
      chatJid,
      senderJid,
      senderName,
      groupName: null,
      time: timeStr,
      timestamp: Date.now(),
    };
    storeAdd(msgId, entry);

    const keywordMatch = hasCaptionKeyword(caption);
    if (!isAntiVOActive(sessionId, chatJid, inGroup) && !keywordMatch) return;

    const digestMode = isOptEnabled(safe(() => db.settings?.getValue("voDigestMode")));
    if (digestMode) {
      queueDigestItem(msgId);
      return;
    }

    const selfJid = getSelfJid(sock, sessionId);
    if (!selfJid) return;

    if (inGroup) entry.groupName = await getGroupName(sock, chatJid);

    const cap = buildCaption(
      keywordMatch ? "View-Once Keyword Match" : "View-Once Auto-Saved",
      entry,
      { trigger: keywordMatch ? "caption-keyword" : "auto-stealth" },
    );
    const ok = await sendSilent(sock, selfJid, entry, cap);
    if (ok) logger.info({ sessionId, selfJid, msgId }, "ViewOnce stealth auto-revealed");
  } catch (e) {
    logger.warn({ err: e.message }, "ViewOnce main handler error");
  } finally {
    inflight.delete(msgId);
  }
}

// ── Reply / Emoji / Keyword Reveal (Self-Only) ───────────────────────────────
export async function handleReplyReveal(msg, sock, sessionId) {
  try {
    if (!msg?.key?.fromMe) return;

    const msgText = extractMsgText(msg.message);
    if (!msgText) return;

    const voKeyword = safe(() => db.settings?.getValue("voKeyword"));
    const prefix = safe(() => db.settings?.getValue("prefix")) || ".";
    const textBody = (msgText.startsWith(prefix) ? msgText.slice(prefix.length) : msgText).trim();

    const hasKeyword = Boolean(
      voKeyword && typeof voKeyword === "string" && msgText.toLowerCase().includes(voKeyword.toLowerCase()),
    );
    const isEmojiTrigger = isOnlyEmoji(textBody) && hasConfiguredVvEmoji(textBody);
    const replyEmojiEnabled =
      safe(() => db.settings?.getValue("emojiReplyRevealEnabled") ?? db.settings?.getValue("emojiRevealEnabled")) !== false;

    if ((!hasKeyword && !isEmojiTrigger) || (isEmojiTrigger && !replyEmojiEnabled)) return;

    const ctxInfo = extractContextInfo(msg.message);
    const stanzaId = ctxInfo?.stanzaId || ctxInfo?.quotedStanzaId || null;
    const chatJid = msg.key.remoteJid;
    const claimKey = `reply:${stanzaId || chatJid}:${textBody}`;
    if (!claim(claimKey)) return;

    const selfJid = getSelfJid(sock, sessionId);
    if (!selfJid) return;

    let stored = stanzaId ? (storeGet(stanzaId) || (await waitForStored(stanzaId, 6, 250))) : null;
    if (!stored && chatJid) stored = getLatestInChat(chatJid);
    if (!stored) return;

    const trigger = isEmojiTrigger ? `emoji (${textBody})` : `keyword (${voKeyword})`;
    const cap = buildCaption("View-Once Revealed", stored, { trigger });
    await sendSilent(sock, selfJid, stored, cap);
  } catch (e) {
    logger.warn({ err: e.message }, "handleReplyReveal error");
  }
}

// ── Reaction Reveal (Owner-Only, Zero Outgoing Reaction) ──────────────────────
export async function handleReactionReveal(msg, sock, sessionId) {
  try {
    const reaction = msg?.message?.reactionMessage;
    if (!reaction || !msg?.key?.fromMe) return;

    const emojiText = reaction.text || "";
    const reactionEnabled =
      safe(() => db.settings?.getValue("emojiReactionRevealEnabled") ?? db.settings?.getValue("emojiRevealEnabled")) !== false;
    if (!reactionEnabled || !emojiText || !hasConfiguredVvEmoji(emojiText)) return;

    const stanzaId = reaction.key?.id;
    const chatJid = reaction.key?.remoteJid || msg.key.remoteJid;
    const claimKey = `react:${stanzaId || chatJid}:${emojiText}`;
    if (!claim(claimKey)) return;

    let stored = stanzaId ? (storeGet(stanzaId) || (await waitForStored(stanzaId, 6, 250))) : null;
    if (!stored && chatJid) stored = getLatestInChat(chatJid);
    if (!stored) return;

    const selfJid = getSelfJid(sock, sessionId);
    if (!selfJid) return;

    const cap = buildCaption("View-Once Revealed (Reaction)", stored, { trigger: `emoji (${emojiText})` });
    await sendSilent(sock, selfJid, stored, cap);
  } catch (e) {
    logger.warn({ err: e.message }, "handleReactionReveal error");
  }
}

// ── Manual & Quoted Reveal ───────────────────────────────────────────────────
export async function handleManualReveal(msgId, sock, chatJid) {
  try {
    if (!msgId || !chatJid) return;
    const stored = storeGet(msgId);
    if (!stored) {
      await sock.sendMessage(chatJid, { text: `⚠️ No stored view-once media found for ID: ${msgId}` }).catch(() => {});
      return;
    }
    const cap = buildCaption("View-Once Revealed (Manual)", stored, { trigger: "manual" });
    await sendSilent(sock, chatJid, stored, cap);
  } catch (e) {
    logger.warn({ err: e.message }, "handleManualReveal error");
  }
}

export async function handleRevealByReply(msg, sock, sessionId) {
  try {
    const ctxInfo = extractContextInfo(msg?.message);
    const stanzaId = ctxInfo?.stanzaId || ctxInfo?.quotedStanzaId || null;
    const chatJid = msg?.key?.remoteJid;

    let stored = stanzaId ? (storeGet(stanzaId) || (await waitForStored(stanzaId, 4, 250))) : null;
    if (!stored && chatJid) stored = getLatestInChat(chatJid);
    if (!stored) return false;

    const selfJid = getSelfJid(sock, sessionId || chatJid);
    if (!selfJid) return false;

    const cap = buildCaption("View-Once Revealed", stored, { trigger: "reply-cmd" });
    return await sendSilent(sock, selfJid, stored, cap);
  } catch (e) {
    logger.warn({ err: e.message }, "handleRevealByReply error");
    return false;
  }
}

// ── Anti-Revoke Fallback Reveal ──────────────────────────────────────────────
export async function handleMessageRevokeOrEdit(revokeKey, sock, sessionId) {
  try {
    const targetId = revokeKey?.id;
    if (!targetId || !claim(`revoke:${targetId}`)) return false;

    const stored = storeGet(targetId);
    if (!stored) return false;

    const selfJid = getSelfJid(sock, sessionId);
    if (!selfJid) return false;

    const cap = buildCaption("View-Once Saved Before Delete", stored, { trigger: "anti-revoke" });
    return await sendSilent(sock, selfJid, stored, cap);
  } catch {
    return false;
  }
}

// ── Search, Sender History, Stats & Purge ────────────────────────────────────
export function searchViewOnce(query = "", limit = 15) {
  const q = String(query || "").trim().toLowerCase();
  const out = [];
  for (const [id, m] of [...viewOnceStore.entries()].reverse()) {
    const hay = `${id} ${m.phone || ""} ${m.senderName || ""} ${m.caption || ""} ${m.groupName || ""}`.toLowerCase();
    if (!q || hay.includes(q)) {
      out.push({
        id,
        phone: m.phone,
        senderName: m.senderName,
        caption: m.caption,
        inGroup: m.inGroup,
        kind: mediaBadge(m),
        size: formatBytes(m.sizeBytes || 0),
        time: m.time,
      });
      if (out.length >= limit) break;
    }
  }
  return out;
}

export function listBySender(senderJidOrPhone, limit = 15) {
  const target = stripDevice(senderJidOrPhone);
  return searchViewOnce(target, limit);
}

export function purgeViewOnceForSender(senderJid) {
  if (!senderJid) return 0;
  const target = stripDevice(senderJid);
  let removed = 0;
  for (const [id, meta] of viewOnceStore.entries()) {
    if (meta.senderJid === senderJid || (target && stripDevice(meta.senderJid) === target)) {
      storeDelete(id);
      removed++;
    }
  }
  return removed;
}

export function getViewOnceStats() {
  cleanViewOnceStore();
  let images = 0, videos = 0, audios = 0, bytes = 0;
  for (const entry of viewOnceStore.values()) {
    if (entry.isAudio) audios++;
    else if (entry.isVid) videos++;
    else images++;
    bytes += Number(entry.sizeBytes || 0);
  }
  return {
    cached: viewOnceStore.size,
    maxEntries: MAX_ENTRIES,
    images,
    videos,
    audios,
    totalSize: formatBytes(bytes),
    digestPending: digestQueue.length,
    emojis: getConfiguredVvEmojis(),
    stealth: true,
  };
}

export function listRecentViewOnce(limit = 10) {
  return [...viewOnceStore.entries()]
    .slice(-Math.max(1, limit))
    .reverse()
    .map(([id, m]) => ({
      id,
      phone: m.phone,
      inGroup: m.inGroup,
      kind: mediaBadge(m),
      size: formatBytes(m.sizeBytes || 0),
      time: m.time,
    }));
}

// ── Init ─────────────────────────────────────────────────────────────────────
export function initViewOnce() {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(cleanViewOnceStore, 60_000);
  cleanupTimer.unref?.();
  logger.info("🕵️ AA MD Bot ViewOnce Engine v4.1 (Stealth Fixed) initialized");
}

// Discord 行程助理。一個程序可同時登入多個 Bot(每個行程一個帳號)。
// 頻道裡真的 @ 到那個 Bot 時,抓最近的訊息,POST 到該行程的 webhook。
// 助理之後用既有的 POST /notify(platform: "discord")把答案送回同一個頻道。
// 沒設定 DISCORD_BOTS 時這裡什麼連線都不做,LINE 維持原樣。
// 某個 Bot 登入失敗只記 log,不往外丟,避免拖垮 LINE。

export const DEFAULT_ACK_EMOJI = "👀";
export const DEFAULT_ERROR_TEXT = "助理暫時連不上，請稍後再試";
export const DEFAULT_HISTORY_LIMIT = 100;
export const DEFAULT_WEBHOOK_TIMEOUT_MS = 5000;
export const DEFAULT_HISTORY_TIMEOUT_MS = 5000;
export const DISCORD_TEXT_MAX = 2000;
export const DISCORD_PUSH_MAX_MESSAGES = 10;
// 「（10/10）\n」是 8 個 UTF-16 code unit。拆則時預留,才不會超過 Discord 單則上限。
export const DISCORD_MARKER_RESERVE = 8;
export const DISCORD_NOTIFY_MAX_CHARS =
  (DISCORD_TEXT_MAX - DISCORD_MARKER_RESERVE) * DISCORD_PUSH_MAX_MESSAGES;
export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export const DISCORD_PAYLOAD_KEYS = [
  "text",
  "rawText",
  "sourceType",
  "userId",
  "groupId",
  "roomId",
  "replyTo",
  "messageId",
  "timestamp",
  "displayName",
  "platform",
  "bot",
  "channelId",
  "guildId",
  "threadId",
  "attachments",
  "history",
];

export const DISCORD_HISTORY_KEYS = [
  "displayName",
  "isBot",
  "content",
  "timestamp",
  "attachments",
];

const BOT_NAME = /^[\p{L}\p{N}_-]{1,32}$/u;
const SNOWFLAKE = /^\d{17,20}$/;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISABLE_WORDS = new Set(["0", "false", "off", "no", "disable", "disabled"]);

const configured = new Map();
const idempotency = new Map();
const inflight = new Map();
const noted = new Set();

let fetchOverride = null;
let clientFactory = null;

export function resetDiscordStateForTests() {
  configured.clear();
  idempotency.clear();
  inflight.clear();
  noted.clear();
  fetchOverride = null;
  clientFactory = null;
}

export function setDiscordFetch(fn) {
  fetchOverride = typeof fn === "function" ? fn : null;
}

export function setDiscordClientFactory(fn) {
  clientFactory = typeof fn === "function" ? fn : null;
}

export function registerDiscordRuntime(input) {
  const config = publicConfig(input);
  if (!config?.name) return;
  configured.set(config.name.toLowerCase(), {
    config,
    client: input.client || null,
    ready: input.ready !== false && Boolean(input.client),
  });
}

function noteOnce(key, line) {
  if (noted.has(key)) return;
  noted.add(key);
  console.error(line);
}

function boundedInt(raw, fallback, min, max) {
  if (raw == null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function disabledWord(value) {
  return DISABLE_WORDS.has(String(value).trim().toLowerCase());
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff;
}

function safeSlice(text, max) {
  if (text.length <= max) return text;
  let cut = max;
  if (isHighSurrogate(text.charCodeAt(cut - 1))) cut -= 1;
  if (cut <= 0) return "";
  return text.slice(0, cut);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isSnowflake(value) {
  return typeof value === "string" && SNOWFLAKE.test(value.trim());
}

function cleanName(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !BOT_NAME.test(trimmed)) return null;
  return trimmed;
}

function parseHttpsUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return { reason: "webhook_required" };
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    return { reason: "invalid_url" };
  }
  if (url.protocol !== "https:") return { reason: "not_https" };
  if (url.username || url.password) return { reason: "url_credentials" };
  return { href: url.href };
}

function parseIdList(value) {
  if (value == null) return { ids: null };
  if (!Array.isArray(value)) return { reason: "invalid_allowlist" };
  const ids = [];
  for (const item of value) {
    if (typeof item !== "string" || !isSnowflake(item)) return { reason: "invalid_allowlist" };
    ids.push(item.trim());
  }
  return { ids };
}

function publicConfig(input) {
  if (!input || typeof input !== "object") return null;
  const name = cleanName(input.name);
  if (!name) return null;
  return {
    name,
    webhookUrl: input.webhookUrl,
    webhookAuth:
      typeof input.webhookAuth === "string" && input.webhookAuth.trim()
        ? input.webhookAuth.trim()
        : null,
    allowedChannelIds: input.allowedChannelIds ?? null,
    allowedUserIds: input.allowedUserIds ?? null,
  };
}

function parseBotEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return { reason: "invalid_entry" };
  }
  const name = cleanName(entry.name);
  if (!name) return { reason: "invalid_name" };
  if (typeof entry.token !== "string" || !entry.token.trim()) {
    return { name, reason: "token_required" };
  }
  const url = parseHttpsUrl(entry.webhookUrl);
  if (url.reason) return { name, reason: url.reason };
  const channels = parseIdList(entry.allowedChannelIds);
  if (channels.reason) return { name, reason: channels.reason };
  const users = parseIdList(entry.allowedUserIds);
  if (users.reason) return { name, reason: users.reason };
  let webhookAuth = null;
  if (entry.webhookAuth != null) {
    if (typeof entry.webhookAuth !== "string") return { name, reason: "invalid_auth" };
    webhookAuth = entry.webhookAuth.trim() || null;
  }
  return {
    bot: {
      name,
      token: entry.token.trim(),
      webhookUrl: url.href,
      webhookAuth,
      allowedChannelIds: channels.ids,
      allowedUserIds: users.ids,
    },
  };
}

export function parseDiscordBots(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return { bots: [], fatal: null, problems: 0 };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    noteOnce("fatal:invalid_json", "discord config skipped reason=invalid_json");
    return { bots: [], fatal: "invalid_json", problems: 1 };
  }
  if (!Array.isArray(parsed)) {
    noteOnce("fatal:not_array", "discord config skipped reason=not_array");
    return { bots: [], fatal: "not_array", problems: 1 };
  }
  const bots = [];
  const seen = new Set();
  let problems = 0;
  parsed.forEach((entry, index) => {
    const result = parseBotEntry(entry);
    if (!result.bot) {
      problems += 1;
      const label = result.name ? ` name=${result.name}` : ` index=${index}`;
      noteOnce(
        `skip:${index}:${result.reason}`,
        `discord bot skipped${label} reason=${result.reason}`
      );
      return;
    }
    const key = result.bot.name.toLowerCase();
    if (seen.has(key)) {
      problems += 1;
      noteOnce(
        `skip:${index}:duplicate_name`,
        `discord bot skipped name=${result.bot.name} reason=duplicate_name`
      );
      return;
    }
    seen.add(key);
    bots.push(result.bot);
  });
  return { bots, fatal: null, problems };
}

function safeParse() {
  try {
    return parseDiscordBots(process.env.DISCORD_BOTS);
  } catch (err) {
    noteOnce(
      "fatal:config_error",
      `discord config skipped reason=config_error name=${err?.name || "Error"}`
    );
    return { bots: [], fatal: "config_error", problems: 1 };
  }
}

export function describeDiscordConfig() {
  const parsed = safeParse();
  if (parsed.fatal || (parsed.problems > 0 && parsed.bots.length === 0)) {
    return "DISCORD_BOTS 無法使用,Discord 已關閉";
  }
  if (parsed.bots.length === 0) return "DISCORD_BOTS 未設定,Discord 已關閉";
  return `Discord 轉發已啟用 bots=${parsed.bots.map((bot) => bot.name).join(",")}`;
}

export function discordEnabled() {
  const parsed = safeParse();
  return parsed.bots.length > 0;
}

export function historyLimit() {
  return boundedInt(process.env.DISCORD_HISTORY_LIMIT, DEFAULT_HISTORY_LIMIT, 1, 100);
}

export function webhookTimeoutMs() {
  return boundedInt(
    process.env.DISCORD_WEBHOOK_TIMEOUT_MS,
    DEFAULT_WEBHOOK_TIMEOUT_MS,
    100,
    20000
  );
}

function historyTimeoutMs(override) {
  if (Number.isFinite(override)) return override;
  return DEFAULT_HISTORY_TIMEOUT_MS;
}

function ackDisabled() {
  const flag = process.env.DISCORD_ACK;
  return typeof flag === "string" && disabledWord(flag);
}

export function discordAckEmoji() {
  if (ackDisabled()) return null;
  if (!Object.prototype.hasOwnProperty.call(process.env, "DISCORD_ACK_EMOJI")) {
    return DEFAULT_ACK_EMOJI;
  }
  const custom = process.env.DISCORD_ACK_EMOJI;
  if (typeof custom !== "string") return null;
  const trimmed = custom.trim();
  if (!trimmed || disabledWord(trimmed) || /[\r\n]/.test(trimmed) || trimmed.length > 64) {
    return null;
  }
  return trimmed;
}

export function discordAckText() {
  if (ackDisabled()) return null;
  if (!Object.prototype.hasOwnProperty.call(process.env, "DISCORD_ACK_TEXT")) return null;
  const custom = process.env.DISCORD_ACK_TEXT;
  if (typeof custom !== "string" || !custom.trim() || disabledWord(custom)) return null;
  return safeSlice(custom.trim(), 1000);
}

export function discordErrorText() {
  const custom = process.env.DISCORD_ERROR_TEXT;
  if (typeof custom === "string" && custom.trim()) return safeSlice(custom.trim(), 1000);
  return DEFAULT_ERROR_TEXT;
}

export function isExplicitBotMention(message, botUserId) {
  if (!message || typeof botUserId !== "string" || !botUserId) return false;
  if (message.system === true) return false;
  const author = message.author;
  if (!author || author.bot === true) return false;
  if (author.id === botUserId) return false;
  const content = typeof message.content === "string" ? message.content : "";
  if (!content) return false;
  if (!new RegExp(`<@!?${escapeRegExp(botUserId)}(?!\\d)>`).test(content)) return false;
  const users = message.mentions?.users;
  if (users && typeof users.has === "function" && !users.has(botUserId)) return false;
  return true;
}

export function channelPermitted(allowedChannelIds, channel) {
  if (allowedChannelIds == null) return true;
  if (!Array.isArray(allowedChannelIds) || allowedChannelIds.length === 0) return false;
  const id = typeof channel?.id === "string" ? channel.id : "";
  if (id && allowedChannelIds.includes(id)) return true;
  const parentId = channel?.parentId || channel?.parent?.id || "";
  return typeof parentId === "string" && parentId.length > 0 && allowedChannelIds.includes(parentId);
}

export function userPermitted(allowedUserIds, userId) {
  if (allowedUserIds == null) return true;
  if (!Array.isArray(allowedUserIds) || allowedUserIds.length === 0) return false;
  return typeof userId === "string" && allowedUserIds.includes(userId);
}

function collapseSpaces(text) {
  return text.replace(/[ \t\u3000]{2,}/g, " ").trim();
}

export function stripBotMention(content, botUserId) {
  const raw = typeof content === "string" ? content : "";
  if (!botUserId) return collapseSpaces(raw);
  const pattern = new RegExp(`<@!?${escapeRegExp(botUserId)}(?!\\d)>`, "g");
  return collapseSpaces(raw.replace(pattern, " "));
}

function displayNameOf(message) {
  const candidates = [
    message?.member?.displayName,
    message?.author?.globalName,
    message?.author?.username,
    message?.author?.displayName,
  ];
  for (const value of candidates) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (trimmed) return safeSlice(trimmed, 80);
  }
  return null;
}

function attachmentUrls(message) {
  const urls = [];
  const attachments = message?.attachments;
  if (!attachments) return urls;
  const values =
    typeof attachments.values === "function"
      ? [...attachments.values()]
      : Array.isArray(attachments)
        ? attachments
        : [];
  for (const item of values) {
    const url = typeof item?.url === "string" ? item.url : item?.proxyURL;
    if (typeof url === "string" && url.startsWith("https://")) urls.push(url);
  }
  return urls;
}

function locationOf(message) {
  const channel = message?.channel || {};
  const isThread = typeof channel.isThread === "function" && channel.isThread() === true;
  const threadId = isThread && typeof channel.id === "string" ? channel.id : null;
  const parentId = isThread ? channel.parentId || channel.parent?.id || null : null;
  const channelId = isThread
    ? (typeof parentId === "string" && parentId) || (typeof channel.id === "string" ? channel.id : null)
    : typeof channel.id === "string"
      ? channel.id
      : null;
  const replyTo = typeof channel.id === "string" && channel.id ? channel.id : null;
  const guildId = message?.guildId || channel.guildId || null;
  return {
    sourceType: isThread ? "thread" : "channel",
    channelId,
    threadId,
    replyTo,
    guildId: typeof guildId === "string" && guildId ? guildId : null,
  };
}

export function toHistoryEntry(message) {
  const content = typeof message?.content === "string" ? message.content : "";
  const timestamp = message?.createdTimestamp;
  return {
    displayName: displayNameOf(message),
    isBot: message?.author?.bot === true,
    content,
    timestamp: typeof timestamp === "number" && Number.isFinite(timestamp) ? timestamp : null,
    attachments: attachmentUrls(message),
  };
}

function compareId(left, right) {
  try {
    const a = BigInt(left);
    const b = BigInt(right);
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  } catch {
    return String(left).localeCompare(String(right));
  }
}

export function sortOldest(messages) {
  return [...messages].sort((a, b) => {
    const ta = typeof a?.createdTimestamp === "number" ? a.createdTimestamp : 0;
    const tb = typeof b?.createdTimestamp === "number" ? b.createdTimestamp : 0;
    if (ta !== tb) return ta - tb;
    return compareId(a?.id, b?.id);
  });
}

function batchToArray(batch) {
  if (!batch) return [];
  if (typeof batch.values === "function") return [...batch.values()];
  if (Array.isArray(batch)) return batch;
  return [];
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error("timeout");
      err.name = "TimeoutError";
      reject(err);
    }, ms);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function loadStarter(channel, currentId, list) {
  if (typeof channel?.isThread !== "function" || channel.isThread() !== true) return null;
  if (typeof channel.fetchStarterMessage !== "function") return null;
  try {
    const starter = await channel.fetchStarterMessage();
    if (!starter || starter.id === currentId) return null;
    if (list.some((item) => item?.id === starter.id)) return null;
    return starter;
  } catch (err) {
    console.error(`discord starter failed name=${err?.name || "Error"}`);
    return null;
  }
}

export async function loadHistory(message, limit) {
  const channel = message?.channel;
  let list = [];
  if (limit > 0 && typeof channel?.messages?.fetch === "function") {
    try {
      const batch = await channel.messages.fetch({
        limit,
        before: message.id,
      });
      list = batchToArray(batch).filter((item) => item && item.id !== message.id);
    } catch (err) {
      console.error(`discord history failed name=${err?.name || "Error"}`);
      list = [];
    }
  }
  const starter = await loadStarter(channel, message?.id, list);
  if (starter) list.push(starter);
  return sortOldest(list).map(toHistoryEntry);
}

export function buildDiscordPayload(message, bot, history, botUserId) {
  const rawText = typeof message?.content === "string" ? message.content : "";
  const where = locationOf(message);
  const timestamp = message?.createdTimestamp;
  return {
    text: stripBotMention(rawText, botUserId),
    rawText,
    sourceType: where.sourceType,
    userId: typeof message?.author?.id === "string" ? message.author.id : null,
    groupId: null,
    roomId: null,
    replyTo: where.replyTo,
    messageId: typeof message?.id === "string" ? message.id : null,
    timestamp: typeof timestamp === "number" && Number.isFinite(timestamp) ? timestamp : null,
    displayName: displayNameOf(message),
    platform: "discord",
    bot: bot.name,
    channelId: where.channelId,
    guildId: where.guildId,
    threadId: where.threadId,
    attachments: attachmentUrls(message),
    history: Array.isArray(history) ? history : [],
  };
}

async function drain(response) {
  if (!response) return;
  try {
    if (response.body && typeof response.body.cancel === "function") {
      await response.body.cancel();
      return;
    }
  } catch {
    // 改走下面的讀取
  }
  try {
    if (typeof response.arrayBuffer === "function") await response.arrayBuffer();
    else if (typeof response.text === "function") await response.text();
  } catch {
    // 回應本文不重要,也不記 log
  }
}

export async function postDiscordWebhook(bot, payload, fetchFn) {
  const parsed = parseHttpsUrl(bot?.webhookUrl);
  if (!parsed.href) {
    const err = new Error("discord_unconfigured");
    err.name = "DiscordUnconfigured";
    throw err;
  }
  const headers = { "Content-Type": "application/json" };
  if (bot.webhookAuth) headers.Authorization = bot.webhookAuth;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), webhookTimeoutMs());
  try {
    const response = await (fetchFn || fetchOverride || globalThis.fetch)(parsed.href, {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
      redirect: "error",
    });
    await drain(response);
    if (!response || response.ok !== true) {
      const err = new Error("discord_rejected");
      err.name = "DiscordRejected";
      const status = Number(response?.status);
      if (Number.isInteger(status)) err.status = status;
      throw err;
    }
  } finally {
    clearTimeout(timer);
  }
}

async function sendChannelText(channel, text) {
  if (!text || typeof channel?.send !== "function") return;
  try {
    await channel.send({ content: text, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`discord channel send failed name=${err?.name || "Error"}`);
  }
}

async function reactAck(message, emoji) {
  if (!emoji || typeof message?.react !== "function") return;
  try {
    await message.react(emoji);
  } catch (err) {
    console.error(`discord react failed name=${err?.name || "Error"}`);
  }
}

export async function handleDiscordMessage(message, bot, options = {}) {
  try {
    return await handleDiscordMessageInner(message, bot, options);
  } catch (err) {
    console.error(
      `discord handler failed bot=${bot?.name || ""} name=${err?.name || "Error"}`
    );
    return { forwarded: false };
  }
}

async function handleDiscordMessageInner(message, bot, options) {
  const botUserId = options.botUserId || message?.client?.user?.id || null;
  if (!bot?.name || !isExplicitBotMention(message, botUserId)) {
    return { forwarded: false };
  }
  if (!userPermitted(bot.allowedUserIds, message.author?.id)) {
    console.log(`discord skip reason=user_not_allowed bot=${bot.name}`);
    return { forwarded: false, skip: "user_not_allowed" };
  }
  if (!channelPermitted(bot.allowedChannelIds, message.channel)) {
    console.log(`discord skip reason=channel_not_allowed bot=${bot.name}`);
    return { forwarded: false, skip: "channel_not_allowed" };
  }

  const limit = historyLimit();
  let history = [];
  try {
    history = await withTimeout(
      loadHistory(message, limit),
      historyTimeoutMs(options.historyTimeoutMs)
    );
  } catch (err) {
    console.error(`discord history failed bot=${bot.name} name=${err?.name || "Error"}`);
    history = [];
  }

  const payload = buildDiscordPayload(message, bot, history, botUserId);
  try {
    await postDiscordWebhook(bot, payload, options.fetchFn);
    console.log(
      `discord forward ok bot=${bot.name} channel=${payload.channelId || ""} replyTo=${payload.replyTo || ""} history=${history.length}`
    );
  } catch (err) {
    const status = Number.isInteger(err?.status) ? String(err.status) : "unknown";
    console.error(
      `discord forward failed bot=${bot.name} status=${status} name=${err?.name || "Error"}`
    );
    await sendChannelText(message?.channel, discordErrorText());
    return { forwarded: false, error: true };
  }

  await reactAck(message, discordAckEmoji());
  const ack = discordAckText();
  if (ack) await sendChannelText(message?.channel, ack);
  return { forwarded: true };
}

function safeHardCut(text, limit) {
  let cut = Math.min(limit, text.length);
  if (cut <= 0) return 0;
  const prev = text.charCodeAt(cut - 1);
  if (prev >= 0xd800 && prev <= 0xdbff) cut -= 1;
  return cut;
}

function cutIndex(text, limit) {
  const hard = safeHardCut(text, limit);
  const minBreak = Math.floor(limit * 0.4);
  const paragraph = text.lastIndexOf("\n\n", hard);
  if (paragraph >= minBreak) return paragraph;
  const line = text.lastIndexOf("\n", hard);
  if (line >= minBreak) return line;
  return hard;
}

// 保留 Markdown。塞不進上限則數就回 null,呼叫端要整批拒絕。
export function splitDiscordText(text) {
  if (text.length <= DISCORD_TEXT_MAX) return [text];

  const limit = DISCORD_TEXT_MAX - DISCORD_MARKER_RESERVE;
  const parts = [];
  let rest = text;
  while (rest.length > 0) {
    if (parts.length === DISCORD_PUSH_MAX_MESSAGES) return null;
    if (rest.length <= limit) {
      const last = rest.replace(/\n+$/, "");
      if (last) parts.push(last);
      break;
    }
    const cut = cutIndex(rest, limit);
    if (cut <= 0) return null;
    const piece = rest.slice(0, cut).replace(/\n+$/, "");
    const next = rest.slice(cut).replace(/^\n+/, "");
    if (next.length >= rest.length) return null;
    if (piece) parts.push(piece);
    rest = next;
  }

  if (parts.length === 0 || parts.length > DISCORD_PUSH_MAX_MESSAGES) return null;
  if (parts.length === 1) return parts;
  return parts.map((part, index) => `（${index + 1}/${parts.length}）\n${part}`);
}

export function prepareDiscordMessages(raw) {
  if (typeof raw !== "string") return { error: "text_required", status: 400 };
  if (raw.length > 100000) {
    return { error: "text_too_long", status: 400, maxChars: DISCORD_NOTIFY_MAX_CHARS };
  }
  const text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!text) return { error: "text_required", status: 400 };
  const messages = splitDiscordText(text);
  if (!messages) {
    return { error: "text_too_long", status: 400, maxChars: DISCORD_NOTIFY_MAX_CHARS };
  }
  return { messages };
}

function headerValue(req, name) {
  const value = req.headers?.[name];
  if (Array.isArray(value)) return value[0];
  return value == null || value === "" ? null : value;
}

function normalizeRetryKey(value) {
  if (typeof value !== "string" || !UUID.test(value.trim())) {
    return { error: "invalid_idempotency_key" };
  }
  return { key: value.trim().toLowerCase() };
}

function readRetryKey(req, body) {
  if (
    Object.prototype.hasOwnProperty.call(body, "idempotencyKey") &&
    body.idempotencyKey != null
  ) {
    return normalizeRetryKey(body.idempotencyKey);
  }
  const fromHeader =
    headerValue(req, "idempotency-key") ?? headerValue(req, "x-line-retry-key");
  if (fromHeader == null) return { key: null };
  return normalizeRetryKey(fromHeader);
}

function numberStatus(err) {
  const status = Number(err?.status ?? err?.statusCode);
  return Number.isInteger(status) && status >= 400 && status <= 599 ? status : null;
}

function logName(value) {
  return cleanName(value) || "";
}

function logId(value) {
  return typeof value === "string" && isSnowflake(value) ? value.trim() : "";
}

function runtimeReady(runtime) {
  if (!runtime?.ready || !runtime.client) return false;
  if (typeof runtime.client.isReady === "function" && runtime.client.isReady() !== true) {
    return false;
  }
  return true;
}

function lookupBot(name) {
  const key = typeof name === "string" ? name.trim().toLowerCase() : "";
  if (!key) return { error: "bot_required", status: 400 };
  const runtime = configured.get(key);
  if (runtime && runtimeReady(runtime)) return { runtime };
  const parsed = safeParse();
  const known =
    parsed.bots.some((bot) => bot.name.toLowerCase() === key) ||
    (runtime && runtime.config);
  if (!known) {
    if (parsed.bots.length === 0 && configured.size === 0) {
      return { error: "discord_disabled", status: 503 };
    }
    return { error: "unknown_bot", status: 400 };
  }
  return { error: "discord_unavailable", status: 503 };
}

async function lookupChannel(client, id) {
  try {
    if (typeof client?.channels?.fetch === "function") {
      const channel = await client.channels.fetch(id);
      if (channel) return channel;
    }
  } catch (err) {
    console.error(`discord channel lookup failed name=${err?.name || "Error"}`);
    return null;
  }
  try {
    return client?.channels?.cache?.get?.(id) || null;
  } catch (err) {
    console.error(`discord channel lookup failed name=${err?.name || "Error"}`);
    return null;
  }
}

function pruneIdempotency(now) {
  for (const [key, entry] of idempotency) {
    if (now - entry.at >= IDEMPOTENCY_TTL_MS) idempotency.delete(key);
  }
}

function cachedBody(key) {
  if (!key) return null;
  const entry = idempotency.get(key);
  if (!entry) return null;
  if (Date.now() - entry.at >= IDEMPOTENCY_TTL_MS) {
    idempotency.delete(key);
    return null;
  }
  return entry.body;
}

function rememberBody(key, body) {
  if (!key) return;
  const now = Date.now();
  pruneIdempotency(now);
  idempotency.set(key, { at: now, body });
}

async function sendParts(channel, messages) {
  for (const content of messages) {
    await channel.send({ content, allowedMentions: { parse: [] } });
  }
}

function successBody({ name, to, messages, retryKey }) {
  return {
    ok: true,
    platform: "discord",
    bot: name,
    to,
    messageCount: messages.length,
    retryKey: retryKey || null,
  };
}

export async function handleDiscordNotify(req, res) {
  const body = req.body || {};
  const prepared = prepareDiscordMessages(body.text);
  if (prepared.error) {
    const payload = { ok: false, error: prepared.error };
    if (prepared.maxChars) payload.maxChars = prepared.maxChars;
    res.status(prepared.status).json(payload);
    return;
  }

  const retry = readRetryKey(req, body);
  if (retry.error) {
    res.status(400).json({ ok: false, error: retry.error });
    return;
  }

  const found = lookupBot(body.bot);
  if (found.error) {
    const payload = { ok: false, error: found.error };
    const label = logName(body.bot);
    if (label) payload.bot = label;
    res.status(found.status).json(payload);
    return;
  }

  const { runtime } = found;
  const to = typeof body.to === "string" ? body.to.trim() : "";
  if (!isSnowflake(to)) {
    res.status(400).json({ ok: false, error: "invalid_target", bot: runtime.config.name });
    return;
  }

  if (retry.key) {
    const cached = cachedBody(retry.key);
    if (cached) {
      res.status(200).json({ ...cached, duplicate: true });
      return;
    }
    const pending = inflight.get(retry.key);
    if (pending) {
      try {
        const shared = await pending;
        res.status(200).json({ ...shared, duplicate: true });
      } catch (err) {
        const status = numberStatus(err);
        const payload = {
          ok: false,
          error: "discord_send_failed",
          platform: "discord",
          bot: runtime.config.name,
          to,
        };
        if (status != null) payload.status = status;
        res.status(502).json(payload);
      }
      return;
    }
  }

  const channel = await lookupChannel(runtime.client, to);
  if (!channel || typeof channel.send !== "function") {
    console.error(
      `discord notify rejected bot=${runtime.config.name} to=${logId(to)} error=channel_not_allowed`
    );
    res.status(403).json({
      ok: false,
      error: "channel_not_allowed",
      platform: "discord",
      bot: runtime.config.name,
      to,
    });
    return;
  }
  if (!channelPermitted(runtime.config.allowedChannelIds, channel)) {
    console.error(
      `discord notify rejected bot=${runtime.config.name} to=${to} error=channel_not_allowed`
    );
    res.status(403).json({
      ok: false,
      error: "channel_not_allowed",
      platform: "discord",
      bot: runtime.config.name,
      to,
    });
    return;
  }

  const produce = async () => {
    await sendParts(channel, prepared.messages);
    return successBody({
      name: runtime.config.name,
      to,
      messages: prepared.messages,
      retryKey: retry.key,
    });
  };

  let task = null;
  if (retry.key) {
    task = produce();
    inflight.set(retry.key, task);
  }

  try {
    const responseBody = await (task || produce());
    if (retry.key) rememberBody(retry.key, responseBody);
    const chars = prepared.messages.reduce((sum, part) => sum + part.length, 0);
    console.log(
      `discord notify ok bot=${runtime.config.name} to=${to} parts=${prepared.messages.length} chars=${chars} retry=${retry.key ? "yes" : "no"}`
    );
    res.status(200).json(responseBody);
  } catch (err) {
    const status = numberStatus(err);
    console.error(
      `discord notify failed bot=${runtime.config.name} to=${to} name=${err?.name || "Error"}`
    );
    const payload = {
      ok: false,
      error: "discord_send_failed",
      platform: "discord",
      bot: runtime.config.name,
      to,
    };
    if (status != null) payload.status = status;
    if (!res.headersSent) res.status(502).json(payload);
  } finally {
    if (retry.key) inflight.delete(retry.key);
  }
}

async function createDiscordClient(bot) {
  if (clientFactory) return clientFactory({ name: bot.name });
  const { Client, GatewayIntentBits } = await import("discord.js");
  return new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      // Message Content 是特權 intent。沒開的話,歷史訊息的 content 會是空的。
      GatewayIntentBits.MessageContent,
    ],
    allowedMentions: { parse: [] },
  });
}

async function startOne(bot) {
  const key = bot.name.toLowerCase();
  const config = {
    name: bot.name,
    webhookUrl: bot.webhookUrl,
    webhookAuth: bot.webhookAuth,
    allowedChannelIds: bot.allowedChannelIds,
    allowedUserIds: bot.allowedUserIds,
  };
  let client;
  try {
    client = await createDiscordClient(bot);
  } catch (err) {
    console.error(`discord client failed bot=${bot.name} name=${err?.name || "Error"}`);
    configured.set(key, { config, client: null, ready: false });
    return;
  }
  if (!client || typeof client.login !== "function") {
    console.error(`discord client failed bot=${bot.name} name=TypeError`);
    configured.set(key, { config, client: null, ready: false });
    return;
  }

  const previous = configured.get(key);
  if (previous?.client && previous.client !== client && typeof previous.client.destroy === "function") {
    try {
      previous.client.destroy();
    } catch (err) {
      console.error(`discord destroy failed bot=${bot.name} name=${err?.name || "Error"}`);
    }
  }

  if (typeof client.on === "function") {
    client.on("error", (err) => {
      console.error(`discord client error bot=${bot.name} name=${err?.name || "Error"}`);
    });
    client.on("shardError", (err) => {
      console.error(`discord shard error bot=${bot.name} name=${err?.name || "Error"}`);
    });
    client.on("messageCreate", (message) => {
      const runtime = configured.get(key);
      if (!runtime?.config) return;
      const botUserId = client.user?.id || message?.client?.user?.id || null;
      void handleDiscordMessage(message, runtime.config, { botUserId });
    });
  }

  configured.set(key, { config, client, ready: false });
  try {
    await client.login(bot.token);
    const runtime = configured.get(key);
    if (runtime && runtime.client === client) runtime.ready = true;
    console.log(`discord login ok bot=${bot.name}`);
  } catch (err) {
    console.error(`discord login failed bot=${bot.name} name=${err?.name || "Error"}`);
    const runtime = configured.get(key);
    if (runtime && runtime.client === client) {
      runtime.ready = false;
      runtime.client = null;
    }
    try {
      if (typeof client.destroy === "function") client.destroy();
    } catch (destroyErr) {
      console.error(`discord destroy failed bot=${bot.name} name=${destroyErr?.name || "Error"}`);
    }
  }
}

export async function startDiscordBots() {
  const parsed = safeParse();
  if (!parsed.bots.length) return;
  for (const bot of parsed.bots) {
    try {
      await startOne(bot);
    } catch (err) {
      console.error(`discord start failed bot=${bot.name} name=${err?.name || "Error"}`);
    }
  }
}

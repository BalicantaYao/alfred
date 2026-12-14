// 驗證 Discord 行程助理:點名才轉發、歷史訊息、允許清單、假的 client / fetch,
// webhook 失敗、/notify 回帖與拆則,以及沒設定時 LINE 維持原樣。
//   node scripts/verify-discord.js
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "alfred-discord-"));
const NOTIFY = "notify-test-token";
const TOKEN_A = "discord-bot-token-DO-NOT-LOG-a";
const TOKEN_B = "discord-bot-token-DO-NOT-LOG-b";
const AUTH_A = "Bearer super-secret-discord-auth-a";
const AUTH_B = "Bearer super-secret-discord-auth-b";
const PHRASE = "PHRASE_DO_NOT_LOG_9f3a";
const BODY_SECRET = "BODY_DO_NOT_LOG_77";
const FILE_SECRET = "https://cdn.example/do-not-log-file.png";
const WEBHOOK_A = "https://assistant.example/sendai";
const WEBHOOK_B = "https://assistant.example/iceland";
const URL_SECRET = "http://secret-host.example/path?token=abc";
const CRED_SECRET = "https://user:s3cret@assistant.example/hook";
const CHANNEL = "111111111111111111";
const OTHER_CHANNEL = "222222222222222222";
const THREAD = "333333333333333333";
const USER_ID = "555555555555555555";
const OTHER_USER = "666666666666666666";
const BOT_ID = "777777777777777777";
const BOT_ID_B = "888888888888888888";
const GUILD = "999999999999999999";
const LINE_USER = "U" + "ab".repeat(16);
const RETRY = "123e4567-e89b-12d3-a456-426614174000";
const RETRY_B = "123e4567-e89b-12d3-a456-426614174001";

for (const key of [
  "DISCORD_BOTS",
  "DISCORD_HISTORY_LIMIT",
  "DISCORD_WEBHOOK_TIMEOUT_MS",
  "DISCORD_ACK",
  "DISCORD_ACK_EMOJI",
  "DISCORD_ACK_TEXT",
  "DISCORD_ERROR_TEXT",
  "ASSISTANT_WEBHOOK_URL",
  "ASSISTANT_WEBHOOK_AUTH",
  "ASSISTANT_ALLOWED_USER_IDS",
  "ASSISTANT_ALLOWED_GROUP_IDS",
  "ASSISTANT_ACK",
  "ASSISTANT_ACK_TEXT",
  "NOTIFY_OWNER_ID",
  "NOTIFY_LINE_TO",
  "NOTIFY_TOKEN",
  "DATABASE_URL",
  "ANTHROPIC_API_KEY",
  "GEMINI_API_KEY",
  "LLM_PROVIDER",
]) {
  delete process.env[key];
}
process.env.DATA_DIR = tmp;
process.env.LINE_CHANNEL_SECRET = "test-channel-secret";
process.env.LINE_CHANNEL_ACCESS_TOKEN = "test-channel-token";
process.env.NOTIFY_TOKEN = NOTIFY;

let passed = 0;
const logs = [];

function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
  } catch (err) {
    err.message = `${name}: ${err.message}`;
    throw err;
  }
}

function hookConsole() {
  const original = {};
  for (const method of ["log", "info", "warn", "error", "debug"]) {
    original[method] = console[method];
    console[method] = (...args) => {
      logs.push(
        args
          .map((part) => {
            if (typeof part === "string") return part;
            if (part instanceof Error) return `${part.name} ${part.message}`;
            return String(part);
          })
          .join(" ")
      );
    };
  }
  return () => {
    for (const method of Object.keys(original)) console[method] = original[method];
  };
}

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
    server.on("error", reject);
  });
}

async function post(server, { pathname = "/notify", headers = {}, body, raw } = {}) {
  const { port } = server.address();
  const payload = raw != null ? raw : body == null ? undefined : JSON.stringify(body);
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: "POST",
    headers: {
      ...(raw == null && body != null ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: payload,
    signal: AbortSignal.timeout(5000),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

function authHeaders(extra = {}) {
  return { authorization: `Bearer ${NOTIFY}`, ...extra };
}

function mentionsOf(ids, extra = {}) {
  const users = new Map(ids.map((id) => [id, { id }]));
  return { users, everyone: false, repliedUser: null, ...extra };
}

function makeMessage({
  content,
  author,
  channel,
  id = "900000000000000099",
  timestamp = 1760598000000,
  mentions,
  attachments,
  system = false,
  client,
}) {
  const reactions = [];
  const sends = [];
  const fetches = [];
  const ch = channel || {
    id: CHANNEL,
    guildId: GUILD,
    parentId: null,
    isThread: () => false,
    messages: {
      fetch: async (options) => {
        fetches.push(options);
        return new Map();
      },
    },
    send: async (payload) => {
      sends.push(payload);
      return payload;
    },
  };
  if (!ch.sends) ch.sends = sends;
  if (!ch.fetches) ch.fetches = fetches;
  const message = {
    id,
    content,
    system,
    createdTimestamp: timestamp,
    guildId: GUILD,
    author: author || { id: USER_ID, bot: false, username: "ming", globalName: "小明" },
    member: { displayName: "小明" },
    mentions: mentions || mentionsOf([BOT_ID]),
    attachments: attachments || new Map(),
    channel: ch,
    client: client || { user: { id: BOT_ID } },
    react: async (emoji) => {
      reactions.push(emoji);
    },
    reactions,
  };
  return message;
}

const restoreConsole = hookConsole();
const discord = await import("../discordBot.js");
const index = await import("../index.js");
const notify = await import("../notify.js");
const storage = await import("../storage.js");

const calls = [];
const pushes = [];
let pushImpl = async (body, retryKey) => {
  pushes.push({ body, retryKey });
  return { sentMessages: [] };
};
const lineClient = {
  pushMessage(body, retryKey) {
    return pushImpl(body, retryKey);
  },
  async replyMessage() {},
};

function installFetch(impl) {
  discord.setDiscordFetch(async (url, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    const call = {
      url,
      method: options.method,
      headers: { ...options.headers },
      body,
      redirect: options.redirect,
      signal: options.signal,
    };
    calls.push(call);
    if (impl) return impl(call, options);
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) };
  });
}

function resetCase() {
  calls.length = 0;
  discord.resetDiscordStateForTests();
  delete process.env.DISCORD_BOTS;
  delete process.env.DISCORD_HISTORY_LIMIT;
  delete process.env.DISCORD_WEBHOOK_TIMEOUT_MS;
  delete process.env.DISCORD_ACK;
  delete process.env.DISCORD_ACK_EMOJI;
  delete process.env.DISCORD_ACK_TEXT;
  delete process.env.DISCORD_ERROR_TEXT;
  installFetch();
}

function botConfig(extra = {}) {
  return {
    name: "sendai",
    webhookUrl: WEBHOOK_A,
    webhookAuth: AUTH_A,
    allowedChannelIds: null,
    allowedUserIds: null,
    ...extra,
  };
}

let server;

async function main() {
  await check("import 時沒設定 Discord,不會建立連線", () => {
    assert.match(logs.join("\n"), /DISCORD_BOTS 未設定,Discord 已關閉/);
    assert.equal(discord.discordEnabled(), false);
  });

  await check("壞掉的 JSON、http、帳密網址都不會啟用,log 不含密文", () => {
    resetCase();
    process.env.DISCORD_BOTS = `[{"token":"${TOKEN_A}"}`;
    assert.equal(discord.discordEnabled(), false);
    assert.match(discord.describeDiscordConfig(), /無法使用/);
    process.env.DISCORD_BOTS = JSON.stringify([
      { name: `${TOKEN_A}.leak`, token: TOKEN_A, webhookUrl: WEBHOOK_A },
    ]);
    assert.equal(discord.discordEnabled(), false);
    process.env.DISCORD_BOTS = JSON.stringify([
      { name: "bad", token: TOKEN_A, webhookUrl: URL_SECRET, webhookAuth: AUTH_A },
      { name: "creds", token: TOKEN_B, webhookUrl: CRED_SECRET, webhookAuth: AUTH_B },
      {
        name: "sendai",
        token: TOKEN_A,
        webhookUrl: WEBHOOK_A,
        webhookAuth: `  ${AUTH_A}  `,
        allowedChannelIds: "111",
      },
    ]);
    assert.equal(discord.discordEnabled(), false);
    const blob = logs.join("\n");
    assert.equal(blob.includes(TOKEN_A), false);
    assert.equal(blob.includes(TOKEN_B), false);
    assert.equal(blob.includes(AUTH_A), false);
    assert.equal(blob.includes("secret-host"), false);
    assert.equal(blob.includes("token=abc"), false);
    assert.equal(blob.includes("s3cret"), false);
    assert.match(blob, /reason=invalid_json/);
    assert.match(blob, /reason=invalid_name/);
    assert.match(blob, /reason=not_https/);
    assert.match(blob, /reason=url_credentials/);
    assert.match(blob, /reason=invalid_allowlist/);
  });

  await check("合法的一筆會留下,重複名稱與空陣列允許清單依規則處理", () => {
    resetCase();
    process.env.DISCORD_BOTS = JSON.stringify([
      { name: "skip", token: "", webhookUrl: WEBHOOK_A },
      { name: "sendai", token: TOKEN_A, webhookUrl: WEBHOOK_A, webhookAuth: AUTH_A },
      {
        name: "Sendai",
        token: TOKEN_B,
        webhookUrl: WEBHOOK_B,
        allowedChannelIds: [],
        allowedUserIds: [],
      },
      { name: "iceland", token: TOKEN_B, webhookUrl: WEBHOOK_B },
    ]);
    assert.equal(discord.discordEnabled(), true);
    assert.match(discord.describeDiscordConfig(), /bots=sendai,iceland/);
    assert.equal(logs.join("\n").includes(TOKEN_A), false);
    assert.equal(discord.channelPermitted(null, { id: CHANNEL }), true);
    assert.equal(discord.channelPermitted([], { id: CHANNEL }), false);
    assert.equal(discord.userPermitted(null, USER_ID), true);
    assert.equal(discord.userPermitted([], USER_ID), false);
    assert.equal(discord.channelPermitted([CHANNEL], { id: THREAD, parentId: CHANNEL }), true);
  });

  await check("確認反應可關、可改,失敗句有預設", () => {
    resetCase();
    assert.equal(discord.discordAckEmoji(), discord.DEFAULT_ACK_EMOJI);
    assert.equal(discord.discordAckText(), null);
    process.env.DISCORD_ACK_EMOJI = " ✅ ";
    assert.equal(discord.discordAckEmoji(), "✅");
    process.env.DISCORD_ACK_TEXT = " 想一下 ";
    assert.equal(discord.discordAckText(), "想一下");
    process.env.DISCORD_ACK = "false";
    assert.equal(discord.discordAckEmoji(), null);
    assert.equal(discord.discordAckText(), null);
    delete process.env.DISCORD_ACK;
    process.env.DISCORD_ACK_EMOJI = "off";
    assert.equal(discord.discordAckEmoji(), null);
    delete process.env.DISCORD_ACK_EMOJI;
    delete process.env.DISCORD_ACK_TEXT;
    process.env.DISCORD_ERROR_TEXT = " 等一下 ";
    assert.equal(discord.discordErrorText(), "等一下");
    delete process.env.DISCORD_ERROR_TEXT;
    assert.equal(discord.discordErrorText(), discord.DEFAULT_ERROR_TEXT);
  });

  await check("拆則保留 Markdown,不切半個 emoji,超過則數整批拒絕", () => {
    const exact = discord.splitDiscordText("a".repeat(discord.DISCORD_TEXT_MAX));
    assert.equal(exact.length, 1);
    assert.equal(exact[0].includes("（"), false);

    const split = discord.splitDiscordText("a".repeat(discord.DISCORD_TEXT_MAX + 1));
    assert.equal(split.length, 2);
    assert.ok(split.every((part) => part.length <= discord.DISCORD_TEXT_MAX));
    assert.match(split[0], /^（1\/2）\n/);

    const emoji = "😀";
    const text = "a".repeat(1991) + emoji + "b".repeat(200);
    const parts = discord.splitDiscordText(text);
    assert.ok(parts);
    assert.ok(parts.every((part) => part.length <= discord.DISCORD_TEXT_MAX && !hasLoneSurrogate(part)));
    assert.match(parts.join("\n"), /😀/);

    const left = "甲".repeat(1500);
    const right = "乙".repeat(1500);
    const paras = discord.splitDiscordText(`${left}\n\n${right}`);
    assert.equal(paras.length, 2);
    assert.equal(paras[0].includes("乙"), false);
    assert.match(paras[1], /乙/);

    const markdown = discord.prepareDiscordMessages(`**${PHRASE}**\n[行程](https://example.com/a)`);
    assert.equal(markdown.messages.length, 1);
    assert.match(markdown.messages[0], /\*\*/);
    assert.match(markdown.messages[0], /\[行程\]\(https:\/\/example\.com\/a\)/);

    const fit = discord.prepareDiscordMessages("a".repeat(discord.DISCORD_NOTIFY_MAX_CHARS));
    assert.equal(fit.messages.length, discord.DISCORD_PUSH_MAX_MESSAGES);
    assert.ok(fit.messages.every((part) => part.length <= discord.DISCORD_TEXT_MAX));
    const overflow = discord.prepareDiscordMessages("a".repeat(discord.DISCORD_NOTIFY_MAX_CHARS + 1));
    assert.equal(overflow.error, "text_too_long");
    assert.equal(overflow.maxChars, discord.DISCORD_NOTIFY_MAX_CHARS);
  });

  await check("沒點名、@everyone、回覆釘選、Bot 自己都不轉發", async () => {
    resetCase();
    const bot = botConfig();
    const silent = makeMessage({ content: `今天天氣真好 ${PHRASE}`, mentions: mentionsOf([]) });
    const plain = await discord.handleDiscordMessage(silent, bot, { botUserId: BOT_ID });
    assert.equal(plain.forwarded, false);
    assert.equal(calls.length, 0);
    assert.equal(silent.reactions.length, 0);
    assert.equal(silent.channel.sends.length, 0);
    assert.equal(silent.channel.fetches.length, 0);

    const everyone = makeMessage({
      content: "@everyone 出發",
      mentions: mentionsOf([], { everyone: true }),
    });
    assert.equal((await discord.handleDiscordMessage(everyone, bot, { botUserId: BOT_ID })).forwarded, false);

    const here = makeMessage({
      content: "@here 出發",
      mentions: mentionsOf([], { everyone: true }),
    });
    assert.equal((await discord.handleDiscordMessage(here, bot, { botUserId: BOT_ID })).forwarded, false);

    const replyOnly = makeMessage({
      content: `我回你 ${PHRASE}`,
      mentions: mentionsOf([BOT_ID], { repliedUser: { id: BOT_ID } }),
    });
    assert.equal((await discord.handleDiscordMessage(replyOnly, bot, { botUserId: BOT_ID })).forwarded, false);

    const fromBot = makeMessage({
      content: `<@${BOT_ID}> ${PHRASE}`,
      author: { id: "123123123123123123", bot: true, username: "other" },
    });
    assert.equal((await discord.handleDiscordMessage(fromBot, bot, { botUserId: BOT_ID })).forwarded, false);

    const self = makeMessage({
      content: `<@${BOT_ID}> ${PHRASE}`,
      author: { id: BOT_ID, bot: false, username: "sendai" },
    });
    assert.equal((await discord.handleDiscordMessage(self, bot, { botUserId: BOT_ID })).forwarded, false);
    assert.equal(calls.length, 0);
  });

  await check("點名才轉發,歷史由舊到新,討論串補開頭訊息", async () => {
    resetCase();
    process.env.DISCORD_HISTORY_LIMIT = "2";
    const older = {
      id: "100000000000000010",
      content: `更早 ${PHRASE}`,
      createdTimestamp: 1000,
      author: { id: OTHER_USER, bot: false, username: "wife", globalName: "太太" },
      attachments: new Map([
        ["a", { url: FILE_SECRET }],
        ["b", { url: "http://insecure.example/x.png" }],
      ]),
    };
    const mid = {
      id: "100000000000000020",
      content: "中間",
      createdTimestamp: 3000,
      author: { id: BOT_ID, bot: true, username: "sendai" },
      attachments: new Map(),
    };
    const newer = {
      id: "100000000000000030",
      content: "較新",
      createdTimestamp: 2000,
      author: { id: USER_ID, bot: false, username: "ming" },
      member: { displayName: "小明" },
      attachments: new Map(),
    };
    const fetched = [newer, mid];
    const channel = {
      id: THREAD,
      guildId: GUILD,
      parentId: CHANNEL,
      isThread: () => true,
      fetches: [],
      sends: [],
      messages: {
        fetch: async (options) => {
          channel.fetches.push(options);
          return new Map(fetched.map((item) => [item.id, item]));
        },
      },
      fetchStarterMessage: async () => older,
      send: async (payload) => {
        channel.sends.push(payload);
      },
    };
    const content = `<@!${BOT_ID}> 明天會下雨嗎 ${PHRASE} <@${OTHER_USER}>`;
    const message = makeMessage({
      content,
      channel,
      id: "900000000000000099",
      timestamp: 4000,
      attachments: new Map([["now", { url: "https://cdn.example/now.png" }]]),
    });
    const result = await discord.handleDiscordMessage(message, botConfig(), { botUserId: BOT_ID });
    assert.equal(result.forwarded, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, WEBHOOK_A);
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].redirect, "error");
    assert.equal(calls[0].headers.Authorization, AUTH_A);
    assert.equal(calls[0].headers["Content-Type"], "application/json");
    assert.deepEqual(Object.keys(calls[0].body), discord.DISCORD_PAYLOAD_KEYS);
    assert.equal(calls[0].body.text, `明天會下雨嗎 ${PHRASE} <@${OTHER_USER}>`);
    assert.equal(calls[0].body.rawText, content);
    assert.equal(calls[0].body.platform, "discord");
    assert.equal(calls[0].body.bot, "sendai");
    assert.equal(calls[0].body.userId, USER_ID);
    assert.equal(calls[0].body.displayName, "小明");
    assert.equal(calls[0].body.channelId, CHANNEL);
    assert.equal(calls[0].body.guildId, GUILD);
    assert.equal(calls[0].body.threadId, THREAD);
    assert.equal(calls[0].body.replyTo, THREAD);
    assert.equal(calls[0].body.groupId, null);
    assert.equal(calls[0].body.roomId, null);
    assert.equal(calls[0].body.sourceType, "thread");
    assert.equal(calls[0].body.messageId, "900000000000000099");
    assert.equal(calls[0].body.timestamp, 4000);
    assert.deepEqual(calls[0].body.attachments, ["https://cdn.example/now.png"]);
    assert.equal(calls[0].body.history.length, 3);
    assert.deepEqual(
      calls[0].body.history.map((item) => item.timestamp),
      [1000, 2000, 3000]
    );
    assert.deepEqual(Object.keys(calls[0].body.history[0]), discord.DISCORD_HISTORY_KEYS);
    assert.equal(calls[0].body.history[0].displayName, "太太");
    assert.equal(calls[0].body.history[0].isBot, false);
    assert.equal(calls[0].body.history[0].content, `更早 ${PHRASE}`);
    assert.deepEqual(calls[0].body.history[0].attachments, [FILE_SECRET]);
    assert.equal(calls[0].body.history[2].isBot, true);
    assert.equal(calls[0].body.history.some((item) => item.content === content), false);
    assert.equal(channel.fetches[0].before, message.id);
    assert.equal(channel.fetches[0].limit, 2);
    assert.deepEqual(message.reactions, ["👀"]);
    assert.equal(channel.sends.length, 0);
    assert.equal(JSON.stringify(calls[0].body).includes(TOKEN_A), false);
    assert.equal(JSON.stringify(calls[0].body).includes(AUTH_A), false);
    assert.match(logs.join("\n"), /discord forward ok bot=sendai/);
    assert.equal(logs.join("\n").includes(PHRASE), false);
    assert.equal(logs.join("\n").includes(FILE_SECRET), false);
  });

  await check("允許清單擋人與擋頻道時不抓歷史也不打 webhook", async () => {
    resetCase();
    const userBlocked = makeMessage({ content: `<@${BOT_ID}> 嗨` });
    const userResult = await discord.handleDiscordMessage(
      userBlocked,
      botConfig({ allowedUserIds: [OTHER_USER] }),
      { botUserId: BOT_ID }
    );
    assert.equal(userResult.forwarded, false);
    assert.equal(userResult.skip, "user_not_allowed");
    assert.equal(calls.length, 0);
    assert.equal(userBlocked.channel.fetches.length, 0);
    assert.match(logs.at(-1), /reason=user_not_allowed/);

    const channelBlocked = makeMessage({ content: `<@${BOT_ID}> 嗨` });
    const channelResult = await discord.handleDiscordMessage(
      channelBlocked,
      botConfig({ allowedChannelIds: [OTHER_CHANNEL] }),
      { botUserId: BOT_ID }
    );
    assert.equal(channelResult.skip, "channel_not_allowed");
    assert.equal(calls.length, 0);
    assert.equal(channelBlocked.channel.fetches.length, 0);

    const allowed = makeMessage({ content: `<@${BOT_ID}> 可以` });
    const ok = await discord.handleDiscordMessage(
      allowed,
      botConfig({ allowedUserIds: [USER_ID], allowedChannelIds: [CHANNEL] }),
      { botUserId: BOT_ID }
    );
    assert.equal(ok.forwarded, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.replyTo, CHANNEL);
    assert.equal(calls[0].body.threadId, null);
    assert.equal(calls[0].body.sourceType, "channel");
  });

  await check("另外一個行程打到自己的 webhook,點名與 @everyone 同時出現仍轉發", async () => {
    resetCase();
    const iceland = makeMessage({
      content: `<@${BOT_ID_B}> 冰島 ${PHRASE}`,
      mentions: mentionsOf([BOT_ID_B]),
      client: { user: { id: BOT_ID_B } },
    });
    const result = await discord.handleDiscordMessage(
      iceland,
      botConfig({ name: "iceland", webhookUrl: WEBHOOK_B, webhookAuth: AUTH_B }),
      { botUserId: BOT_ID_B }
    );
    assert.equal(result.forwarded, true);
    assert.equal(calls[0].url, WEBHOOK_B);
    assert.equal(calls[0].headers.Authorization, AUTH_B);
    assert.equal(calls[0].body.bot, "iceland");
    assert.equal(calls[0].body.text, `冰島 ${PHRASE}`);

    resetCase();
    const both = makeMessage({
      content: `@everyone <@${BOT_ID}> 一起`,
      mentions: mentionsOf([BOT_ID], { everyone: true }),
    });
    assert.equal((await discord.handleDiscordMessage(both, botConfig(), { botUserId: BOT_ID })).forwarded, true);

    resetCase();
    const replied = makeMessage({
      content: `<@${BOT_ID}> 好`,
      mentions: mentionsOf([BOT_ID], { repliedUser: { id: BOT_ID } }),
    });
    assert.equal((await discord.handleDiscordMessage(replied, botConfig(), { botUserId: BOT_ID })).forwarded, true);
  });

  await check("webhook 失敗改送錯誤句且不標反應;歷史失敗仍轉發", async () => {
    resetCase();
    installFetch(async () => ({
      ok: false,
      status: 502,
      arrayBuffer: async () => Buffer.from(BODY_SECRET),
    }));
    const failed = makeMessage({ content: `<@${BOT_ID}> ${PHRASE}` });
    const result = await discord.handleDiscordMessage(failed, botConfig(), { botUserId: BOT_ID });
    assert.equal(result.forwarded, false);
    assert.equal(result.error, true);
    assert.equal(failed.reactions.length, 0);
    assert.equal(failed.channel.sends.length, 1);
    assert.equal(failed.channel.sends[0].content, discord.DEFAULT_ERROR_TEXT);
    assert.deepEqual(failed.channel.sends[0].allowedMentions, { parse: [] });
    assert.match(logs.join("\n"), /status=502/);
    assert.equal(logs.join("\n").includes(PHRASE), false);
    assert.equal(logs.join("\n").includes(BODY_SECRET), false);
    assert.equal(logs.join("\n").includes(AUTH_A), false);

    resetCase();
    process.env.DISCORD_ACK = "off";
    process.env.DISCORD_ACK_TEXT = "不該出現";
    const quiet = makeMessage({ content: `<@${BOT_ID}> 悄悄` });
    assert.equal((await discord.handleDiscordMessage(quiet, botConfig(), { botUserId: BOT_ID })).forwarded, true);
    assert.equal(quiet.reactions.length, 0);
    assert.equal(quiet.channel.sends.length, 0);

    resetCase();
    process.env.DISCORD_ACK_TEXT = "收到";
    const acked = makeMessage({ content: `<@${BOT_ID}> 有確認` });
    assert.equal((await discord.handleDiscordMessage(acked, botConfig(), { botUserId: BOT_ID })).forwarded, true);
    assert.deepEqual(acked.reactions, ["👀"]);
    assert.equal(acked.channel.sends[0].content, "收到");

    resetCase();
    process.env.DISCORD_WEBHOOK_TIMEOUT_MS = "80";
    installFetch(
      (_call, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () => {
            const err = new Error(`aborted ${TOKEN_A} ${PHRASE}`);
            err.name = "AbortError";
            reject(err);
          });
        })
    );
    const timed = makeMessage({ content: `<@${BOT_ID}> 等太久` });
    const started = Date.now();
    const timedResult = await discord.handleDiscordMessage(timed, botConfig(), { botUserId: BOT_ID });
    assert.equal(timedResult.error, true);
    assert.ok(Date.now() - started < 2000);
    assert.equal(timed.channel.sends[0].content, discord.DEFAULT_ERROR_TEXT);
    assert.match(logs.join("\n"), /name=AbortError/);
    assert.equal(logs.join("\n").includes(TOKEN_A), false);

    resetCase();
    const broken = makeMessage({ content: `<@${BOT_ID}> 沒歷史` });
    broken.channel.messages.fetch = async () => {
      const err = new Error(`history ${PHRASE}`);
      err.name = "HistoryDown";
      throw err;
    };
    const still = await discord.handleDiscordMessage(broken, botConfig(), { botUserId: BOT_ID });
    assert.equal(still.forwarded, true);
    assert.deepEqual(calls[0].body.history, []);
    assert.match(logs.join("\n"), /name=HistoryDown/);
    assert.equal(logs.join("\n").includes(PHRASE), false);

    const hanging = makeMessage({ content: `<@${BOT_ID}> 歷史逾時` });
    hanging.channel.messages.fetch = () => new Promise(() => {});
    const timedHistory = await discord.handleDiscordMessage(hanging, botConfig(), {
      botUserId: BOT_ID,
      historyTimeoutMs: 40,
    });
    assert.equal(timedHistory.forwarded, true);
    assert.deepEqual(calls.at(-1).body.history, []);
    assert.match(logs.join("\n"), /name=TimeoutError/);
  });

  await check("沒設定時不登入;一個 Bot 登入失敗不會擋住另一個", async () => {
    resetCase();
    let factoryCalls = 0;
    discord.setDiscordClientFactory(() => {
      factoryCalls += 1;
      throw new Error("should not construct");
    });
    await discord.startDiscordBots();
    assert.equal(factoryCalls, 0);

    const logins = [];
    const destroyed = [];
    const made = [];
    process.env.DISCORD_BOTS = JSON.stringify([
      { name: "bad", token: TOKEN_A, webhookUrl: WEBHOOK_A, webhookAuth: AUTH_A },
      {
        name: "sendai",
        token: TOKEN_B,
        webhookUrl: WEBHOOK_A,
        webhookAuth: AUTH_A,
        allowedChannelIds: [CHANNEL],
      },
    ]);
    discord.setDiscordClientFactory(({ name }) => {
      const handlers = {};
      const client = {
        user: { id: name === "sendai" ? BOT_ID : BOT_ID_B },
        handlers,
        channels: {
          fetch: async (id) => ({
            id,
            parentId: null,
            isThread: () => false,
            send: async (payload) => {
              client.sent.push(payload);
              return payload;
            },
          }),
        },
        sent: [],
        on(event, fn) {
          handlers[event] = fn;
        },
        login: async (token) => {
          logins.push({ name, token });
          if (name === "bad") {
            const err = new Error(`invalid ${TOKEN_A}`);
            err.name = "TokenInvalid";
            throw err;
          }
        },
        destroy() {
          destroyed.push(name);
        },
      };
      made.push(client);
      return client;
    });
    await discord.startDiscordBots();
    assert.deepEqual(
      logins.map((item) => item.name),
      ["bad", "sendai"]
    );
    assert.equal(logins[0].token, TOKEN_A);
    assert.equal(logins[1].token, TOKEN_B);
    assert.deepEqual(destroyed, ["bad"]);
    assert.match(logs.join("\n"), /discord login failed bot=bad name=TokenInvalid/);
    assert.match(logs.join("\n"), /discord login ok bot=sendai/);
    assert.equal(logs.join("\n").includes(TOKEN_A), false);
    assert.equal(logs.join("\n").includes(TOKEN_B), false);
    assert.equal(logs.join("\n").includes(AUTH_A), false);

    const sendai = made.find((client) => client.user.id === BOT_ID);
    sendai.handlers.error(Object.assign(new Error(`boom ${TOKEN_B}`), { name: "DiscordError" }));
    assert.match(logs.join("\n"), /discord client error bot=sendai name=DiscordError/);
    assert.equal(logs.join("\n").includes(TOKEN_B), false);

    installFetch();
    const mentioned = makeMessage({ content: `<@${BOT_ID}> 從事件來` });
    sendai.handlers.messageCreate(mentioned);
    const started = Date.now();
    while (calls.length === 0 && Date.now() - started < 1000) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(calls.length, 1);
    assert.equal(calls[0].body.bot, "sendai");
    assert.equal(calls[0].body.text, "從事件來");

    const ignored = makeMessage({ content: "沒點名", mentions: mentionsOf([]) });
    const before = calls.length;
    sendai.handlers.messageCreate(ignored);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls.length, before);
  });

  server = await listen(index.createApp(lineClient));

  await check("沒有 Discord 設定時,LINE /notify 與健康檢查維持原樣", async () => {
    resetCase();
    pushes.length = 0;
    const line = await post(server, {
      headers: authHeaders(),
      body: { text: `**${PHRASE}** 看 [牙醫](https://dentist.example/a)`, to: LINE_USER },
    });
    assert.equal(line.status, 200);
    assert.equal(line.json.to, LINE_USER);
    assert.equal(line.text.includes(PHRASE), false);
    const pushed = pushes.at(-1).body.messages[0].text;
    assert.match(pushed, new RegExp(PHRASE));
    assert.equal(pushed.includes("**"), false);
    assert.match(pushed, /牙醫 \(https:\/\/dentist\.example\/a\)/);

    const disabled = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "sendai", to: CHANNEL, text: PHRASE },
    });
    assert.equal(disabled.status, 503);
    assert.equal(disabled.json.error, "discord_disabled");
    assert.equal(disabled.text.includes(PHRASE), false);
    assert.equal(pushes.length, 1);

    const { port } = server.address();
    const health = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) });
    assert.match(await health.text(), /Alfred LINE Bot is running/);
  });

  function registerSendai(channel) {
    const sends = [];
    const client = {
      channels: {
        fetch: async (id) => {
          if (channel.fetchError && id === channel.id) {
            const err = new Error(`missing ${PHRASE}`);
            err.name = "DiscordAPIError";
            err.status = 404;
            throw err;
          }
          if (id !== channel.id) return null;
          return channel;
        },
      },
    };
    channel.send = async (payload) => {
      sends.push(payload);
      if (channel.failSend) {
        const err = new Error(`upstream ${PHRASE} ${TOKEN_A}`);
        err.name = "DiscordAPIError";
        err.status = 429;
        throw err;
      }
      return payload;
    };
    discord.registerDiscordRuntime({
      name: "sendai",
      webhookUrl: WEBHOOK_A,
      webhookAuth: AUTH_A,
      allowedChannelIds: channel.allowedChannelIds,
      allowedUserIds: null,
      client,
      ready: channel.ready !== false,
    });
    return { sends, client };
  }

  await check("有 Discord 時,沒帶 platform 仍走 LINE,Markdown 會轉成純文字", async () => {
    resetCase();
    pushes.length = 0;
    const channel = { id: CHANNEL, parentId: null, isThread: () => false, allowedChannelIds: [CHANNEL] };
    const { sends } = registerSendai(channel);
    const line = await post(server, {
      headers: authHeaders(),
      body: { platform: "LINE", text: `**${PHRASE}**`, to: LINE_USER },
    });
    assert.equal(line.status, 200);
    assert.equal(pushes.at(-1).body.messages[0].text.includes("**"), false);
    assert.equal(sends.length, 0);

    const omitted = await post(server, {
      headers: authHeaders(),
      body: { text: "line-plain", to: LINE_USER },
    });
    assert.equal(omitted.status, 200);
    assert.equal(pushes.at(-1).body.to, LINE_USER);
  });

  await check("/notify 把 Discord 回覆貼回頻道,保留 Markdown 並拆開 2000 字", async () => {
    resetCase();
    const channel = { id: CHANNEL, parentId: null, isThread: () => false, allowedChannelIds: [CHANNEL] };
    const { sends } = registerSendai(channel);
    const before = logs.length;
    const res = await post(server, {
      headers: authHeaders(),
      body: {
        platform: "discord",
        bot: "sendai",
        to: ` ${CHANNEL} `,
        text: `**${PHRASE}** 看 [行程](https://example.com/a)`,
        idempotencyKey: ` ${RETRY.toUpperCase()} `,
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.ok, true);
    assert.equal(res.json.platform, "discord");
    assert.equal(res.json.bot, "sendai");
    assert.equal(res.json.to, CHANNEL);
    assert.equal(res.json.messageCount, 1);
    assert.equal(res.json.retryKey, RETRY);
    assert.equal(res.text.includes(PHRASE), false);
    assert.equal(res.text.includes(NOTIFY), false);
    assert.equal(sends.length, 1);
    assert.match(sends[0].content, new RegExp(`\\*\\*${PHRASE}\\*\\*`));
    assert.match(sends[0].content, /\[行程\]\(https:\/\/example\.com\/a\)/);
    assert.deepEqual(sends[0].allowedMentions, { parse: [] });
    const written = logs.slice(before).join("\n");
    assert.match(written, /discord notify ok bot=sendai/);
    assert.equal(written.includes(PHRASE), false);
    assert.equal(written.includes(TOKEN_A), false);
    assert.equal(written.includes(AUTH_A), false);

    const again = await post(server, {
      headers: authHeaders({ "idempotency-key": RETRY_B }),
      body: { platform: "discord", bot: "sendai", to: CHANNEL, text: "別的內容", idempotencyKey: RETRY },
    });
    assert.equal(again.status, 200);
    assert.equal(again.json.duplicate, true);
    assert.equal(again.json.messageCount, 1);
    assert.equal(sends.length, 1);

    const fromHeader = await post(server, {
      headers: authHeaders({ "idempotency-key": RETRY_B }),
      body: { platform: "discord", bot: "sendai", to: CHANNEL, text: "header" },
    });
    assert.equal(fromHeader.json.retryKey, RETRY_B);
    assert.equal(sends.length, 2);
    assert.equal(sends[1].content, "header");

    const long = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "sendai", to: CHANNEL, text: "哈".repeat(2500) },
    });
    assert.equal(long.status, 200);
    assert.ok(long.json.messageCount >= 2);
    assert.equal(sends.length, 2 + long.json.messageCount);
    const pieces = sends.slice(2);
    assert.ok(pieces.every((item) => item.content.length <= 2000));
    assert.match(pieces[0].content, /^（1\//);
    assert.match(pieces.map((item) => item.content).join("\n"), /哈{10}/);

    const thread = {
      id: THREAD,
      parentId: CHANNEL,
      isThread: () => true,
      allowedChannelIds: [CHANNEL],
    };
    resetCase();
    const threadSends = registerSendai(thread).sends;
    const inThread = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "Sendai", to: THREAD, text: "討論串" },
    });
    assert.equal(inThread.status, 200);
    assert.equal(inThread.json.bot, "sendai");
    assert.equal(threadSends[0].content, "討論串");
  });

  await check("不允許的頻道、未知 Bot、未登入、送出失敗都不會把內文寫進回應", async () => {
    resetCase();
    pushes.length = 0;
    const blocked = {
      id: OTHER_CHANNEL,
      parentId: null,
      isThread: () => false,
      allowedChannelIds: [CHANNEL],
    };
    const { sends } = registerSendai(blocked);
    const denied = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "sendai", to: OTHER_CHANNEL, text: PHRASE },
    });
    assert.equal(denied.status, 403);
    assert.equal(denied.json.error, "channel_not_allowed");
    assert.equal(denied.text.includes(PHRASE), false);
    assert.equal(sends.length, 0);

    const missing = {
      id: CHANNEL,
      parentId: null,
      isThread: () => false,
      allowedChannelIds: null,
      fetchError: true,
    };
    resetCase();
    registerSendai(missing);
    const absent = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "sendai", to: CHANNEL, text: PHRASE },
    });
    assert.equal(absent.status, 403);
    assert.equal(absent.json.error, "channel_not_allowed");
    assert.match(logs.join("\n"), /name=DiscordAPIError/);
    assert.equal(logs.join("\n").includes(PHRASE), false);

    resetCase();
    const down = { id: CHANNEL, parentId: null, isThread: () => false, allowedChannelIds: [CHANNEL], failSend: true };
    const downSends = registerSendai(down).sends;
    const failed = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "sendai", to: CHANNEL, text: PHRASE, idempotencyKey: RETRY },
    });
    assert.equal(failed.status, 502);
    assert.equal(failed.json.error, "discord_send_failed");
    assert.equal(failed.json.status, 429);
    assert.equal(failed.text.includes(PHRASE), false);
    assert.equal(failed.text.includes(TOKEN_A), false);
    assert.equal(downSends.length, 1);
    down.failSend = false;
    const retried = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "sendai", to: CHANNEL, text: "重試成功", idempotencyKey: RETRY },
    });
    assert.equal(retried.status, 200);
    assert.equal(retried.json.duplicate, undefined);
    assert.equal(downSends.at(-1).content, "重試成功");

    const badTo = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "sendai", to: TOKEN_A, text: "x" },
    });
    assert.equal(badTo.status, 400);
    assert.equal(badTo.json.error, "invalid_target");
    assert.equal(badTo.text.includes(TOKEN_A), false);
    assert.equal(downSends.length, 2);

    const unknown = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "nope", to: CHANNEL, text: "x" },
    });
    assert.equal(unknown.status, 400);
    assert.equal(unknown.json.error, "unknown_bot");

    const needed = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", to: CHANNEL, text: "x" },
    });
    assert.equal(needed.status, 400);
    assert.equal(needed.json.error, "bot_required");

    resetCase();
    registerSendai({
      id: CHANNEL,
      parentId: null,
      isThread: () => false,
      allowedChannelIds: [CHANNEL],
      ready: false,
    });
    const unavailable = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "sendai", to: CHANNEL, text: "x" },
    });
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.json.error, "discord_unavailable");

    const slack = await post(server, {
      headers: authHeaders(),
      body: { platform: "slack", text: PHRASE, to: LINE_USER },
    });
    assert.equal(slack.status, 400);
    assert.equal(slack.json.error, "invalid_platform");
    assert.equal(pushes.length, 0);

    const badKey = await post(server, {
      headers: authHeaders(),
      body: { platform: "discord", bot: "sendai", to: CHANNEL, text: "x", idempotencyKey: "nope" },
    });
    assert.equal(badKey.status, 400);
    assert.equal(badKey.json.error, "invalid_idempotency_key");

    const tooLong = await post(server, {
      headers: authHeaders(),
      body: {
        platform: "discord",
        bot: "sendai",
        to: CHANNEL,
        text: "a".repeat(notify.NOTIFY_MAX_CHARS),
      },
    });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.json.error, "text_too_long");
    assert.equal(tooLong.json.maxChars, discord.DISCORD_NOTIFY_MAX_CHARS);
  });

  await check("這段驗證的 log 沒有 token、授權標頭或訊息內文", () => {
    const blob = logs.join("\n");
    assert.equal(blob.includes(TOKEN_A), false);
    assert.equal(blob.includes(TOKEN_B), false);
    assert.equal(blob.includes(AUTH_A), false);
    assert.equal(blob.includes(AUTH_B), false);
    assert.equal(blob.includes(NOTIFY), false);
    assert.equal(blob.includes(PHRASE), false);
    assert.equal(blob.includes(BODY_SECRET), false);
    assert.equal(blob.includes("do-not-log-file"), false);
    assert.equal(blob.includes("s3cret"), false);
    assert.equal(blob.includes("secret-host"), false);
    assert.match(blob, /discord forward ok/);
    assert.match(blob, /discord forward failed/);
    assert.match(blob, /discord notify ok/);
  });

  await check("直接執行時,壞掉的 DISCORD_BOTS 不會讓程序退出,也不會印出 token", () =>
    smokeProcess()
  );

  return passed;
}

async function smokeProcess() {
  const childDir = fs.mkdtempSync(path.join(os.tmpdir(), "alfred-discord-boot-"));
  const child = spawn(process.execPath, ["index.js"], {
    cwd: root,
    env: {
      PATH: process.env.PATH || "",
      PORT: "0",
      DATA_DIR: childDir,
      LINE_CHANNEL_SECRET: "test-channel-secret",
      LINE_CHANNEL_ACCESS_TOKEN: "test-channel-token",
      DISCORD_BOTS: `[{"token":"${TOKEN_A}"}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (buf) => {
    out += buf.toString();
  });
  child.stderr.on("data", (buf) => {
    out += buf.toString();
  });
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`boot timeout\n${out}`)), 8000);
      const poll = setInterval(() => {
        const match = out.match(/listening on port (\d+)/);
        if (match && Number(match[1]) > 0) {
          clearTimeout(timer);
          clearInterval(poll);
          resolve(Number(match[1]));
        }
      }, 20);
      child.once("exit", (code) => {
        clearTimeout(timer);
        clearInterval(poll);
        reject(new Error(`exited ${code}\n${out}`));
      });
    });
    const webhook = await fetch(`http://127.0.0.1:${port}/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(webhook.status, 401);
    assert.match(out, /DISCORD_BOTS 無法使用/);
    assert.match(out, /reason=invalid_json/);
    assert.equal(out.includes(TOKEN_A), false);
    assert.match(out, /NOTIFY_TOKEN 未設定/);
  } finally {
    if (child.exitCode == null) child.kill("SIGTERM");
    await Promise.race([
      new Promise((resolve) => {
        if (child.exitCode != null) resolve();
        else child.once("exit", () => resolve());
      }),
      new Promise((resolve) =>
        setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 2000)
      ),
    ]);
    fs.rmSync(childDir, { recursive: true, force: true });
  }
}

let passedCount = 0;
try {
  passedCount = await main();
} catch (err) {
  restoreConsole();
  console.error(err);
  process.exitCode = 1;
} finally {
  restoreConsole();
  if (!process.exitCode) console.log(`OK ${passedCount}`);
  if (server) await new Promise((resolve) => server.close(resolve));
  await storage.closeStorage();
  fs.rmSync(tmp, { recursive: true, force: true });
}

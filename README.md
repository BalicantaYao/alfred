# Alfred — LINE / Discord Bot

一個串接 LINE Messaging API 的 Bot,使用 Node.js + Express + LINE 官方 SDK,可直接部署到 [Railway](https://railway.app/)。也可以在同一個程序裡登入多個 Discord Bot,把行程頻道的點名轉給外部助理。沒設定 Discord 時,行為與只有 LINE 時相同。

## 功能

- 接收 LINE Webhook 事件(含 X-Line-Signature 簽名驗證)
- 🛒 **購物清單**:在聊天中管理待買事項,可依購買地點(蝦皮、家樂福⋯)分組
- 🔔 **提醒轉發**:外部助理 `POST /notify`,Alfred 把同一段文字推到主人的 LINE 聊天
- 🧠 **問助理**:群組裡點名 Alfred,或主人一對一傳來的非指令訊息,轉給外部助理;助理再用 `/notify` 把答案推回來
- 🧳 **Discord 行程助理**:每個行程一個 Discord Bot(例如 @仙台)。頻道裡點名那個 Bot,才把這則訊息和最近的對話轉給該行程的助理;助理再用 `/notify` 回同一個頻道。沒點名不轉發、也不回覆
- 群組裡沒被點名、也不是指令的訊息不回覆,避免洗版
- `GET /` 健康檢查端點

## 購物清單指令

| 指令 | 說明 |
|------|------|
| `買 牛奶 @家樂福` | 新增待買項目,`@` 後面是要去買的地方(可省略,會歸到「未分類」) |
| `加 電池` | 同「買」 |
| `清單` | 查看購物清單,依地點分組並編號 |
| `買到 2` | 買到了,刪除第 2 項(可一次多個:`買到 1 3`,也可用「刪除」) |
| `清空清單` | 刪除全部項目 |
| `help` / `幫助` | 顯示指令說明 |

一對一聊天是個人清單;把 Bot 加進群組的話,整個群組共用一份清單。

### 🧠 自由格式輸入(選用,支援 Claude 或 Gemini)

設定 `ANTHROPIC_API_KEY` 或 `GEMINI_API_KEY` 其中一個環境變數後,不用記指令格式,直接用自然語言也可以:

- 「幫我記一下要去蝦皮買行動電源跟手機殼」→ 自動拆成兩個項目加入蝦皮分類
- 「家樂福要買牛奶,另外記得買電池」→ 牛奶歸家樂福,電池歸未分類
- 「牛奶買到了」→ 從清單刪除牛奶(簡稱也能對應,例如「電源」會對到「行動電源」)
- 「我要買什麼?」→ 顯示清單

運作方式:訊息先走精確指令(免 API 費用、零延遲),不是指令才交給 LLM
解析成結構化意圖再套用到清單。購物清單、轉發指令和 help 都比「問助理」優先,
比對到就只在 Alfred 裡處理,不會轉出去。與購物無關、也不是轉發指令的訊息,
在沒啟用問助理時不會回覆。API 呼叫失敗也會自動 fallback,不會擋住回覆。

**供應商設定:**

| 環境變數 | 說明 |
|----------|------|
| `ANTHROPIC_API_KEY` | 使用 Claude([platform.claude.com](https://platform.claude.com/) 取得,需儲值) |
| `GEMINI_API_KEY` | 使用 Gemini([Google AI Studio](https://aistudio.google.com/) 取得,有免費額度) |
| `LLM_PROVIDER` | 兩個 key 都設定時指定用哪個:`claude` 或 `gemini`(預設 claude) |
| `ANTHROPIC_MODEL` | Claude 模型,預設 `claude-opus-4-8` |
| `GEMINI_MODEL` | Gemini 模型,預設 `gemini-3.5-flash` |

兩種供應商都用結構化輸出(JSON schema)保證回傳合法的意圖 JSON,解析品質相近;
Gemini 的免費額度對個人 Bot 的訊息量通常已足夠。

### 💾 資料儲存

設定 `DATABASE_URL` 環境變數後,清單資料存在 PostgreSQL。在 Railway 上:

1. 專案裡按 **Create → Database → Add PostgreSQL** 新增資料庫服務
2. 在 Bot 服務的 **Variables** 加上 `DATABASE_URL = ${{Postgres.DATABASE_URL}}`

首次啟動會自動建表;如果資料庫是空的且存在舊的 `data/shopping-lists.json`,會自動匯入。

沒設定 `DATABASE_URL` 時,fallback 存在本機 JSON 檔 `data/shopping-lists.json`
(可用 `DATA_DIR` 改路徑),適合本機開發。注意:Railway 的檔案系統在**重新部署後會清空**,
正式環境請使用 PostgreSQL。

## 提醒轉發

個人助理(跑在別的地方)可以把日曆提醒、週末出遊建議等文字 POST 給 Alfred,Alfred 再用 LINE push 送到主人的聊天。購物清單的指令與儲存方式不變。

這不是 LINE Webhook,不要把 `/notify` 填進 Webhook URL。

### 推到哪個聊天

優先序:

1. 這次請求 JSON 裡的 `to`(使用者、群組或聊天室 ID)
2. 在 LINE 裡輸入 `訂閱轉發` 記下來的那個聊天
3. 環境變數 `NOTIFY_LINE_TO`

三個都沒有時回 `422`,不會亂推。`to` 只影響這一次,不會改掉訂閱。

`訂閱轉發` 跟購物清單走同一層儲存:有 `DATABASE_URL` 時寫進 `notify_targets`,否則寫進 `data/notify-target.json`。

| 指令 | 說明 |
|------|------|
| `我的ID` | 顯示這個聊天的使用者 / 群組 / 聊天室 ID |
| `訂閱轉發` | 把這個聊天設成預設推送對象(再訂閱別的聊天會蓋過) |
| `取消轉發` | 取消這個聊天的訂閱。`NOTIFY_LINE_TO` 若有設,仍會推到那裡 |
| `轉發狀態` | 查看目前預設推到哪裡 |
| `help` / `幫助` | 購物清單指令和轉發指令一起顯示 |

一對一聊天推給使用者;在群組裡訂閱則推給整個群組(用的是群組 ID,不是發言者的 ID)。

Bot 若有加進別人也能說話的群組,建議設定 `NOTIFY_OWNER_ID`(自己的使用者 ID)。設了之後,只有主人可以訂閱或取消;`我的ID` 仍可供任何人查自己的 ID。

### 呼叫方式

```bash
curl -sS -X POST "$ALFRED_URL/notify" \
  -H "Authorization: Bearer $NOTIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"text":"明天 10:00 看牙醫","idempotencyKey":"123e4567-e89b-12d3-a456-426614174000"}'
```

成功時:

```json
{ "ok": true, "to": "Uxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "messageCount": 1, "retryKey": "123e4567-e89b-12d3-a456-426614174000" }
```

| 欄位 | 說明 |
|------|------|
| `text` | 要推的文字。可含簡單 Markdown(`**粗體**`、`# 標題`、`[文字](網址)`、程式碼區塊),送出前會轉成純文字 |
| `to` | 選填。這一次的 LINE ID,蓋過訂閱與 `NOTIFY_LINE_TO` |
| `idempotencyKey` | 選填。UUID。也接受 header `Idempotency-Key` 或 `X-Line-Retry-Key`(body 優先) |

Alfred 會把這組 UUID 放進 LINE 的 `X-Line-Retry-Key`。同一個 key 在 24 小時內重送,LINE 不會再推一次,所以助理逾時重試時要沿用同一組 key。沒帶 key 就不會去重。

LINE 單則文字上限 5000 字,一次 push 最多 5 則。較長的內容會依段落切開,並標 `（1/2）` 這種序號;超過 5 則能裝下的長度會直接拒絕,不會只送出前面一段。

伺服器 log 只記推送結果、對象 ID、字數與則數,不記 token,也不記訊息內文。

| HTTP | `error` | 說明 |
|------|---------|------|
| 200 |  | 已交給 LINE |
| 401 | `unauthorized` | 沒帶 Bearer,或 token 不對 |
| 503 | `notify_disabled` | 伺服器沒設定 `NOTIFY_TOKEN` |
| 400 | `invalid_json` / `invalid_body` / `text_required` / `text_too_long` / `invalid_target` / `invalid_idempotency_key` | 請求內容有問題。`invalid_body` 包含 Content-Type 不是 `application/json`。`text_too_long` 會附 `maxChars` |
| 413 | `body_too_large` | 內文超過 128kb |
| 422 | `no_target` | 沒有 `to`、沒有訂閱,也沒有 `NOTIFY_LINE_TO` |
| 409 | `line_push_failed` | LINE 認為這組 retry key 還在處理,可稍後用同一組 key 再試 |
| 502 | `line_push_failed` | LINE 拒絕或暫時失敗。`status` 是 LINE 回的 HTTP 狀態(例如 429 表示額度用完) |

Push 會計入 LINE 官方帳號的訊息則數。回覆「我的ID」這類指令不算 push。

## 問助理

有設定 `ASSISTANT_WEBHOOK_URL` 時,Alfred 會把「講給 Alfred 聽」的訊息用 HTTPS POST 轉給外部助理。助理想好之後,用上面的 `POST /notify` 把答案推回同一個聊天(`to` 用轉發 body 裡的 `replyTo`)。購物清單、`訂閱轉發` 這類指令和 `help` 仍在 Alfred 裡處理,不會轉出去。

會轉發的訊息:

- **群組或聊天室**:LINE webhook 的 `message.mention.mentionees` 裡有 `isSelf: true`,或 `userId` 等於 Bot 自己的 ID。沒有標記資料時,文字以 `alfred` 或 `@alfred` 開頭(大小寫不拘,全形 `＠` 也可以)也算。
- **一對一**:主人傳來、而且不是上面那些指令的文字。主人是 `NOTIFY_OWNER_ID`;沒設的話,任何一對一都當成主人。

不會轉發:群組裡沒點名的閒聊、允許清單以外的人、`http://` 網址、購物清單指令(含 `@Alfred 清單` 這種點名後的指令)。

點名後如果剩下的文字是指令(例如 `@Alfred 清單`、`alfred 買 牛奶`),Alfred 照指令回覆,不轉發。

助理 webhook 應盡快回 **2xx**,不要等模型跑完。Alfred 等到 2xx 才用 reply token(不計 push 則數)回一句 `收到，我想一下 🤔`。逾時、連線失敗或非 2xx 則改回 `助理暫時連不上，請稍後再試`,一樣用 reply token,程序不會因此崩潰。確認句可用環境變數改字或關掉;關掉之後,成功時不回覆,失敗仍會回錯誤句。真正的答案之後由助理呼叫 `/notify` 推回來,那一次才計入 push 則數。

### 轉發的 JSON

`Authorization` 的值是 `ASSISTANT_WEBHOOK_AUTH` 的全文。環境變數設成 `Bearer whsec_xxx`,送出的就是 `Authorization: Bearer whsec_xxx`,不會再加一層 Bearer。沒設這個變數就省略該標頭。

```json
{
  "text": "明天會下雨嗎",
  "rawText": "@Alfred 明天會下雨嗎",
  "sourceType": "group",
  "userId": "Uxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "groupId": "Cxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "roomId": null,
  "replyTo": "Cxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "messageId": "1234567890",
  "timestamp": 1760598000000,
  "displayName": "小明"
}
```

| 欄位 | 說明 |
|------|------|
| `text` | 拿掉 Bot 標記或開頭的 `alfred` / `@alfred` 之後的文字 |
| `rawText` | LINE 原文 |
| `sourceType` | `user`、`group` 或 `room` |
| `userId` / `groupId` / `roomId` | 沒有的是 `null` |
| `replyTo` | 答案要推回的 ID:群組 ID,否則聊天室 ID,否則使用者 ID |
| `messageId` | LINE 訊息 ID |
| `timestamp` | webhook 的毫秒時間戳 |
| `displayName` | 發言者顯示名稱。webhook 裡已有就直接用;否則在 `ASSISTANT_PROFILE_TIMEOUT_MS`(預設 400)內查 LINE profile,查不到是 `null`。設成 `0` 就不查 |

伺服器 log 只記轉發成敗、來源類型、`replyTo`、HTTP 狀態與錯誤名稱,不記 token,也不記訊息內文。

允許清單(都可省略):

| 變數 | 沒設 | 有設 |
|------|------|------|
| `ASSISTANT_ALLOWED_USER_IDS` | 不限制發言者 | 只有逗號分隔的這些使用者 ID 會轉發 |
| `ASSISTANT_ALLOWED_GROUP_IDS` | 不限制群組 | 只有這些群組裡的點名會轉發。一對一和聊天室不受影響 |

### 啟用步驟

1. 助理開一個 HTTPS endpoint,收到上面的 JSON 後先回 2xx,背景再產生答案。
2. Railway 設定 `ASSISTANT_WEBHOOK_URL` 和 `ASSISTANT_WEBHOOK_AUTH`。
3. 同一個 bot 照「提醒轉發」設好 `NOTIFY_TOKEN`。助理回覆時:

   ```bash
   curl -sS -X POST "$ALFRED_URL/notify" \
     -H "Authorization: Bearer $NOTIFY_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"text":"明天北部有雨","to":"<payload.replyTo>"}'
   ```

4. Bot 有加進別人也能說話的群組時,設 `NOTIFY_OWNER_ID`(一對一只收主人)以及需要的允許清單。
5. 標記事件若沒有 `isSelf`,把 Bot 的使用者 ID 設成 `LINE_BOT_USER_ID`。沒設也能靠開頭的 `alfred` / `@alfred`。程序啟動後會試一次 `getBotInfo`,成功的話就不用設這個變數。
6. 重新部署。群組裡點名 Alfred,或主人直接傳一對一,應先看到確認句,再看到助理經 `/notify` 推回的答案。

## Discord 行程助理

主人夫妻在 Discord 頻道裡規劃旅行。每一趟旅行有自己的外部助理(例如現在的「2027 仙台」,之後的冰島),也有自己的 Discord Bot 帳號(頻道裡看到的是 @仙台,不是同一隻 Bot)。Alfred 一個程序同時登入這些 Bot:有人在頻道裡**真的 @ 到那隻 Bot** 時,Alfred 把這則訊息和最近的對話 POST 到該行程的 webhook;助理想好之後,用下面的 `POST /notify` 把答案送回同一個頻道,由那隻 Bot 發出。

沒有 @ 到那隻 Bot 時,不轉發、也不回覆。`@everyone`、`@here`、只是回覆時釘到 Bot(訊息正文裡沒有 `<@Bot的ID>`)、以及其他 Bot(含自己)的訊息都忽略。

Discord 走 Gateway(discord.js),不用公開的 Interactions Endpoint。Railway 上沿用現在的網域給 LINE webhook 和 `POST /notify` 即可,不必為 Discord 另開 port。某個 Bot 登入失敗只記 log,不會讓程序退出,LINE 也不受影響。沒有 `DISCORD_BOTS` 時不會連 Discord。

**Message Content Intent 一定要開。** 這是特權意圖,不在邀請網址的權限裡。沒開的話,歷史訊息的 `content` 會是空的,助理看不到前面的對話。Bot 被點名的那一則,Discord 有時仍會給內容;其他則不行。

### 建立 Discord Bot

每一趟旅行做一次(仙台、冰島各一個應用程式):

1. 到 [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**。名稱會變成頻道裡的 @ 名稱,例如 `仙台`。
2. 打開 **Bot**:
   - **Reset Token**,複製 token。這就是 JSON 裡的 `token`。只會顯示一次,不要寫進程式或 git。
   - **Privileged Gateway Intents** 打開 **Message Content Intent**,儲存。
   - 建議關掉 **Public Bot**,避免別人把這隻 Bot 邀進別的伺服器。
3. 用下面的網址邀請進家庭伺服器。把 `應用程式ID` 換成 **General Information** 的 Application ID:

   ```text
   https://discord.com/oauth2/authorize?client_id=應用程式ID&permissions=274877975616&scope=bot
   ```

   這個數字是下面五個權限加總。也可以在 **OAuth2 → URL Generator** 勾選 scope `bot` 和同樣的權限:

   | 權限 | 用途 |
   |------|------|
   | View Channels | 看得到頻道 |
   | Send Messages | 把助理的答案送進頻道 |
   | Read Message History | 點名時抓最近的對話 |
   | Add Reactions | 收到 webhook 的 2xx 之後在原訊息加上 👀 |
   | Send Messages in Threads | 討論串裡點名時,答案回到該討論串 |

4. 使用者設定打開 **進階 → 開發者模式**。在頻道上按右鍵 **複製頻道 ID**,需要限制發言者時也複製使用者 ID。
5. 把 Bot 拉進要規劃行程的頻道(以及會用到的討論串;私人討論串要另外把 Bot 加進去)。

### Railway 環境變數

在 Bot 服務的 **Variables** 設 `DISCORD_BOTS`,值是一行 JSON 陣列。新增行程只加一筆,然後重新部署,不用改程式。

```json
[
  {
    "name": "sendai",
    "token": "仙台那隻 Bot 的 token",
    "webhookUrl": "https://assistant.example/sendai",
    "webhookAuth": "Bearer whsec_xxx",
    "allowedChannelIds": ["123456789012345678"],
    "allowedUserIds": ["234567890123456789"]
  }
]
```

| 欄位 | 說明 |
|------|------|
| `name` | Alfred 裡的代號,1–32 字,可含中文、英文、數字、`_`、`-`。`/notify` 的 `bot` 填這個。大小寫不分。頻道裡點名的是 Discord 的 Bot 帳號,不是這個字串 |
| `token` | Developer Portal 的 Bot token |
| `webhookUrl` | 該行程助理的 HTTPS webhook。`http://`、或網址裡帶帳號密碼,這一筆會被略過 |
| `webhookAuth` | 選填。轉發時 `Authorization` 標頭的完整值,原樣送出,不會再加一層 Bearer。沒設就省略該標頭 |
| `allowedChannelIds` | 選填。省略表示不限制頻道。有設時,只有這些頻道(或父頻道在清單裡的討論串)的點名會轉發,`/notify` 也只能送到這些地方。空陣列表示全部拒絕 |
| `allowedUserIds` | 選填。省略表示不限制發言者。空陣列表示全部拒絕 |

同一陣列裡可以放多筆。某一筆格式不對會略過那一筆,其他筆和 LINE 照常。log 只記略過原因和合法的 `name`,不記 token、授權標頭或網址裡的帳密。

其他選填變數(沒設就用預設):

| 變數 | 預設 | 說明 |
|------|------|------|
| `DISCORD_HISTORY_LIMIT` | `100` | 點名時附上的歷史則數,範圍 1–100(Discord 單次上限) |
| `DISCORD_WEBHOOK_TIMEOUT_MS` | `5000` | webhook 逾時毫秒,範圍 100–20000 |
| `DISCORD_ACK` | 開 | 設成 `false` / `off` / `0` / `no` 就不要成功時的反應和短句 |
| `DISCORD_ACK_EMOJI` | `👀` | 成功時加在原訊息上的反應。設成 `false` 就不要反應 |
| `DISCORD_ACK_TEXT` | 不送 | 成功時另外送到頻道的短句。沒設就只加反應 |
| `DISCORD_ERROR_TEXT` | `助理暫時連不上，請稍後再試` | webhook 失敗或逾時時送到頻道的短句 |

`POST /notify` 仍用既有的 `NOTIFY_TOKEN`。助理要回 Discord 時,這個變數也得設。

### 轉發的 JSON

`Authorization` 的規則和 LINE 問助理相同:環境變數(這裡是該 Bot 的 `webhookAuth`)全文就是標頭的值。

助理應盡快回 **2xx**,不要等模型跑完。Alfred 先抓歷史(抓失敗或超過 5 秒就改帶空的 `history`,仍會轉發),再 POST。等到 2xx 才在原訊息加上 👀(可用上面的變數改掉或關掉)。逾時、連線失敗或非 2xx 則在同一個頻道送 `DISCORD_ERROR_TEXT`,不加反應,程序不會因此崩潰。真正的答案之後由助理呼叫 `/notify` 送回。

討論串裡點名時,`replyTo` 是討論串 ID,歷史來自該討論串。若開頭那則沒落在最近 N 則裡,會再補在歷史最前面。歷史不含觸發點名的這則;這則的文字在 `text` / `rawText`,附件在 `attachments`。

```json
{
  "text": "第一天先排松島",
  "rawText": "<@123456789012345678> 第一天先排松島",
  "sourceType": "channel",
  "userId": "555555555555555555",
  "groupId": null,
  "roomId": null,
  "replyTo": "111111111111111111",
  "messageId": "900000000000000099",
  "timestamp": 1760598000000,
  "displayName": "小明",
  "platform": "discord",
  "bot": "sendai",
  "channelId": "111111111111111111",
  "guildId": "999999999999999999",
  "threadId": null,
  "attachments": ["https://cdn.discordapp.com/attachments/....png"],
  "history": [
    {
      "displayName": "太太",
      "isBot": false,
      "content": "想看松島",
      "timestamp": 1760597000000,
      "attachments": []
    }
  ]
}
```

| 欄位 | 說明 |
|------|------|
| `text` | 拿掉這隻 Bot 的 `<@id>` / `<@!id>` 之後的文字。其他人的提及會留著 |
| `rawText` | Discord 原文 |
| `sourceType` | `channel` 或 `thread` |
| `userId` | 發言者的 Discord ID |
| `groupId` / `roomId` | 固定 `null`(這兩個是 LINE 的欄位,Discord 不使用) |
| `replyTo` | 答案要送回的 ID。一般頻道是頻道 ID;在討論串裡是討論串 ID。助理把它填進 `/notify` 的 `to` |
| `messageId` | 這則點名訊息的 ID |
| `timestamp` | 毫秒 |
| `displayName` | 伺服器暱稱,否則全域顯示名稱,否則使用者名稱 |
| `platform` | 固定 `"discord"` |
| `bot` | `DISCORD_BOTS` 裡的 `name` |
| `channelId` | 頻道 ID。在討論串裡是父頻道 ID |
| `guildId` | 伺服器 ID。沒有時是 `null` |
| `threadId` | 討論串 ID。不在討論串裡是 `null` |
| `attachments` | 這則訊息的 https 附件網址 |
| `history` | 由舊到新。每則有 `displayName`、`isBot`、`content`、`timestamp`、`attachments`(https 網址)。含其他 Bot 以前說過的話,方便助理接上下文 |

伺服器 log 只記轉發成敗、Bot 名稱、頻道 ID、`replyTo`、歷史則數、HTTP 狀態與錯誤名稱,不記 token、授權標頭,也不記訊息內文或附件網址。

### 助理怎麼回覆

同一個 `POST /notify`、同一組 `Authorization: Bearer $NOTIFY_TOKEN`。沒有 `platform`、或 `platform` 是 `line` 時,行為與原本的 LINE 推送相同(含 Markdown 轉純文字)。`platform` 是 `discord` 時改由指定的 Bot 送到 Discord, **保留 Markdown**(Discord 會渲染;LINE 那條路徑仍會轉成純文字)。

```bash
curl -sS -X POST "$ALFRED_URL/notify" \
  -H "Authorization: Bearer $NOTIFY_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"platform":"discord","bot":"sendai","to":"<payload.replyTo>","text":"**第一天**先去松島","idempotencyKey":"123e4567-e89b-12d3-a456-426614174000"}'
```

成功時:

```json
{
  "ok": true,
  "platform": "discord",
  "bot": "sendai",
  "to": "111111111111111111",
  "messageCount": 1,
  "retryKey": "123e4567-e89b-12d3-a456-426614174000"
}
```

| 欄位 | 說明 |
|------|------|
| `platform` | 必須是 `discord` |
| `bot` | `DISCORD_BOTS` 的 `name` |
| `to` | 頻道或討論串 ID,用轉發 JSON 的 `replyTo`。必須是該 Bot 看得到、且在允許清單裡的地方(討論串的父頻道在清單裡也行) |
| `text` | 要送的文字,保留 Markdown。單則上限 2000 字,較長會依段落切開,並標 `（1/2）`。最多 10 則,再長整批拒絕,不會只送前面一段 |
| `idempotencyKey` | 選填。UUID。也接受 header `Idempotency-Key`(body 優先)。Alfred 在這個程序的記憶體裡記 24 小時:同一組 key 已經送成功就不再送,回應多一個 `"duplicate": true`。送出失敗不記,可以用同一組 key 再試。程序重啟後這份記憶會清空;請維持單一副本 |

送出時會關掉 Discord 的 mention 解析,避免內文裡的 `@` 真的釘到人。

| HTTP | `error` | 說明 |
|------|---------|------|
| 200 |  | 已送到 Discord。重試命中時另有 `duplicate: true` |
| 401 | `unauthorized` | 與 LINE 相同,Bearer 不對 |
| 503 | `notify_disabled` | 沒設定 `NOTIFY_TOKEN` |
| 503 | `discord_disabled` | 沒有可用的 Discord Bot |
| 503 | `discord_unavailable` | 這隻 Bot 還沒登入成功 |
| 400 | `invalid_platform` | `platform` 不是 `line` 或 `discord` |
| 400 | `bot_required` / `unknown_bot` | 沒寫 `bot`,或沒有這個代號 |
| 400 | `invalid_target` | `to` 不是 Discord 的頻道 ID |
| 400 | `text_required` / `text_too_long` / `invalid_idempotency_key` | 與 LINE 相同的驗證。`text_too_long` 的 `maxChars` 是 Discord 的上限 |
| 403 | `channel_not_allowed` | Bot 不在那個頻道,或不在允許清單裡 |
| 502 | `discord_send_failed` | Discord 拒絕或暫時失敗。`status` 是 Discord 回的 HTTP 狀態 |

### 再加一趟旅行

1. 在 Developer Portal 再建一個應用程式(例如 `冰島`),打開 Message Content Intent,用上面的網址邀進同一個伺服器。
2. 在 `DISCORD_BOTS` 加一筆,`name` 用新代號(例如 `iceland`),`webhookUrl` 指到那一趟的助理。
3. 重新部署。頻道裡 @冰島 只會打到冰島的 webhook;@仙台 仍打到仙台。

## 事前準備:建立 LINE Channel

1. 到 [LINE Developers Console](https://developers.line.biz/console/) 登入
2. 建立一個 Provider(如果還沒有)
3. 建立 **Messaging API** channel
4. 記下兩個值:
   - **Channel secret**:在「Basic settings」分頁
   - **Channel access token**:在「Messaging API」分頁,點「Issue」產生 long-lived token

## 部署到 Railway

1. 到 [Railway](https://railway.app/) 建立新專案,選擇 **Deploy from GitHub repo**,連結這個 repo
2. 在專案的 **Variables** 設定環境變數:

   | 變數 | 值 |
   |------|-----|
   | `LINE_CHANNEL_SECRET` | LINE Channel secret |
   | `LINE_CHANNEL_ACCESS_TOKEN` | LINE Channel access token |
   | `DATABASE_URL` | (建議)PostgreSQL 連線字串,設 `${{Postgres.DATABASE_URL}}` 引用同專案的資料庫服務 |
   | `NOTIFY_TOKEN` | (要用轉發時)長隨機字串,跟外部助理共用。沒設則 `POST /notify` 一律拒絕 |
   | `NOTIFY_LINE_TO` | (選填)預設推送的 LINE ID。可用聊天指令 `訂閱轉發` 代替 |
   | `NOTIFY_OWNER_ID` | (選填)允許訂閱/取消的使用者 ID;也是問助理的一對一主人 |
   | `ASSISTANT_WEBHOOK_URL` | (要用問助理時)外部助理的 HTTPS webhook |
   | `ASSISTANT_WEBHOOK_AUTH` | (建議)轉發時 `Authorization` 標頭的完整值,例如 `Bearer …` |
   | `ASSISTANT_ALLOWED_USER_IDS` | (選填)逗號分隔。有設才限制誰可以觸發轉發 |
   | `ASSISTANT_ALLOWED_GROUP_IDS` | (選填)逗號分隔。有設才限制哪些群組的點名會轉發 |
   | `ASSISTANT_ACK` | (選填)設 `false` 關掉成功時的確認句 |
   | `ASSISTANT_ACK_TEXT` | (選填)確認句,預設 `收到，我想一下 🤔` |
   | `LINE_BOT_USER_ID` | (選填)Bot 的使用者 ID,標記沒有 `isSelf` 時用來辨認 |
   | `DISCORD_BOTS` | (要用 Discord 行程助理時)一行 JSON 陣列,見「Discord 行程助理」。沒設則完全不連 Discord |

3. 部署完成後,到 **Settings → Networking → Generate Domain** 產生公開網址,例如 `https://alfred-production.up.railway.app`
4. 回到 LINE Developers Console 的「Messaging API」分頁:
   - **Webhook URL** 填入:`https://<你的-railway-網域>/webhook`
   - 開啟 **Use webhook**
   - 點 **Verify** 確認回傳成功
5. 建議把「Auto-reply messages」關掉(LINE Official Account Manager → 回應設定),不然官方帳號的罐頭回覆會跟 Bot 的回覆同時出現

用手機掃描「Messaging API」分頁的 QR code 加 Bot 為好友,傳訊息測試。

要啟用提醒轉發的話,部署後再做這幾步:

1. `openssl rand -hex 32` 產生 `NOTIFY_TOKEN`,設到 Railway,也設到外部助理。
2. 加 Bot 為好友(或把 Bot 拉進要收提醒的群組),傳 `我的ID`。
3. 在那個聊天傳 `訂閱轉發`。或把畫面上的 ID 設成 `NOTIFY_LINE_TO` 後重新部署。
4. 群組裡有其他人時,把 `我的ID` 顯示的使用者 ID 設成 `NOTIFY_OWNER_ID`。
5. 用上面的 `curl` 打一次,確認手機收到,而且回應裡的 `to` 是預期的 ID。

要啟用問助理的話,再設 `ASSISTANT_WEBHOOK_URL`(https)和 `ASSISTANT_WEBHOOK_AUTH`,部署後在群組點名 Bot 測一次。助理那側用 payload 的 `replyTo` 當 `/notify` 的 `to`。細節在上面的「問助理」。

要啟用 Discord 行程助理的話,依「Discord 行程助理」建好 Bot、打開 Message Content Intent、邀請進伺服器,再設 `DISCORD_BOTS` 後重新部署。在頻道 @ 那隻 Bot,應看到 👀,助理再用 `platform: "discord"` 呼叫 `/notify`。

## 本機開發

```bash
npm install
cp .env.example .env   # 填入你的 LINE 憑證
npm run dev
npm test               # 轉發端點、問助理、Discord(假的 client / fetch)與購物清單儲存層
```

本機測試 Webhook 需要公開網址,可以用 [ngrok](https://ngrok.com/):

```bash
ngrok http 3000
```

然後把 LINE 的 Webhook URL 暫時指到 `https://xxxx.ngrok.io/webhook`。

## 專案結構

```
├── index.js          # Express server + LINE webhook 處理
├── notify.js         # POST /notify、轉發指令、長文拆則(LINE 與 Discord)
├── assistant.js      # 點名 / 主人一對一轉給外部助理
├── discordBot.js     # Discord 多 Bot:點名轉發、歷史訊息、/notify 回帖
├── shoppingList.js   # 購物清單指令解析
├── storage.js        # 儲存層:PostgreSQL(DATABASE_URL)或本機 JSON 檔 fallback
├── llmParser.js      # LLM 自由格式意圖解析(選用,支援 Claude / Gemini)
├── scripts/
│   ├── verify-db.js         # 購物清單儲存層驗證
│   ├── verify-notify.js     # 轉發端點驗證(假的 LINE client)
│   ├── verify-assistant.js  # 問助理驗證(假的 fetch / LINE)
│   └── verify-discord.js    # Discord 驗證(假的 client / fetch)
├── package.json
├── railway.json      # Railway 部署設定
├── .env.example      # 環境變數範本
└── README.md
```

## 擴充回覆邏輯

編輯 `index.js` 裡的 `buildReply()`:

```js
function buildReply(text) {
  if (text === "天氣") return "今天天氣不錯 ☀️";
  return null; // 回傳 null 表示不回覆
}
```

要回覆貼圖、圖片、Flex Message 等其他格式,參考 [LINE Messaging API 文件](https://developers.line.biz/en/docs/messaging-api/message-types/)。

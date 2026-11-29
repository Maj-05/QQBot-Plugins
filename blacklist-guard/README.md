# blacklist-guard

给 chatai-plugin 用的「骂人自动拉黑」模块。

谁骂 Luce（脏话、人身攻击、玩笑开过头），自动往结构化记忆里写一条黑名单，之后不接他话、不理他；他自己道歉了自动解除。

## 组成

| 文件 | 作用 |
| --- | --- |
| `src/services/memory/BlacklistWatcher.js` | 全部逻辑：脏话识别、拉黑、解黑、缓存 |

## 判断规则

命中要同时满足「有脏话」+「冲着 bot 来」。

**冲着 bot 来** 的判定（任一即可）：

- 消息 @ 了 bot
- 文本里带「你」
- 文本里带 bot 名字（`luce` / `露丝` / `卢斯`）
- 引用的是 bot 的消息

**硬脏话**（命中即拉黑）：傻逼、煞笔、智障、脑残、妈的、操你、去死、贱人、杂种、fuck、shit 等，见 `PROFANITY`。

**软性词**（必须明确指向 bot 才算）：废物、垃圾、蠢、笨、有病、恶心、闭嘴 等，见 `SOFT_INSULT`。

「玩笑开过头」这种语义判断不在这里做，交给模型自己看着办。这里只做机械拦截，宁漏不误。

## 道歉解除

`APOLOGY` 里的词：对不起、抱歉、不好意思、我错、不该骂、原谅、sorry 等。

被拉黑的人说了道歉 → 自动把那条记忆改成「已解除」，`sub_type` 变成 `blacklist_cleared`，`pinned` 归 0，恢复接话。

## 存哪

写进 `structured_memories` 表：

- `category = relation`
- `sub_type = blacklist`
- `pinned = 1`（钉住，不衰减、不被压缩摘要吃掉、不会被清理）
- `group_id` 记在骂人那个群上，跨群不串

同一个群同一个人重复骂不会写多条，只更新原内容。

## 缓存

每条消息都查库太重，`isBlacklisted` 走 60 秒内存缓存，拉黑/解黑时主动清对应 key。缓存超过 2000 条会顺手清过期项。

## 安装

把文件按原路径放进 chatai-plugin：

```
src/services/memory/BlacklistWatcher.js
```

然后在 `apps/chat.js` 里挂一道，位置在 `handleMessage` 里、`toolApprovalService.resolveApproval` 之后、`cacheGroupMessage` 之前：

```js
import { checkMessage as checkBlacklist } from '../src/services/memory/BlacklistWatcher.js'
```

```js
        // 黑名单守卫：骂过 Luce 的人不接话，骂的时候顶一句回去
        try {
            const blText = buildEventTextWithAt(e) || e.msg || ''
            const blResult = await checkBlacklist(e, blText)
            if (blResult.action === 'ignore') {
                return true
            }
            if (blResult.action === 'abuse') {
                await this.reply('骂我干嘛，不理你了', true)
                return true
            }
        } catch (blErr) {
            // 守卫出错不能挡住正常聊天
        }
```

`checkMessage` 返回：

| action | 含义 | 建议处理 |
| --- | --- | --- |
| `pass` | 正常 | 继续走后面流程 |
| `ignore` | 在黑名单里 | 直接 return，不进模型 |
| `abuse` | 刚骂了 | 回一句怼回去，return |
| `apology` | 道歉了，已解黑 | 正常走，当没这回事 |

## 依赖

- chatai-plugin 自带的 `MemoryService`、`DatabaseService`
- `structured_memories` 表需要 `pinned` 字段，新版 DatabaseService 会自动 ALTER 加上

## 注意

- 守卫整段包在 try/catch 里，出错只吞掉，不挡正常聊天
- 词表是中文口语向的，误判了直接改 `PROFANITY` / `SOFT_INSULT` 数组
- 只做「骂 bot」这一种，不处理群友互骂

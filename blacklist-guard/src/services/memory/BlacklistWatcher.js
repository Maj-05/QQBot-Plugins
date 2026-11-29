/**
 * 黑名单守卫
 *
 * 长白山定的规矩：谁骂 Luce（脏话、人身攻击、玩笑开过头），自动记一条黑名单记忆，
 * 之后不接他话、不理他，除非对方道歉再改回来。
 *
 * 这里只做机械判断（脏话词 + 指向性），"玩笑开过头"这种靠模型自己看着办。
 * 判断命中就写进 structured_memories（category=relation, sub_type=blacklist, pinned=1），
 * 归属是骂人的那个用户，群维度记在 group_id 上。
 */

import { chatLogger as logger } from '../../core/utils/logger.js'

// 明确脏话，命中后还要看是不是冲着 Luce 来的
const PROFANITY = [
    '傻逼', '傻b', '煞笔', '沙比', '沙雕', '智障', '脑残', '弱智东西', '蠢货', '废物点心',
    '妈的', '你妈', '尼玛', '操你', '草你', '日你', '干你', '滚你妈', '去死', '死全家',
    '贱人', '婊子', '贱货', '狗东西', '狗娘养', '杂种', '畜生', '不是东西',
    'fuck', 'shit', 'bitch', 'idiot', 'retard'
]

// 单独出现不算，得配"你"或者 bot 名字
const SOFT_INSULT = ['废物', '垃圾', '蠢', '笨', '有病', '神经病', '恶心', '烦死了', '闭嘴']

// 道歉
const APOLOGY = [
    '对不起', '抱歉', '不好意思', '我错', '我的错', '不该骂', '不该说', '别生气', '不生气',
    '原谅', '收回', 'sorry', 'sry', '对唔住', '认错', '道歉'
]

const BOT_ALIASES = ['luce', '露丝', '露ce', '卢斯']

function norm(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/\s+/g, '')
}

/** 消息是不是冲着 bot 来的 */
function isTargetingBot(text, event) {
    const t = norm(text)
    if (!t) return false
    if (event?.atBot || event?.atme) return true
    if (t.includes('你')) return true
    if (BOT_ALIASES.some((a) => t.includes(a))) return true
    // 引用的是 bot 的消息
    const quoteUid = event?.source?.user_id || event?.reply?.user_id
    const selfId = event?.self_id || event?.bot?.uin || globalThis.Bot?.uin
    if (quoteUid && selfId && String(quoteUid) === String(selfId)) return true
    return false
}

/** 返回命中的脏话（没命中返回 null） */
export function detectAbuse(text, event) {
    const t = norm(text)
    if (!t) return null
    const hit = PROFANITY.find((w) => t.includes(norm(w)))
    if (hit && isTargetingBot(text, event)) return hit
    // 软性词必须明确指向 bot 才算
    const soft = SOFT_INSULT.find((w) => t.includes(norm(w)))
    if (soft) {
        const explicit =
            event?.atBot ||
            event?.atme ||
            BOT_ALIASES.some((a) => t.includes(a)) ||
            new RegExp(`你(真|就|好|是|个)?${norm(soft)}`).test(t)
        if (explicit) return soft
    }
    return null
}

/** 是不是在道歉 */
export function detectApology(text) {
    const t = norm(text)
    if (!t) return null
    return APOLOGY.find((w) => t.includes(norm(w))) || null
}

// 每条消息都查库太重，缓存 60 秒
const CACHE_TTL = 60 * 1000
const _blacklistCache = new Map()

function cacheKey(userId, groupId) {
    return `${userId}|${groupId || ''}`
}

function cacheGet(userId, groupId) {
    const k = cacheKey(userId, groupId)
    const hit = _blacklistCache.get(k)
    if (!hit) return undefined
    if (Date.now() - hit.at > CACHE_TTL) {
        _blacklistCache.delete(k)
        return undefined
    }
    return hit.value
}

function cacheSet(userId, groupId, value) {
    const k = cacheKey(userId, groupId)
    _blacklistCache.set(k, { value, at: Date.now() })
    if (_blacklistCache.size > 2000) {
        const now = Date.now()
        for (const [key, v] of _blacklistCache) {
            if (now - v.at > CACHE_TTL) _blacklistCache.delete(key)
        }
    }
}

function cacheClear(userId, groupId) {
    _blacklistCache.delete(cacheKey(userId, groupId))
}

async function getServices() {
    const { memoryService } = await import('./MemoryService.js')
    const { databaseService } = await import('../storage/DatabaseService.js')
    return { memoryService, databaseService }
}

/** 查这个人在这个群是不是被拉黑了 */
export async function isBlacklisted(userId, groupId) {
    if (!userId) return null
    const cached = cacheGet(String(userId), groupId ? String(groupId) : null)
    if (cached !== undefined) return cached
    try {
        const { memoryService } = await getServices()
        const list = await memoryService.getMemoriesByUser(String(userId), {
            category: 'relation',
            limit: 50
        })
        const gid = groupId ? String(groupId) : null
        const hit = list.find(
            (m) =>
                m.subType === 'blacklist' &&
                Number(m.pinned) === 1 &&
                (gid === null || m.groupId === null || String(m.groupId) === gid)
        )
        cacheSet(String(userId), groupId ? String(groupId) : null, hit || null)
        return hit || null
    } catch (err) {
        logger.debug(`[黑名单] 查询失败: ${err.message}`)
        return null
    }
}

/** 拉黑：写一条 pinned 的 relation 记忆 */
export async function blacklist(userId, groupId, detail = {}) {
    if (!userId) return null
    try {
        const { memoryService, databaseService } = await getServices()
        const { nickname = '', rawText = '', reason = '' } = detail
        const name = nickname ? `${nickname}(${userId})` : String(userId)
        const content =
            `${name} 骂过 Luce${reason ? `（${reason}）` : ''}` +
            `${rawText ? `，原话「${String(rawText).slice(0, 60)}」` : ''}` +
            `。已拉黑：不接他话、不理他，除非他自己道歉再解除。`

        // 已有就不重复写，只更新内容
        const existing = await isBlacklisted(userId, groupId)
        if (existing) {
            await memoryService.updateMemory(existing.id, { content })
            return existing.id
        }

        const memory = await memoryService.saveMemory({
            userId: String(userId),
            groupId: groupId ? String(groupId) : null,
            category: 'relation',
            subType: 'blacklist',
            content,
            confidence: 0.95,
            source: 'auto'
        })
        if (memory?.id) {
            databaseService.db
                .prepare('UPDATE structured_memories SET pinned = 1 WHERE id = ?')
                .run(memory.id)
        }
        cacheClear(String(userId), groupId ? String(groupId) : null)
        logger.info(`[黑名单] 拉黑 ${name}${groupId ? ` @群${groupId}` : ''}`)
        return memory?.id || null
    } catch (err) {
        logger.debug(`[黑名单] 写入失败: ${err.message}`)
        return null
    }
}

/** 解除黑名单：把那条记忆改成已解除 */
export async function unblacklist(userId, groupId) {
    if (!userId) return false
    try {
        const { memoryService } = await getServices()
        const hit = await isBlacklisted(userId, groupId)
        if (!hit) return false
        await memoryService.updateMemory(hit.id, {
            content: `${String(userId)} 之前骂过 Luce，后来道歉了，黑名单已解除。`
        })
        const { databaseService } = await getServices()
        databaseService.db
            .prepare('UPDATE structured_memories SET pinned = 0, sub_type = ? WHERE id = ?')
            .run('blacklist_cleared', hit.id)
        cacheClear(String(userId), groupId ? String(groupId) : null)
        logger.info(`[黑名单] 解除 ${userId}`)
        return true
    } catch (err) {
        logger.debug(`[黑名单] 解除失败: ${err.message}`)
        return false
    }
}

/**
 * 消息入口统一处理
 * @returns {{action:'ignore'|'abuse'|'apology'|'pass', memoryId?:number, hit?:string}}
 */
export async function checkMessage(event, text) {
    const userId = event?.user_id ? String(event.user_id) : ''
    const groupId = event?.group_id ? String(event.group_id) : null
    if (!userId) return { action: 'pass' }

    // 先看道歉（道歉优先，能解黑）
    const apology = detectApology(text)
    const listed = await isBlacklisted(userId, groupId)
    if (apology && listed) {
        await unblacklist(userId, groupId)
        return { action: 'apology', hit: apology }
    }

    // 再看骂人
    const abuse = detectAbuse(text, event)
    if (abuse) {
        const nickname = event?.sender?.card || event?.sender?.nickname || ''
        const memoryId = await blacklist(userId, groupId, {
            nickname,
            rawText: text,
            reason: abuse
        })
        return { action: 'abuse', memoryId, hit: abuse }
    }

    if (listed) return { action: 'ignore' }
    return { action: 'pass' }
}

export default { detectAbuse, detectApology, isBlacklisted, blacklist, unblacklist, checkMessage }

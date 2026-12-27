/**
 * 追番：目录、放送时间表、分集进度、打分、更新提醒、观看笔记。资料来自 Bangumi 的公开接口，只读。
 *
 * 前半段 core 是纯函数（check.mjs 单独拿出来测），`@@HOST` 往后接宿主。
 *
 * 会丢用户内容的几条规矩：
 *  - 用户的内容只有一份 JSON（ctx.loadData / saveData）。改它只有 change() 一个入口：拿锁，重新读，只套用这一次操作，再写。
 *    内存里那份只用来画界面，从不整份写回。
 *  - 读不出来、读不懂、版本比这个插件新，都停下来提示，不当成空的，也不写。
 *  - 导入只补没有的番，全部取完才写一次。
 *  - Bangumi 的返回只进缓存，不改也不删用户的记录。
 */

// 名字和 ID 只在这一行定。改名用 `node rename.mjs`，它会把清单、Space、工具和说明一起换掉。
const APP = { id: 'filifili', name: 'Filifili' }

const core = (() => {
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
  const str = (v) => (typeof v === 'string' ? v : '')
  const line = (v) => str(v).replace(/\s+/g, ' ').trim()
  const count = (v) => (Number.isInteger(v) && v > 0 ? v : 0)
  /** 带代号的错误，界面按 code 选文案。 */
  const fail = (code, extra) => Object.assign(new Error(code), { code }, extra)

  // ── 日期。全部用本地日历日 'YYYY-MM-DD'，字符串可以直接比大小 ─────────────
  const two = (n) => String(n).padStart(2, '0')
  const dayOf = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`
  const isDay = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && dayOf(at(s)) === s
  const at = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 12) }
  const addDays = (day, n) => { const d = at(day); d.setDate(d.getDate() + n); return dayOf(d) }
  /** 1 = 周一 … 7 = 周日 */
  const weekday = (day) => at(day).getDay() || 7
  const weekOf = (day) => { const mon = addDays(day, 1 - weekday(day)); return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(mon, i)) }
  const daysBetween = (a, b) => Math.round((at(b) - at(a)) / 86400000)

  /** 季度：'2026-4' = 2026 年 10 到 12 月。 */
  const seasonOf = (day) => `${day.slice(0, 4)}-${Math.ceil(Number(day.slice(5, 7)) / 3)}`
  const shiftSeason = (s, n) => { const [y, q] = s.split('-').map(Number), k = y * 4 + q - 1 + n; return `${Math.floor(k / 4)}-${(k % 4) + 1}` }
  /** 季度的起止，止那天不算在内。 */
  const seasonRange = (s) => { const first = (x) => { const [y, q] = x.split('-').map(Number); return `${y}-${two(q * 3 - 2)}-01` }; return [first(s), first(shiftSeason(s, 1))] }

  // ── Bangumi 的返回 → 本地结构。认不出的给 null，由调用方决定怎么办 ─────────
  /** 封面只收 Bangumi 自己图床的地址。时间表给的是 http，其余接口是 https；尺寸一律换成要的宽度。 */
  function cover(images, width = 400) {
    const m = /^https?:\/\/lain\.bgm\.tv\/(?:r\/\d+\/)?pic\/cover\/[a-z]\/([\w/.-]+)$/.exec(str(isObj(images) ? images.large || images.common : images))
    return m ? `https://lain.bgm.tv/r/${width}/pic/cover/l/${m[1]}` : ''
  }
  function toShow(x) {
    if (!isObj(x) || !count(x.id)) return null
    const o = line(x.name), n = line(x.name_cn)
    if (!o && !n) return null
    const rating = isObj(x.rating) ? x.rating : {}, day = str(x.date || x.air_date)
    return {
      id: x.id, n: n || o, o: o || n, img: cover(x.images), date: isDay(day) ? day : '',
      eps: count(x.eps) || count(x.total_episodes), score: Number(rating.score ?? x.score) || 0, votes: count(rating.total),
      ...(typeof x.summary === 'string' ? { sum: x.summary.replace(/\r\n?/g, '\n').trim() } : {}),
      ...(isObj(x.collection) && count(x.collection.doing) ? { hot: x.collection.doing } : {}),
    }
  }
  /** 分集只要本篇（type 0）。[集号, 日期, 原名, 中文名]，按播出顺序；位置（从 1 数）就是进度里的「第几集」。 */
  function toEpisodes(list) {
    return list.filter((e) => isObj(e) && (e.type === undefined || e.type === 0) && Number.isFinite(e.sort)).sort((a, b) => a.sort - b.sort)
      .map((e) => [e.ep > 0 ? e.ep : e.sort, isDay(e.airdate) ? e.airdate : '', line(e.name), line(e.name_cn)])
  }
  function toCalendar(list) {
    if (!Array.isArray(list)) return null
    const days = {}
    for (const d of list) {
      const id = isObj(d) && isObj(d.weekday) ? d.weekday.id : 0
      if (id >= 1 && id <= 7 && Array.isArray(d.items)) days[id] = d.items.map(toShow).filter(Boolean).map(({ sum, ...s }) => s).sort((a, b) => (b.hot || 0) - (a.hot || 0))
    }
    return Object.keys(days).length ? days : null
  }
  const STATUS = ['doing', 'wish', 'done', 'hold', 'drop']
  const FROM_BGM = { 1: 'wish', 2: 'done', 3: 'doing', 4: 'hold', 5: 'drop' }
  /** 一条收藏。「看过」的番在 Bangumi 上常常没有集数进度，按看完算。 */
  function toCollection(x) {
    const s = isObj(x) && FROM_BGM[x.type], show = isObj(x) && toShow({ ...(isObj(x.subject) ? x.subject : {}), id: x.subject_id })
    if (!s || !show) return null
    return { show, rec: { s, p: s === 'done' ? Math.max(count(x.ep_status), show.eps) : count(x.ep_status), ...(count(x.rate) && x.rate <= 10 ? { r: x.rate } : {}) } }
  }
  /** 用户名框里也收个人主页的网址。 */
  const userName = (v) => { const s = str(v).trim(), m = /(?:bgm\.tv|bangumi\.tv|chii\.in)\/user\/([^/?#\s]+)/i.exec(s); return (m ? m[1] : s.replace(/^@/, '')).trim() }

  // ── 请求 ─────────────────────────────────────────────────────────────────
  const API = 'https://api.bgm.tv'
  /**
   * send = fetch。最多 2 个同时在飞，两次开始之间至少隔 gap；被限流后到 until 之前不再发。
   * 抛的 code：offline（断网、超时）、limited、gone（404）、changed（返回变了）、server。
   */
  function client(send, { now = Date.now, sleep, gap = 250, timeout = 20000 } = {}) {
    let flying = 0, last = 0, until = 0
    const waiting = []
    const next = () => { while (flying < 2 && waiting.length) { flying++; waiting.shift()() } }
    async function slot() {
      await new Promise((ok) => { waiting.push(ok); next() })
      const due = Math.max(now(), last + gap); last = due
      if (due > now()) await sleep(due - now())
    }
    async function ask(path, body, signal, wait = timeout) {
      await slot()
      try {
        if (signal?.aborted) throw fail('stopped')
        if (now() < until) throw fail('limited', { until })
        const stop = new AbortController(), kill = () => stop.abort(), timer = setTimeout(kill, wait)
        signal?.addEventListener('abort', kill)
        try {
          let res
          try {
            res = await send(API + path, { credentials: 'omit', signal: stop.signal, ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) })
          } catch { throw fail(signal?.aborted ? 'stopped' : 'offline') }
          if (res.status === 429 || res.status === 503) {
            const after = Number(res.headers?.get?.('retry-after')) // 跨域时多半读不到
            until = now() + Math.min(after > 0 ? after : 60, 600) * 1000
            throw fail('limited', { until })
          }
          if (res.status === 404) throw fail('gone')
          if (!res.ok) throw fail('server', { status: res.status })
          let text
          try { text = await res.text() } catch { throw fail(signal?.aborted ? 'stopped' : 'offline') }
          try { return JSON.parse(text) } catch { throw fail('changed') }
        } finally { clearTimeout(timer); signal?.removeEventListener('abort', kill) }
      } finally { flying--; next() }
    }
    /** 总数不对就当接口变了：信了它会只取到第一页，还以为取全了；总数大得离谱则会一直翻下去。 */
    const pageOf = (j) => { if (!isObj(j) || !Array.isArray(j.data) || !Number.isInteger(j.total) || j.total < j.data.length || j.total > 50000) throw fail('changed'); return j }
    return {
      async calendar() { const days = toCalendar(await ask('/calendar')); if (!days) throw fail('changed'); return days },
      async show(id) { const s = toShow(await ask(`/v0/subjects/${id}`)); if (!s) throw fail('changed'); return s },
      async episodes(id) {
        const all = []
        for (let offset = 0; ;) {
          const j = pageOf(await ask(`/v0/episodes?subject_id=${id}&type=0&limit=200&offset=${offset}`))
          all.push(...j.data); offset += j.data.length
          if (offset >= j.total) return toEpisodes(all)
          if (!j.data.length) throw fail('changed') // 说还有，却给了一页空的
        }
      },
      /** q 有字就全站搜；没字就按季度、类型列。未入榜的番评分只有几个人打，按评分排时不列。 */
      async search({ q, season, tag, sort, offset = 0 }, signal) {
        const range = !q && season ? seasonRange(season) : null
        const filter = { type: [2], ...(range ? { air_date: [`>=${range[0]}`, `<${range[1]}`] } : {}), ...(!q && tag ? { meta_tags: [tag] } : {}), ...(!q && sort === 'rank' ? { rank: ['>0'] } : {}) }
        const j = pageOf(await ask(`/v0/search/subjects?limit=20&offset=${offset}`, { keyword: q || '', sort: q ? 'match' : sort === 'rank' ? 'rank' : 'heat', filter }, signal))
        return { shows: j.data.map(toShow).filter(Boolean), total: count(j.total), next: offset + j.data.length }
      },
      /** 全部公开收藏。中途断了就抛，带上取到哪里；一条都不交出去。 */
      async collections(user, onPage, signal) {
        const got = new Map(); let total = 0, offset = 0, odd = 0
        try {
          for (;;) {
            // 收藏接口忙时一页要几十秒，几百部又不能半途作废：每页多等一会儿，断了再试一次
            const page = () => ask(`/v0/users/${encodeURIComponent(user)}/collections?subject_type=2&limit=50&offset=${offset}`, null, signal, timeout * 3)
            const j = pageOf(await page().catch((e) => { if (e.code !== 'offline') throw e; return sleep(2000).then(page) }))
            total = count(j.total)
            for (const x of j.data) { const c = toCollection(x); if (c) got.set(c.show.id, c); else odd++ }
            offset += j.data.length
            onPage?.(Math.min(offset, total), total)
            if (offset >= total) break
            if (!j.data.length) throw fail('changed') // 说还有，却给了一页空的
          }
        } catch (e) { throw Object.assign(e, { got: offset, total }) }
        return { items: [...got.values()], total, odd }
      },
    }
  }

  // ── 用户的那一份 ─────────────────────────────────────────────────────────
  // { v: 1, shows: { [Bangumi 条目 ID]: { s 状态, p 看到第几集, r 评分, bell 提醒, n 译名, o 原名, at 加入, up 改动 } },
  //   notes: [{ id, show, ep, t 时间点, x 正文（有截图可空）, p?: { w, h } 截图尺寸, at }], prefs: { … } }
  // 译名和原名留在这里，是因为条目没了、缓存清了之后还得认得出是哪部。认不得的字段原样留着。
  const VERSION = 1, LIMIT = 500 * 1024 // 宿主同步单份上限 512 KB
  const blank = () => ({ v: VERSION, shows: {}, notes: [], prefs: {} })
  /** null = 从没存过。其余只要不是认得的样子就抛，绝不当成空的。 */
  function parse(raw) {
    if (raw === null || raw === undefined) return blank()
    if (!isObj(raw) || !Number.isInteger(raw.v)) throw fail('damaged')
    if (raw.v > VERSION) throw fail('newer')
    if (!isObj(raw.shows) || !Array.isArray(raw.notes) || (raw.prefs !== undefined && !isObj(raw.prefs))) throw fail('damaged')
    return { ...raw, prefs: raw.prefs || {} }
  }
  const sizeOf = (doc) => new TextEncoder().encode(JSON.stringify(doc)).length
  const recOf = (doc, id) => { const r = Object.hasOwn(doc.shows, String(id)) ? doc.shows[String(id)] : null; return isObj(r) && STATUS.includes(r.s) ? r : null }
  const listed = (doc) => Object.keys(doc.shows).filter((id) => /^\d+$/.test(id) && recOf(doc, id)).map((id) => ({ id: Number(id), ...recOf(doc, id) }))
  const progress = (rec) => count(rec?.p)
  /** 没单独设过时，在看的提醒，其余不提醒。 */
  const bellOn = (rec) => !!rec && (typeof rec.bell === 'boolean' ? rec.bell : rec.s === 'doing')

  // 下面每个操作：(doc) → 改好的 doc，或 null = 不用写。只碰这一次要改的字段。
  const put = (doc, id, rec) => ({ ...doc, shows: { ...doc.shows, [String(id)]: rec } })
  const born = (show, now) => ({ s: 'doing', p: 0, n: show.n, o: show.o, at: now })
  const edit = (show, patch, now) => (doc) => put(doc, show.id, { ...(recOf(doc, show.id) || born(show, now)), ...patch, up: now })
  const drop = (doc, id) => { const { [String(id)]: _, ...shows } = doc.shows; return { ...doc, shows } }
  const setStatus = (show, s, now) => (doc) => (recOf(doc, show.id)?.s === s ? null : edit(show, { s }, now)(doc))
  const setRate = (show, r, now) => (doc) => { const next = edit(show, { r }, now)(doc); if (!r) delete next.shows[show.id].r; return next }
  const setBell = (show, on, now) => edit(show, { bell: on }, now)
  /** 看到第 n 集 = 1 到 n 都看过。 */
  const mark = (show, n, now) => (doc) => (recOf(doc, show.id) && progress(recOf(doc, show.id)) === n ? null : edit(show, { p: n }, now)(doc))
  /** 撤销：只有这部番还是那次操作留下的样子才放回去，之后又改过就不动，返回 null。 */
  const undo = (id, before, after) => (doc) => (JSON.stringify(doc.shows[String(id)]) !== JSON.stringify(after) ? null : before === undefined ? drop(doc, id) : put(doc, id, before))
  const remove = (id) => (doc) => (Object.hasOwn(doc.shows, String(id)) ? { ...drop(doc, id), notes: doc.notes.filter((x) => !(isObj(x) && x.show === id)) } : null)
  /** 重新加过的番保留现状，撤销只补回缺的笔记。 */
  const restore = (id, rec, notes) => (doc) => {
    const back = Object.hasOwn(doc.shows, String(id)), have = new Set(doc.notes.map((x) => x?.id))
    const missing = notes.filter((x) => !have.has(x.id))
    if (back && !missing.length) return null
    return { ...(back ? doc : put(doc, id, rec)), notes: [...doc.notes, ...missing] }
  }
  const notesOf = (doc, id) => doc.notes.filter((x) => isObj(x) && x.show === id && typeof x.x === 'string')
  const addNote = (note) => (doc) => (doc.notes.some((x) => isObj(x) && x.id === note.id) ? null : { ...doc, notes: [...doc.notes, note] })
  const editNote = (id, patch) => (doc) => { let hit = false; const notes = doc.notes.map((x) => (isObj(x) && x.id === id ? ((hit = true), { ...x, ...patch }) : x)); if (!hit) throw fail('note-gone'); return { ...doc, notes } }
  const dropNote = (id) => (doc) => { const notes = doc.notes.filter((x) => !(isObj(x) && x.id === id)); return notes.length === doc.notes.length ? null : { ...doc, notes } }
  const setPref = (k, v) => (doc) => (doc.prefs[k] === v ? null : { ...doc, prefs: { ...doc.prefs, [k]: v } })
  /** 只补没有的。已经在列表里的（包括这个版本读不懂的记录）原样不动。 */
  function importPlan(doc, items) {
    const fresh = items.filter((c) => !Object.hasOwn(doc.shows, String(c.show.id)))
    return { fresh, kept: items.length - fresh.length }
  }
  const importMerge = (items, now) => (doc) => {
    const { fresh } = importPlan(doc, items)
    if (!fresh.length) return null
    return { ...doc, shows: { ...doc.shows, ...Object.fromEntries(fresh.map(({ show, rec }) => [String(show.id), { ...rec, n: show.n, o: show.o, at: now, up: now }])) } }
  }

  // ── 从记录和缓存算出来的 ─────────────────────────────────────────────────
  // info = 缓存里这部番的资料 { …toShow, list: toEpisodes }，可能没有
  /** 总集数；不知道是 0。 */
  const totalOf = (info) => Math.max(count(info?.eps), info?.list?.length || 0)
  /**
   * 已播几集；说不准是 null。有日期的按日期，最后一个已播的位置之前都算播了（中间缺日期不影响）。
   * 一个日期都没有时：开播日加总集数 × 7 天已经过去才当全部播完，否则不猜。
   */
  function airedOf(info, today) {
    if (!info) return null
    const list = info.list || [], total = totalOf(info)
    if (list.some((e) => e[1])) { let n = 0; list.forEach((e, i) => { if (e[1] && e[1] <= today) n = i + 1 }); return n }
    if (info.date && info.date > today) return 0
    if (info.date && total && daysBetween(info.date, today) > total * 7) return total
    return null
  }
  /** 还有几集没看；说不准是 null。集数变少时不出负数。 */
  const leftOf = (rec, info, today) => { const n = airedOf(info, today); return n === null ? null : Math.max(0, n - progress(rec)) }
  /** 位置 n 的集号。续作按这一季从 1 数，有第 0 集的照 Bangumi 写 0。 */
  const epNo = (info, n) => info?.list?.[n - 1]?.[0] ?? n
  /** 下一次播出：{ n, day }，没有就是 null。 */
  function nextOf(info, today) { const list = info?.list || [], i = list.findIndex((e) => e[1] > today); return i < 0 ? null : { n: i + 1, day: list[i][1] } }

  /**
   * 「我追的」这一周：每天一列 [{ id, n }]，n 是当天播的那一集的位置，不知道是 0。
   * 有分集日期的按日期（停播的周就没有）；还没取到分集的，按时间表里的星期先占个位置。
   */
  function myWeek(doc, infoOf, days, today) {
    const cols = weekOf(today).map((day) => ({ day, items: [] }))
    const slot = new Map(); for (const [d, list] of Object.entries(days || {})) for (const s of list) slot.set(s.id, Number(d))
    for (const rec of listed(doc).filter((r) => r.s === 'doing')) {
      const list = infoOf(rec.id)?.list || []
      if (list.some((e) => e[1])) cols.forEach((c) => { const n = list.reduce((m, e, i) => (e[1] === c.day ? i + 1 : m), 0); if (n) c.items.push({ id: rec.id, n }) })
      else if (slot.has(rec.id)) cols[slot.get(rec.id) - 1].items.push({ id: rec.id, n: 0 })
    }
    return cols
  }
  /** 今天该提醒的：开了提醒、今天播、还没看到那一集。 */
  function dueToday(doc, infoOf, days, today) {
    const col = myWeek({ ...doc, shows: Object.fromEntries(listed(doc).filter(bellOn).map((r) => [r.id, { ...doc.shows[r.id], s: 'doing' }])) }, infoOf, days, today).find((c) => c.day === today)
    return col.items.filter((x) => !x.n || progress(recOf(doc, x.id)) < x.n)
  }

  /** 给 Tangu 的工具看的一份只读快照。工具在另一个进程里，读不到 ctx.loadData 那份。 */
  function snapshot(doc, infoOf, days, now) {
    const slot = new Map(); for (const [d, list] of Object.entries(days || {})) for (const s of list) slot.set(s.id, Number(d))
    return {
      schema: 1, writtenAt: new Date(now).toISOString(),
      shows: listed(doc).map((r) => {
        const info = infoOf(r.id)
        return {
          id: r.id, title: str(r.n), originalTitle: str(r.o), status: r.s, watched: progress(r), rating: count(r.r) || null, reminder: bellOn(r),
          totalEpisodes: totalOf(info) || null, firstAired: info?.date || null, weekday: slot.get(r.id) || null, bangumiScore: info?.score || null,
          // 播出日期随快照走，已播几集由工具按提问那天算
          airDates: info?.list?.some((e) => e[1]) ? info.list.map((e) => e[1]) : null, updatedAt: Number.isFinite(r.up) ? new Date(r.up).toISOString() : null,
        }
      }),
      notes: doc.notes.filter((x) => isObj(x) && typeof x.x === 'string').map((x) => ({ showId: x.show, episode: count(x.ep) || null, time: str(x.t) || null, text: x.x, hasScreenshot: !!x.p, writtenAt: Number.isFinite(x.at) ? new Date(x.at).toISOString() : null })),
    }
  }

  // ── 笔记 ─────────────────────────────────────────────────────────────────
  /** '7:52'、'07:52'、'1:02:03' → 规整后的写法；空的是 ''；不像时间是 null。 */
  function clock(v) {
    const s = str(v).trim().replace(/：/g, ':')
    if (!s) return ''
    const m = /^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)$/.exec(s)
    if (!m || (m[1] && Number(m[2]) > 59)) return null
    return m[1] ? `${Number(m[1])}:${two(m[2])}:${m[3]}` : `${two(Number(m[2]))}:${m[3]}`
  }
  const clockAt = (seconds) => {
    const n = Math.floor(Number(seconds))
    if (!Number.isFinite(n) || n < 0) return null
    const h = Math.floor(n / 3600), m = Math.floor(n / 60) % 60, s = n % 60
    return h ? `${h}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`
  }
  const seconds = (t) => str(t).split(':').reduce((n, x) => n * 60 + (Number(x) || 0), 0)
  const byTime = (a, b) => seconds(a.t) - seconds(b.t) || (a.at || 0) - (b.at || 0)
  /** 文件名：去掉各系统不收的字符和会断掉双链的字符。 */
  const fileName = (v) => { const s = line(v).replace(/[\\/:*?"<>|#^[\]\u0000-\u001f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '').slice(0, 80).trim(); return !s || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? `${s || 'note'} 1` : s }
  function noteBody(notes, info, w, imagePath) {
    const eps = [...new Set(notes.map((x) => count(x.ep)))].sort((a, b) => a - b)
    return `${eps.map((ep) => {
      const e = info?.list?.[ep - 1], title = e ? line(w.zh ? e[3] || e[2] : e[2] || e[3]) : ''
      const head = ep ? `## ${w.ep(epNo(info, ep))}${title ? ` ${title}` : ''}` : `## ${w.whole}`
      return [head, ...notes.filter((x) => count(x.ep) === ep).sort(byTime).map((x) => {
        const path = x.p && imagePath?.(x), line = [x.t ? `**${x.t}**` : '', x.x.trim()].filter(Boolean).join(' ')
        return [path && `![](${path})`, line].filter(Boolean).join('\n\n') || (w.zh ? '（未附截图）' : '(Screenshot omitted)')
      })].join('\n\n')
    }).join('\n\n')}\n`
  }

  return {
    isObj, fail, dayOf, isDay, addDays, weekday, weekOf, seasonOf, shiftSeason, seasonRange, cover, toShow, toEpisodes, toCalendar, toCollection, userName, client,
    STATUS, LIMIT, blank, parse, sizeOf, recOf, listed, progress, bellOn, setStatus, setRate, setBell, mark, undo, remove, restore, notesOf, addNote, editNote, dropNote, setPref, importPlan, importMerge,
    totalOf, airedOf, leftOf, epNo, nextOf, myWeek, dueToday, snapshot, clock, clockAt, byTime, fileName, noteBody,
  }
})()

/* @@HOST */
const L = (zh, en) => (ctx.getLocale?.() === 'en' ? en : zh)
const off = new AbortController()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const KEY = (k) => `plugin.${APP.id}.${k}`
const readLs = (k) => { try { return localStorage.getItem(KEY(k)) } catch { return null } }
const writeLs = (k, v) => { try { localStorage.setItem(KEY(k), v) } catch { /* 只影响提醒去重和窗口之间的通知 */ } }
// 设置窗、浮窗也各跑一份插件。后台取数和提醒只在主窗口做。
const MAIN = !/[?&]window=/.test(location.search)
const today = () => core.dayOf(new Date())

const state = {
  doc: null, blocked: null, ready: false, day: today(),
  cal: null, calAt: 0, calErr: null, calBusy: false, errs: new Map(), busy: new Set(),
  page: 'week', scope: ['mine', 'all'].includes(readLs('scope')) ? readLs('scope') : null, id: null, openDays: new Set(), chunk: null, nonce: 0,
  cat: { q: '', season: core.seasonOf(today()), tag: '', sort: 'heat', items: [], total: 0, next: 0, phase: 'idle', err: null },
  noteScope: 'show', noteTarget: null, noteJust: null,
}
const subs = new Set()
let queued = false
function publish() { if (queued) return; queued = true; queueMicrotask(() => { queued = false; if (!off.signal.aborted) for (const f of [...subs]) f(); emit('changed') }) }
/** 和拓展说话：同一个窗口里的事件，名字和 detail 是约定，见 README「给拓展的约定」。 */
const emit = (name, detail) => { const d = { ...detail }; window.dispatchEvent(new CustomEvent(`${APP.id}:${name}`, { detail: d })); return d }
/** 时间表看哪一份：用户自己选过就按他的；没选过时，一部都没加就看全部，加了就看我追的。读不出记录时不当成没加。 */
const scope = () => state.returnScope ?? state.scope ?? (state.doc && !core.listed(state.doc).length ? 'all' : 'mine')
function pickScope(value) {
  writeLs('scope', value)
  set({ scope: value, returnScope: null })
}
const set = (patch) => { Object.assign(state, patch); publish() }

// ── 用户的那一份 ───────────────────────────────────────────────────────────
let chain = Promise.resolve()
/** 同一个窗口里排队，窗口之间用 Web Locks。读和写都在锁里，读到旧的不会盖掉刚写的。 */
function locked(fn) {
  const run = () => (navigator.locks?.request ? navigator.locks.request(`${APP.id}:data`, fn) : fn())
  const p = chain.then(run, run)
  chain = p.catch(() => {})
  return p
}
let broken = false, loadedAt = 0
async function read(keepNull = false) {
  if (!ctx.loadData || !ctx.saveData) throw core.fail('no-storage')
  let raw
  try { raw = await ctx.loadData() } catch (e) {
    // 这次运行里读坏过一次就不再写：宿主会把之后的保存当成「没核对过」，写了也可能被别处那份换掉
    if (e?.code === 'plugin-data-unreadable') { broken = true; throw core.fail('unreadable') }
    throw core.fail('read-failed')
  }
  return keepNull && raw == null ? null : core.parse(raw)
}
function adopt(doc) { state.doc = doc; state.ready = true; state.blocked = broken ? 'restart' : null; loadedAt = Date.now(); share(); publish() }
function block(e) { state.ready = true; state.blocked = e.code || 'read-failed'; share(); publish() }
const load = () => locked(async () => { try { const doc = await read(true); adopt(doc ?? core.blank()); return doc } catch (e) { block(e) } })
/** 改用户内容的唯一入口。op 收到刚读出来的那份，返回改好的，或 null = 不用写。 */
const change = (op) => locked(async () => {
  if (broken) throw core.fail('restart')
  let doc
  try { doc = await read() } catch (e) { block(e); throw e }
  const next = op(doc)
  if (!next) { adopt(doc); return null }
  if (core.sizeOf(next) > core.LIMIT && core.sizeOf(next) > core.sizeOf(doc)) { adopt(doc); throw core.fail('too-big') } // 已经超了也还能删
  try { await ctx.saveData(next) } catch { throw core.fail('save-failed') }
  adopt(next); writeLs('rev', `${Date.now()}-${Math.random()}`)
  return { before: doc, after: next }
})
/** 界面上的改动都走这里：失败说清楚，控件弹回原来的样子。 */
async function edit(op) {
  try { return (await change(op)) || {} } catch (e) { state.nonce++; publish(); toast(errText(e), { level: 'error', key: 'error' }); return null }
}

const errText = (e) => ({
  offline: () => L('连不上 Bangumi。', "Can't reach Bangumi."),
  limited: () => L('Bangumi 说请求太多了，过一会儿再试。', 'Bangumi is limiting requests. Try again later.'),
  gone: () => L('Bangumi 上找不到了。', 'Not found on Bangumi.'),
  changed: () => L('Bangumi 返回的内容认不出来，可能是它的接口变了。', "Bangumi's reply can't be read. Its interface may have changed."),
  server: () => L(`Bangumi 出错了（${e.status}）。`, `Bangumi returned an error (${e.status}).`),
  unreadable: () => L('你的追番记录读不出来，所以先停住，没有改动它。重启 Forsion 再试。', "Your list can't be read, so nothing was changed. Restart Forsion and try again."),
  restart: () => L('追番记录刚才读不出来过。为了不盖掉它，重启 Forsion 之后才能改。', "Your list couldn't be read earlier. To avoid overwriting it, restart Forsion before making changes."),
  damaged: () => L('你的追番记录格式不对，所以先停住，没有改动它。', "Your list is in an unexpected format, so nothing was changed."),
  newer: () => L(`你的追番记录来自更新版本的${APP.name}，更新插件后再用。`, `Your list was saved by a newer version of ${APP.name}. Update the plugin to use it.`),
  'read-failed': () => L('你的追番记录暂时读不到，没有改动它。', "Your list can't be read right now. Nothing was changed."),
  'no-storage': () => L('这个版本的 Forsion 存不了追番记录。', "This version of Forsion can't store your list."),
  'save-failed': () => L('没有存上，再试一次。', "That wasn't saved. Try again."),
  'too-big': () => L('这样改，记录会超过上限（500 KB），所以没有存。可以先移出一些番，或删掉一些笔记。', 'This would take your list over its 500 KB limit, so nothing was saved. Remove some shows or notes first.'),
  'note-gone': () => L('这条笔记已经在别处删掉了。', 'This note was deleted elsewhere.'),
}[e?.code] || (() => L('没有完成，再试一次。', "That didn't work. Try again.")))()
const toast = (text, o) => ctx.notify?.(text, o)

// ── 缓存：能重新取的都在这里，坏了就重来 ──────────────────────────────────
const api = core.client((u, i) => { if (off.signal.aborted) throw core.fail('stopped'); return fetch(u, i) }, { sleep })
let cache = {}
const seen = new Map() // 只看过、没加进列表的，不落盘
const opened = new Set(), covers = new Set()
const infoOf = (id) => cache[id] || seen.get(id) || null
const store = ctx.storage
let cacheTimer
let shotCleanupStarted = false

const noteTarget = () => state.noteTarget ?? state.id
const shotPath = (id) => `shots/${id}.jpg`
const validShotId = (id) => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
const goodSize = (n) => Number.isSafeInteger(n) && n > 0
const validShot = (x) => validShotId(x.id) && goodSize(x.p?.w) && goodSize(x.p?.h)
function shotUrl(x) {
  try { return (validShot(x) && store?.url?.(shotPath(x.id))) || '' } catch { return '' }
}
function saveCache() {
  clearTimeout(cacheTimer)
  cacheTimer = setTimeout(async () => {
    if (!store || off.signal.aborted) return
    try {
      await store.write('cache/shows.json', JSON.stringify({ v: 1, shows: cache }))
      if (state.cal) await store.write('cache/calendar.json', JSON.stringify({ v: 1, at: state.calAt, days: state.cal }))
    } catch { /* 缓存写不上不影响用 */ }
  }, 800)
}
async function loadCache() {
  if (!store) return
  const json = async (p) => { try { const j = JSON.parse(await store.readText(p)); return core.isObj(j) && j.v === 1 ? j : null } catch { return null } }
  const [a, b, c] = await Promise.all([json('cache/shows.json'), json('cache/calendar.json'), store.list('cache/covers').catch(() => [])])
  const okay = (x) => core.isObj(x) && Number.isInteger(x.id) && (x.list === undefined || (Array.isArray(x.list) && x.list.every(Array.isArray)))
  if (a && core.isObj(a.shows)) cache = { ...Object.fromEntries(Object.entries(a.shows).filter(([, x]) => okay(x))), ...cache }
  if (b && core.isObj(b.days) && Object.values(b.days).every((d) => Array.isArray(d) && d.every(okay)) && !state.cal) { state.cal = b.days; state.calAt = Number(b.at) || 0 }
  for (const f of c) covers.add(f.name)
}
// 文件可能比删除笔记早很多。首次见到无引用后再留七天，撤销仍能找回原图。
function cleanShots() {
  const stopped = () => broken || state.blocked || off.signal.aborted
  if (!MAIN || !store || shotCleanupStarted || stopped()) return
  shotCleanupStarted = true
  return locked(async () => {
    const checked = async () => { try { return await read(true) } catch (e) { block(e); return null } }
    if (stopped()) return
    const first = await checked()
    if (!first || stopped()) return
    const entries = await store.list('shots')
    if (stopped()) return
    const cachePath = 'cache/shot-orphans.json', now = Date.now(), cutoff = now - 7 * 86400000
    let prior = {}
    try {
      const saved = JSON.parse(await store.readText(cachePath))
      if (core.isObj(saved) && Object.entries(saved).every(([id, t]) => validShotId(id) && goodSize(t) && t <= now)) prior = saved
    } catch { /* 无法确认首次发现的时间，从今天重新计时 */ }
    if (stopped()) return
    const last = await checked()
    if (!last || stopped()) return
    const refs = new Set([...first.notes, ...last.notes].map((x) => typeof x?.id === 'string' && x.id.toLowerCase()))
    const next = {}, expired = []
    for (const f of entries) {
      if (f?.kind !== 'file' || typeof f.name !== 'string' || !f.name.endsWith('.jpg')) continue
      const id = f.name.slice(0, -4)
      if (!validShotId(id) || refs.has(id)) continue
      next[id] = prior[id] ?? now
      if (next[id] < cutoff && Number.isFinite(f.mtime) && f.mtime > 0 && f.mtime < cutoff) expired.push(id)
    }
    if (stopped()) return
    await store.write(cachePath, JSON.stringify(next))
    for (const id of expired) {
      if (stopped()) return
      await store.remove(shotPath(id))
    }
  }).catch(() => {})
}
/** 记下资料。没进列表的只留在内存，打开过详情的才落盘。 */
function remember(show, more) {
  const old = infoOf(show.id), next = { ...old, ...show, eps: show.eps || old?.eps || 0, ...more }
  if (opened.has(show.id) || (state.doc && core.recOf(state.doc, show.id))) { cache[show.id] = next; seen.delete(show.id); saveCache() } else seen.set(show.id, next)
}
const HOUR = 3600e3
async function refreshShow(id, force) {
  const info = infoOf(id), rec = state.doc && core.recOf(state.doc, id)
  if (state.busy.has(id) || (!force && info?.at && Date.now() - info.at < (rec?.s === 'doing' ? 12 : 72) * HOUR)) return
  state.busy.add(id); publish()
  try {
    const [show, list] = await Promise.all([api.show(id), api.episodes(id).catch((e) => { if (e.code === 'gone') return []; throw e })])
    remember(show, { list, at: Date.now(), gone: false }); state.errs.delete(id); keepCover(id)
  } catch (e) {
    state.errs.set(id, e)
    if (e.code === 'gone' && info) remember(info, { gone: true, at: Date.now() }) // 条目没了，留着上次的资料
    throw e
  } finally { state.busy.delete(id); share(); publish() }
}
/** 在看的逐部更新。断网或被限流就停，剩下的下次再说。返回是不是都新鲜。 */
let mineRun = null
function refreshMine(force) {
  return (mineRun ??= (async () => {
    let ok = true
    for (const { id } of core.listed(state.doc || core.blank()).filter((r) => r.s === 'doing' || core.bellOn(r))) {
      if (off.signal.aborted) return false
      try { await refreshShow(id, force) } catch (e) { if (e.code === 'offline' || e.code === 'limited') return false; if (e.code !== 'gone') ok = false }
    }
    return ok
  })().finally(() => { mineRun = null }))
}
let calWait = 0 // 没取成就隔几分钟再试
async function refreshCal(force) {
  if (state.calBusy || (!force && Date.now() < calWait) || (!force && state.cal && Date.now() - state.calAt < 6 * HOUR && core.dayOf(new Date(state.calAt)) === today())) return
  set({ calBusy: true })
  try {
    const days = await api.calendar()
    for (const s of Object.values(days).flat()) { const { hot, ...show } = s; remember({ ...infoOf(s.id), ...show, eps: show.eps, date: show.date || infoOf(s.id)?.date || '' }) }
    set({ cal: days, calAt: Date.now(), calErr: null }); saveCache(); share()
  } catch (e) { calWait = Date.now() + 3 * 60e3; set({ calErr: e }) } finally { set({ calBusy: false }) }
}
/** 第一次有界面要用时才取数，没打开过就不联网。 */
let awake = false
function wake() { if (awake || !MAIN) return; awake = true; boot.then(() => { refreshCal(); refreshMine() }) }

// 封面：列表里的存一份在本机，断网时也看得到
const coverName = (id) => `${id}.jpg`
const coverQueue = []; let coverBusy = false
function keepCover(id) {
  if (!store || covers.has(coverName(id)) || coverQueue.includes(id) || !state.doc || !core.recOf(state.doc, id) || !infoOf(id)?.img) return
  coverQueue.push(id); pumpCovers()
}
async function pumpCovers() {
  if (coverBusy) return
  coverBusy = true
  while (coverQueue.length && !off.signal.aborted) {
    const id = coverQueue.shift()
    try {
      const url = infoOf(id).img, bytes = await fetchImage(url)
      if (bytes?.byteLength) { await store.write(`cache/covers/${coverName(id)}`, bytes); covers.add(coverName(id)) }
    } catch { /* 取不到就继续用网上那张 */ }
    await sleep(200)
  }
  coverBusy = false; publish()
}
async function fetchImage(url) {
  const r = await fetch(url, { credentials: 'omit', signal: off.signal })
  return r.ok && /^image\//.test(r.headers.get('content-type') || '') ? r.arrayBuffer() : null
}
function coverUrl(id, small) {
  const local = covers.has(coverName(id)) && store?.url(`cache/covers/${coverName(id)}`)
  return local || (small ? core.cover(infoOf(id)?.img, 100) : infoOf(id)?.img) || ''
}

// 给工具看的快照
let shareTimer, shareDue = false
function share() {
  if (!store || !MAIN) return
  clearTimeout(shareTimer)
  shareTimer = setTimeout(() => {
    if (off.signal.aborted || !state.ready) return
    const body = state.doc && (!state.blocked || state.blocked === 'restart') ? core.snapshot(state.doc, infoOf, state.cal, Date.now()) : { schema: 1, writtenAt: new Date().toISOString(), error: state.blocked }
    shareDue = false
    store.write('agent/list.json', JSON.stringify(body)).catch(() => { shareDue = true }) // 留着的是旧的一份，下次巡查时重写
  }, 400)
}

// ── 提醒 ───────────────────────────────────────────────────────────────────
const pref = (k, d) => state.doc?.prefs?.[k] ?? d
const remindAt = () => { const v = pref('remindAt', '20:00'); return /^\d\d:\d\d$/.test(v) ? v : '20:00' }
let nextTry = 0
/** 每天一条，几部合在一起。弹过的日子记在这台设备上，重启、多开窗口都不会再弹。 */
async function remind() {
  const now = new Date(), day = core.dayOf(now), hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  if (!MAIN || !state.doc || !pref('remind', true) || hm < remindAt() || readLs('reminded') === day || Date.now() < nextTry) return
  if (!core.listed(state.doc).some(core.bellOn)) return
  nextTry = Date.now() + 10 * 60e3
  const fresh = await refreshMine()
  const say = async (lock) => {
    if (lock === null || readLs('reminded') === day || !state.doc) return
    const due = core.dueToday(state.doc, infoOf, state.cal, day)
    if (!due.length) { if (fresh) writeLs('reminded', day); return } // 没取全时不下「今天没有」的结论，过会儿再看
    writeLs('reminded', day)
    const items = due.slice(0, 5).map((x) => { const t = titleOf(x.id); return x.n ? L(`《${t}》${epText(infoOf(x.id), x.n)}`, `${t} ${epText(infoOf(x.id), x.n)}`) : L(`《${t}》`, t) })
    const more = due.length - items.length
    toast(L(`${items.join('、')}${more ? `，还有 ${more} 部` : ''}，今天播出。`, `${items.join(', ')}${more ? ` and ${more} more` : ''} air today.`), {
      title: L(`今天有 ${due.length} 部更新`, `${due.length} ${due.length === 1 ? 'show has' : 'shows have'} new episodes today`), sticky: true, key: 'today',
      action: { label: L('看看', 'View'), run() { visit('week'); set({ returnScope: 'mine' }); ctx.openView('main') } },
    })
  }
  if (navigator.locks?.request) await navigator.locks.request(`${APP.id}:remind`, { ifAvailable: true }, say)
  else await say()
}

// ── 文字 ───────────────────────────────────────────────────────────────────
const ST = () => ({ doing: L('在看', 'Watching'), wish: L('想看', 'Planned'), done: L('看过', 'Watched'), hold: L('搁置', 'On hold'), drop: L('抛弃', 'Dropped') })
const epText = (info, n) => L(`第 ${core.epNo(info, n)} 集`, `Ep ${core.epNo(info, n)}`)
const DOW = ['一二三四五六日', ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']]
const dow = (d) => L(`周${DOW[0][d - 1]}`, DOW[1][d - 1])
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const dateText = (day, full) => { const [y, m, d] = day.split('-').map(Number), yr = full || y !== Number(state.day.slice(0, 4)); return L(`${yr ? `${y} 年 ` : ''}${m} 月 ${d} 日`, `${MON[m - 1]} ${d}${yr ? `, ${y}` : ''}`) }
const seasonText = (s) => { const [y, q] = s.split('-').map(Number); return L(`${y} ${'冬春夏秋'[q - 1]}季`, `${['Winter', 'Spring', 'Summer', 'Fall'][q - 1]} ${y}`) }
/** 番名：用户没选过时，中文界面用译名，英文界面用原名（Bangumi 没有英文名）。 */
function titleOf(id, fallback) {
  const x = infoOf(id) || (state.doc && core.recOf(state.doc, id)) || fallback || {}
  return (pref('title', L('zh', 'orig')) === 'orig' ? x.o || x.n : x.n || x.o) || `#${id}`
}
/** 写进记录时用的名字：有资料用资料，没有就用记录里原来的。 */
const showOf = (id) => { const x = infoOf(id) || (state.doc && core.recOf(state.doc, id)) || {}; return { id, n: x.n || '', o: x.o || '' } }

// ── 画界面 ─────────────────────────────────────────────────────────────────
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const ic = (n, size = 15) => `<i class="ffl-ic" data-ic="${n}" data-size="${size}"></i>`
const btn = (act, label, icon = '', cls = 'ghost') => `<button type="button" class="btn sm ${cls}" data-act="${esc(act)}">${icon ? ic(icon, 14) : ''}<span>${esc(label)}</span></button>`
const ib = (act, icon, tip) => `<button type="button" class="ffl-ib" data-act="${esc(act)}" aria-label="${esc(tip)}" data-tip="${esc(tip)}">${ic(icon, 16)}</button>`
const cov = (id, cls = '') => { const u = coverUrl(id); return `<span class="ffl-cv ${cls}">${u ? `<img src="${esc(u)}" alt="" loading="lazy" decoding="async">` : ic('video', 22)}</span>` }
const bar = (text, act) => `<div class="ffl-bar">${ic('info')}<span>${esc(text)}</span>${act || ''}</div>`

/**
 * 按段画：每段的 HTML 没变就不动它，所以输入框、滚动位置和拓展插进来的东西都留得住。
 * 段 = { k, html, live?, sig?, attrs?, cls? }。live(el) 挂宿主控件，返回收尾函数；html 或 sig 变了才重挂。attrs 每次都更新。
 */
function pane(root) {
  let page = null, parts = new Map()
  const clear = () => { for (const p of parts.values()) p.off?.(); parts = new Map(); root.replaceChildren() }
  return {
    draw(key, list) {
      const moved = page !== null && key !== page
      if (key !== page) { clear(); page = key; root.scrollTop = 0 }
      const keep = new Set(list.map((s) => s.k))
      for (const [k, p] of parts) if (!keep.has(k)) { p.off?.(); p.el.remove(); parts.delete(k) }
      let prev = null
      for (const s of list) {
        let p = parts.get(s.k)
        if (!p) { p = { el: document.createElement('div'), sig: null }; p.el.className = s.cls || 'ffl-part'; parts.set(s.k, p) }
        if ((prev ? prev.nextElementSibling : root.firstElementChild) !== p.el) prev ? prev.after(p.el) : root.prepend(p.el)
        prev = p.el
        for (const [a, v] of Object.entries(s.attrs || {})) if (p.el.getAttribute(a) !== String(v)) p.el.setAttribute(a, v)
        const sig = `${s.html ?? ''}\n${s.sig ?? ''}`
        if (s.html === undefined || sig === p.sig) { s.sync?.(p.el); continue }
        const active = p.el.contains(document.activeElement) && document.activeElement
        const had = active && active.dataset.act, input = active && active.dataset.in
        p.off?.(); p.off = null; p.sig = sig; p.el.innerHTML = s.html
        if (moved && (s.k === 'head' || s.k === 'grid')) p.el.dataset.motion = 'enter'
        for (const i of p.el.querySelectorAll('[data-ic]')) { const svg = ctx.ui?.icon?.(i.dataset.ic, { size: Number(i.dataset.size) }); if (svg) i.replaceChildren(svg) }
        const offs = [...p.el.querySelectorAll('[data-tip]')].map((e) => ctx.ui?.attachTooltip?.(e, e.dataset.tip)).filter(Boolean).map((h) => () => h.dispose())
        const live = s.live?.(p.el); if (live) offs.push(live)
        p.off = () => offs.forEach((f) => f())
        if (input) {
          const field = p.el.querySelector(`[data-in="${CSS.escape(input)}"]`)
          field?.focus({ preventScroll: true }); field?.setSelectionRange(active.selectionStart, active.selectionEnd, active.selectionDirection)
        }
        if (had) p.el.querySelector(`[data-act="${CSS.escape(had)}"]`)?.focus({ preventScroll: true })
      }
    },
    dispose() { clear() },
  }
}
const control = (el, o) => { const h = ctx.ui.mountControl(el, o); return () => h.dispose() }
const emptyPart = (k, o) => ({ k, cls: 'ffl-empty', html: '<div></div>', sig: JSON.stringify([L(1, 2), o.title, o.line, o.action?.label, o.secondary?.label]), live: (el) => { const h = ctx.ui.mountEmptyState(el.firstChild, o); return () => h.dispose() } })
const savedAt = () => { const d = new Date(state.calAt), hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; return core.dayOf(d) === state.day ? L(`今天 ${hm}`, `${hm} today`) : dateText(core.dayOf(d)) }
/** 记录读不出来时每一页顶上都说明，绝不画成「还没有在追的番」。 */
const blockedPart = () => (state.blocked ? [{ k: 'blocked', html: bar(errText({ code: state.blocked }), state.blocked === 'restart' ? '' : btn('reload', L('再读一次', 'Read again'))) }] : [])
const skeleton = (n, cls) => `<div class="${cls}">${'<div><i class="ffl-sk ffl-skc"></i><i class="ffl-sk ffl-skt"></i></div>'.repeat(n)}</div>`

function weekPage() {
  const mine = scope() === 'mine', doc = state.doc, bare = !!doc && !core.listed(doc).length
  const head = {
    k: 'head', cls: 'ffl-head', sig: `${scope()}${L(1, 2)}${state.nonce}`,
    html: `<div class="ffl-seg"></div><b>${esc(L(`${seasonText(core.seasonOf(state.day)).replace(' ', ' 年')}番`, seasonText(core.seasonOf(state.day))))}</b><span class="ffl-sp"></span>${ib('remind', 'bell', L('更新提醒', 'Reminders'))}${ib('refresh', 'refresh', L('刷新', 'Refresh'))}`,
    live: (el) => control(el.firstChild, { type: 'segmented', value: scope(), label: L('范围', 'Range'), options: [{ value: 'mine', label: L('我追的', 'Mine') }, { value: 'all', label: L('全部', 'All') }], onChange: pickScope }),
  }
  const warn = state.calErr && state.cal ? [{ k: 'warn', html: bar(`${errText(state.calErr)}${L(`下面是${savedAt()}存下的时间表。`, ` Showing the schedule saved ${savedAt()}.`)}`, btn('refresh', L('重试', 'Retry'))) }] : []
  // 一部都没加时直接给全部，顶上说清楚怎么开始
  const start = !mine && bare ? [{ k: 'start', html: bar(L('这是今天前后全部在播的番。点开一部，加入在看。', 'Everything airing this week. Open a show to start watching it.'), btn('import', L('从 Bangumi 导入', 'Import from Bangumi'))) }] : []
  const top = [head, ...blockedPart(), ...start, ...warn]
  if (!state.ready) return [head, { k: 'grid', html: skeleton(7, 'ffl-week') }]
  if (mine && !doc) return top
  if (mine && !core.listed(doc).length) return [...top, emptyPart('empty', {
    icon: 'video', title: L('还没有在追的番', 'Nothing on your list yet'), line: L('从目录里挑一部，这里会按星期排好它的更新。', 'Pick a show from the catalog and its new episodes line up here by weekday.'),
    action: { label: L('去目录', 'Open catalog'), run: () => visit('catalog') }, secondary: { label: L('从 Bangumi 导入', 'Import from Bangumi'), run: () => importDialog() },
  })]
  if (!state.cal && !mine) return [...top, state.calErr ? emptyPart('empty', { icon: 'cloud', title: errText(state.calErr), line: L('时间表要联网才能取。你追的番和进度都在本机，不受影响。', 'The schedule needs a connection. Your list and progress are on this device and still work.'), action: { label: L('重试', 'Retry'), run: () => act('refresh') } }) : { k: 'grid', html: skeleton(14, 'ffl-week') }]
  const cols = core.myWeek(doc || core.blank(), infoOf, state.cal, state.day)
  if (mine && !cols.some((c) => c.items.length)) {
    if (state.busy.size || state.calBusy || mineRun) return [...top, { k: 'grid', html: skeleton(7, 'ffl-week') }]
    return [...top, emptyPart('empty', { icon: 'calendar-days', title: L('这一周没有你追的番更新', 'None of your shows air this week'), line: L('左边是你的全部番剧。', 'Your whole list is on the left.'), action: { label: L('看全部时间表', 'See the full schedule'), run: () => pickScope('all') } })]
  }
  const card = ({ id, n }, day) => {
    const info = infoOf(id), rec = core.recOf(doc, id), seenIt = n && core.progress(rec) >= n, left = n ? n - core.progress(rec) : 0
    const st = day > state.day ? (n ? esc(epText(info, n)) : '') : !n ? '' : seenIt ? `${ic('check', 13)}${esc(epText(info, n))}` : `<b class="ffl-due">${esc(left > 1 ? L(`差 ${left} 集`, `${left} behind`) : epText(info, n))}</b>`
    return `<button type="button" class="ffl-card" data-act="open:${id}">${cov(id)}<b>${esc(titleOf(id))}</b><small>${st || '&nbsp;'}</small></button>`
  }
  const plain = (s) => `<button type="button" class="ffl-card" data-act="open:${s.id}">${cov(s.id)}<b>${esc(titleOf(s.id))}</b><small>${s.score ? esc(s.score.toFixed(1)) : '&nbsp;'}</small></button>`
  const html = cols.map((c, i) => {
    const own = c.items.map((x) => card(x, c.day)).join('')
    let rest = ''
    if (!mine) {
      const ids = new Set(c.items.map((x) => x.id)), others = (state.cal?.[i + 1] || []).filter((s) => !ids.has(s.id)), big = Math.max(0, 2 - c.items.length)
      const open = state.openDays.has(i), lines = open ? others.slice(big) : others.slice(big, big + 4), hidden = others.length - big - lines.length
      rest = others.slice(0, big).map(plain).join('') + lines.map((s) => `<button type="button" class="ffl-line" data-act="open:${s.id}">${esc(titleOf(s.id))}</button>`).join('') + (hidden > 0 ? `<button type="button" class="ffl-line ffl-faint" data-act="day:${i}">${esc(L(`另外 ${hidden} 部`, `${hidden} more`))}</button>` : '')
    }
    return `<div class="ffl-col${c.day === state.day ? ' ffl-on' : ''}"${c.day === state.day ? ' aria-current="date"' : ''}><div class="ffl-day"><span>${esc(dow(i + 1))}</span><b>${Number(c.day.slice(8))}</b></div><div class="ffl-items">${own}${rest}</div></div>`
  }).join('')
  return [...top, { k: 'grid', html: `<div class="ffl-week">${html}</div>` }]
}

// 类型用 Bangumi 的公共标签，界面写双语，请求里用中文
const TAGS = [['原创', 'Original'], ['漫画改', 'From manga'], ['小说改', 'From novels'], ['游戏改', 'From games'], ['日常', 'Slice of life'], ['校园', 'School'], ['恋爱', 'Romance'], ['喜剧', 'Comedy'], ['奇幻', 'Fantasy'], ['科幻', 'Sci-fi'], ['战斗', 'Action'], ['冒险', 'Adventure'], ['悬疑', 'Mystery'], ['运动', 'Sports'], ['音乐', 'Music'], ['治愈', 'Healing'], ['机战', 'Mecha']]
// 历史里的目录保留原来的结果。离开时还没取完的那一页，回来时也能接着看。
const pendingCatalogs = new Set()
function reviseCatalog(patch) {
  const c = state.cat
  if (!trail.some((entry) => entry.cat === c)) { clearTimeout(c.typing); c.stop?.abort() }
  state.cat = { ...c, ...patch, typing: null, stop: null }
  return state.cat
}
function showResults(c, r, fromSidebar = false) {
  for (const s of r.shows) {
    if (fromSidebar) fillSummary(s)
    else remember({ ...s, date: s.date || infoOf(s.id)?.date || '' })
  }
  const items = [...new Set([...c.items, ...r.shows.map((s) => s.id)])]
  Object.assign(c, { phase: 'ok', items, total: r.total, next: r.next, err: null })
}
async function findShows(more, c = reviseCatalog({})) {
  if (off.signal.aborted) return
  const stop = c.stop = new AbortController()
  pendingCatalogs.add(stop)
  Object.assign(c, { phase: more ? 'more' : 'load', err: null, ...(more ? {} : { items: [], next: 0, total: 0 }) }); publish()
  try {
    const r = await api.search({ q: c.q.trim(), season: c.season, tag: c.tag, sort: c.sort, offset: more ? c.next : 0 }, stop.signal)
    if (stop.signal.aborted) return
    showResults(c, r); publish()
  } catch (e) { if (!stop.signal.aborted) { Object.assign(c, { phase: more ? 'ok' : 'err', err: e }); publish() } }
  finally { pendingCatalogs.delete(stop) }
}
function catalogPage() {
  const c = state.cat, q = c.q.trim(), now = core.seasonOf(state.day)
  if (c.phase === 'idle') { c.phase = 'load'; queueMicrotask(() => findShows(false, c)) }
  const seasons = Array.from({ length: 26 }, (_, i) => core.shiftSeason(now, 1 - i))
  const pick = (k) => (v) => findShows(false, reviseCatalog({ [k]: v }))
  const find = { k: 'find', cls: 'ffl-find', sig: L(1, 2), html: `<label class="ffl-search">${ic('search')}<input data-in="q" type="search" value="" placeholder="${esc(L('搜番名、原名', 'Search titles'))}" aria-label="${esc(L('搜番名、原名', 'Search titles'))}"></label>`, live: (el) => { el.querySelector('input').value = state.cat.q } }
  const tools = q ? { k: 'tools', cls: 'ffl-tools', html: `<small>${esc(c.phase === 'load' ? L('正在搜…', 'Searching…') : L(`全站找到 ${c.total} 部`, `${c.total} found`))}</small>` } : {
    k: 'tools', cls: 'ffl-tools', sig: [c.season, c.tag, c.sort, L(1, 2)].join(), html: '<span></span><span></span><span class="ffl-sp"></span><span></span>',
    live: (el) => { const [a, b, , d] = el.children, offs = [
      control(a, { type: 'select', value: c.season, label: L('季度', 'Season'), options: [...seasons.map((s) => ({ value: s, label: seasonText(s) })), { value: '', label: L('不限时间', 'Any time') }], onChange: pick('season') }),
      control(b, { type: 'select', value: c.tag, label: L('类型', 'Genre'), options: [{ value: '', label: L('全部类型', 'All genres') }, ...TAGS.map(([zh, en]) => ({ value: zh, label: L(zh, en) }))], onChange: pick('tag') }),
      control(d, { type: 'select', value: c.sort, label: L('排序', 'Sort'), options: [{ value: 'heat', label: L('按热度', 'By popularity') }, { value: 'rank', label: L('按评分', 'By rating') }], onChange: pick('sort') })]; return () => offs.forEach((f) => f()) },
  }
  const top = [{ k: 'headgap', cls: 'ffl-gap', html: '' }, find, tools, ...blockedPart()]
  if (c.phase === 'load') return [...top, { k: 'grid', html: skeleton(12, 'ffl-grid') }]
  if (c.phase === 'err') return [...top, emptyPart('empty', { icon: 'cloud', title: errText(c.err), line: L('目录要联网才能看。你追的番和进度都在本机，不受影响。', 'The catalog needs a connection. Your list and progress are on this device and still work.'), action: { label: L('重试', 'Retry'), run: () => findShows() } })]
  if (!c.items.length) return [...top, emptyPart('empty', q ? { icon: 'search', title: L(`没有找到「${q}」`, `No results for "${q}"`), line: L('换个译名，或者用原名再搜一次。', 'Try another translation, or search by the original title.'), action: { label: L('清掉搜索', 'Clear search'), run: () => clearSearch() } } : { icon: 'layout-grid', title: L('这里没有番', 'Nothing here'), line: L('换个季度或类型看看。', 'Try another season or genre.') })]
  const grid = c.items.map((id) => { const x = infoOf(id), rec = state.doc && core.recOf(state.doc, id); return `<button type="button" class="ffl-card" data-act="open:${id}">${cov(id)}${rec ? `<em>${esc(ST()[rec.s])}</em>` : ''}<b>${esc(titleOf(id))}</b><small>${[x?.score ? x.score.toFixed(1) : '', x?.eps ? L(`${x.eps} 集`, `${x.eps} ep`) : ''].filter(Boolean).map(esc).join('　') || '&nbsp;'}</small></button>` }).join('')
  const more = c.next < c.total ? [{ k: 'more', cls: 'ffl-more', html: `${c.err ? `<small>${esc(errText(c.err))}</small>` : ''}${c.phase === 'more' ? `<small>${esc(L('正在取…', 'Loading…'))}</small>` : btn('more20', L('再看 20 部', 'Show 20 more'))}` }] : []
  return [...top, { k: 'grid', html: `<div class="ffl-grid">${grid}</div>` }, ...more]
}
const clearSearch = () => { for (const i of document.querySelectorAll('.ffl [data-in="q"]')) i.value = ''; findShows(false, reviseCatalog({ q: '' })) }

const CHUNK = 100
function detailPage() {
  return [backPart(), ...showParts()]
}
function showParts() {
  const id = state.id, info = infoOf(id), rec = state.doc && core.recOf(state.doc, id), busy = state.busy.has(id), err = state.errs.get(id)
  const p = core.progress(rec), total = core.totalOf(info), aired = core.airedOf(info, state.day), left = core.leftOf(rec, info, state.day), next = core.nextOf(info, state.day), list = info?.list || []
  if (!info && !rec && !err) return [{ k: 'head', html: `<div class="ffl-dh"><span class="ffl-cv ffl-big ffl-sk"></span><div class="ffl-di"><i class="ffl-sk ffl-skt"></i><i class="ffl-sk ffl-skt"></i></div></div>` }]
  const facts = [info?.date ? L(`${dateText(info.date, true)}开播`, `From ${dateText(info.date, true)}`) : '', next ? L(`每${dow(core.weekday(next.day))}`, dow(core.weekday(next.day))) : '', total ? L(`共 ${total} 集`, `${total} episodes`) : info ? L('集数未定', 'Episode count unknown') : ''].filter(Boolean).join(' · ')
  const other = info && titleOf(id) === info.n ? info.o : info?.n
  const head = {
    k: 'head', sig: `${rec?.s}${state.nonce}${L(1, 2)}`,
    html: `<div class="ffl-dh">${cov(id, 'ffl-big')}<div class="ffl-di"><h2>${esc(titleOf(id))}</h2>${other && other !== titleOf(id) ? `<p class="ffl-orig">${esc(other)}</p>` : ''}<p class="ffl-mt">${esc(facts)}</p>${info?.score ? `<p class="ffl-mt">Bangumi ${esc(info.score.toFixed(1))}　<span>${esc(info.votes ? L(`${info.votes.toLocaleString()} 人评分`, `${info.votes.toLocaleString()} ratings`) : '')}</span></p>` : ''}
      <div class="ffl-row ffl-acts">${rec ? '<span class="ffl-status"></span>' : btn('track:doing', L('加入在看', 'Start watching'), 'plus', 'primary') + btn('track:wish', L('想看', 'Plan to watch'))}${btn('rate', rec?.r ? L(`我打 ${rec.r} 分`, `My rating ${rec.r}`) : L('打分', 'Rate'), 'star')}${rec ? `<button type="button" class="btn sm ghost" data-act="bell" aria-pressed="${core.bellOn(rec)}">${ic('bell', 14)}<span>${esc(core.bellOn(rec) ? L('更新提醒开', 'Reminders on') : L('提醒我更新', 'Remind me'))}</span></button>` : ''}${ib('menu', 'more', L('更多', 'More'))}</div></div></div>`,
    live: (el) => { const s = el.querySelector('.ffl-status'); return s ? control(s, { type: 'select', value: rec.s, label: L('状态', 'Status'), options: core.STATUS.map((v) => ({ value: v, label: ST()[v] })), onChange: (v) => edit(core.setStatus(showOf(id), v, Date.now())) }) : undefined },
  }
  const notice = info?.gone ? L('Bangumi 上找不到这部番了，下面是上次存下的资料。你的记录还在。', 'This show is no longer on Bangumi. Below is what was saved last time; your record is intact.')
    : err ? `${errText(err)}${info ? L('下面是上次存下的资料，进度照样能改。', ' Showing what was saved last time. You can still change your progress.') : rec ? L('暂时没有这部番的资料，进度照样能改。', ' No details for this show yet. You can still change your progress.') : ''}` : ''
  const at = epText(info, p)
  const say = !rec ? '' : rec.s === 'done' ? L('全部看完', 'All watched') : !p ? (left ? L(`还没开始看，已经播了 ${aired} 集`, `Not started, ${aired} aired`) : L('还没开始看', 'Not started'))
    : left ? L(`看到${at}，还有 ${left} 集没看`, `Watched up to ${at}, ${left} to go`) : next ? L(`看到${at}，下一集 ${dateText(next.day)}${dow(core.weekday(next.day))}播出`, `Watched up to ${at}. Next one airs ${dow(core.weekday(next.day))}, ${dateText(next.day)}`)
      : total && p >= total ? L(`看到${at}，已经是最后一集`, `Watched up to ${at}, the last one`) : L(`看到${at}`, `Watched up to ${at}`)
  const wait = !info?.list && state.busy.has(id) // 分集还在取，不知道哪些没播，先不让点；取不到就照样能点
  const canNext = !wait && rec && rec.s !== 'done' && (left > 0 || (left === null && (!total || p < total)))
  const prog = rec ? [{ k: 'prog', cls: 'ffl-pg', html: `<div><span>${esc(say)}</span>${total ? `<i class="ffl-tr"><i style="width:${Math.min(100, ((rec.s === 'done' ? total : p) / total) * 100)}%"></i></i>` : ''}</div>${canNext ? btn(`mark:${p + 1}`, L(`${epText(info, p + 1)}看完了`, `Watched ${epText(info, p + 1)}`), 'check') : rec.s === 'doing' && total && p >= total ? btn('finish', L('标成看过', 'Mark as watched'), 'check') : ''}` }] : []
  // 给拓展「片源」留的位置：类名和这几个属性是约定，别改名。没人往里插东西时不占地方。
  const nextEp = total ? Math.min(total, p + 1) : p + 1
  const src = { k: 'src', cls: 'ffl-src', attrs: { 'data-show-id': id, 'data-next-episode': nextEp, 'data-next-episode-label': core.epNo(info, nextEp), 'data-title': info?.n || rec?.n || '', 'data-original-title': info?.o || rec?.o || '' } }
  const n = Math.max(total, rec?.s === 'done' ? 0 : p), chunks = n > CHUNK + 20 ? Math.ceil(n / CHUNK) : 1, chunk = chunks > 1 ? Math.min(chunks - 1, state.chunk ?? Math.floor(Math.min(p, n - 1) / CHUNK)) : 0
  const player = emit('player', { show: id }) // 有拓展能播放这部番时，每集多一个播放键
  const rows = Array.from({ length: chunks > 1 ? Math.min(CHUNK, n - chunk * CHUNK) : n }, (_, i) => chunk * CHUNK + i + 1).map((i) => {
    const e = list[i - 1], done = i <= p, future = !done && (wait || (aired !== null && i > aired))
    const t = e ? (L(1, 0) ? e[3] || e[2] : e[2] || e[3]) : ''
    return `<div class="ffl-ep${done ? ' ffl-seen' : ''}${future ? ' ffl-fut' : ''}"><button type="button" class="ffl-ck" data-act="mark:${i}"${future ? ' disabled' : ''} aria-pressed="${done}" aria-label="${esc(L(`看到${epText(info, i)}`, `Watched up to ${epText(info, i)}`))}">${done ? ic('check', 13) : ''}</button><b>${esc(core.epNo(info, i))}</b><span>${esc(t || (future && !wait ? L('未播出', 'Not aired') : ''))}</span><small>${e?.[1] ? esc(e[1] === state.day ? L('今天', 'Today') : dateText(e[1])) : ''}</small>${player.play ? (future || player.has?.(i) === false ? '<i class="ffl-ibx"></i>' : ib(`play:${i}`, 'play', L(`播放${epText(info, i)}`, `Play ${epText(info, i)}`))) : ''}</div>`
  }).join('')
  const eps = n ? [{ k: 'eps', sig: `${chunks}${chunk}${L(1, 2)}`, html: `<div class="ffl-sh"><h3>${esc(L('分集', 'Episodes'))}</h3><span class="ffl-chunk"></span><span class="ffl-sp"></span><small>${esc(L('点圈标记看到哪一集', 'Tap a circle to mark progress'))}</small></div><div class="ffl-eps">${rows}</div>`,
    live: (el) => (chunks > 1 ? control(el.querySelector('.ffl-chunk'), { type: 'select', value: String(chunk), label: L('分集范围', 'Episode range'), options: Array.from({ length: chunks }, (_, i) => ({ value: String(i), label: `${i * CHUNK + 1}–${Math.min(n, (i + 1) * CHUNK)}` })), onChange: (v) => set({ chunk: Number(v) }) }) : undefined) }]
    : [{ k: 'eps', html: info?.list ? `<div class="ffl-sh"><h3>${esc(L('分集', 'Episodes'))}</h3></div><p class="ffl-mut">${esc(L('Bangumi 还没有这部番的分集。', 'Bangumi has no episodes for this show yet.'))}</p>` : '' }]
  return [head, ...blockedPart(), ...(notice ? [{ k: 'notice', html: bar(notice, btn('again', busy ? L('正在取…', 'Loading…') : L('重试', 'Retry'))) }] : []), ...prog, src, ...eps,
    ...(info?.sum ? [{ k: 'about', html: `<div class="ffl-sh"><h3>${esc(L('简介', 'About'))}</h3></div><p class="ffl-syn">${esc(info.sum)}</p>` }] : [])]
}

const trail = []
let navigation = 0, mainRoot = null, scrollToRestore = null, pageKey = 0
function backPart() {
  const prev = trail.at(-1)
  const name = prev?.page === 'detail' ? titleOf(prev.id) : prev?.page === 'catalog'
    ? (prev.cat.q.trim() ? L('搜索结果', 'Search results') : L('目录', 'Catalog')) : L('时间表', 'Schedule')
  return { k: 'back', cls: 'ffl-back', html: `<button type="button" class="btn sm ghost" data-act="back" aria-label="${esc(L(`返回${name}`, `Back to ${name}`))}"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg><span>${esc(name)}</span></button>` }
}
function switchPage({ scroll = 0, ...route }) {
  navigation++; pageKey++; scrollToRestore = scroll
  set({ noteTarget: null, noteJust: null, returnScope: null, ...route })
}
function visit(page, { id, cat, returning } = {}) {
  if (page === state.page && (page === 'detail' ? id === state.id : !cat || cat.q === state.cat.q)) return
  if (!returning) {
    const { page, id, chunk, openDays, cat } = state
    trail.push({ page, scroll: mainRoot?.scrollTop ?? scrollToRestore ?? 0,
      ...(page === 'catalog' ? { cat } : page === 'detail' ? { id, chunk } : { returnScope: scope(), openDays: new Set(openDays) }) })
    if (trail.length > 30) trail.shift()
  }
  switchPage({ page, ...(id ? { id, chunk: null } : {}), ...(cat ? { cat } : {}) })
}
function goBack() {
  // 返回只弹栈。即使从左栏再次打开同一个页面，也不会把刚离开的页面推回去。
  if (trail.length) switchPage(trail.pop())
  else if (state.page !== 'week') switchPage({ page: 'week' })
}
function openShow(id, returning = false) {
  if (returning) {
    const index = trail.findLastIndex((entry) => entry.page === 'detail' && entry.id === id)
    if (index >= 0) return switchPage(trail.splice(index)[0])
  }
  if (state.page === 'detail' && id === state.id) {
    if (!returning) { navigation++; set({ noteTarget: null, noteJust: null }) }
    return
  }
  opened.add(id); if (seen.has(id)) { cache[id] = seen.get(id); seen.delete(id) }
  visit('detail', { id, returning })
  refreshShow(id).catch(() => {})
}

// ── 动作 ───────────────────────────────────────────────────────────────────
async function mark(id, n) {
  const show = showOf(id), had = core.progress(state.doc && core.recOf(state.doc, id)), to = n === had ? n - 1 : n
  const r = await edit(core.mark(show, to, Date.now()))
  if (!r?.after) return
  progressToast(id, to, r)
}
function progressToast(id, to, r) {
  const before = r.before.shows[String(id)], after = r.after.shows[String(id)]
  keepCover(id)
  toast(to ? L(`看到${epText(infoOf(id), to)}`, `Watched up to ${epText(infoOf(id), to)}`) : L('记成还没开始看', 'Marked as not started'), {
    key: 'progress', undo: true, action: { label: L('撤销', 'Undo'), async run() { const u = await edit(core.undo(id, before, after)); if (u && !u.after) toast(L('这部番之后又改过，没有撤销。', 'This show changed again since, so nothing was undone.'), { key: 'progress' }) } },
  })
}
/** 拓展说的这一集存不存在：没有资料也没加过的番、超出总集数的都不记。 */
const hasEpisode = (id, n) => { const info = infoOf(id), rec = state.doc && core.recOf(state.doc, id); return !!(info || rec) && n <= (core.totalOf(info) || Math.max(core.airedOf(info, state.day) || 0, info?.list?.length || 0) || 3000) }
/** 看完了一集（拓展发来的）：只往前记，记过的、标成看过的不动。能撤销，办法和点圈一样。 */
async function finishEpisode(id, n) {
  const show = showOf(id), to = Math.min(n, core.totalOf(infoOf(id)) || n)
  const r = await edit((doc) => { const rec = core.recOf(doc, id); return rec && (rec.s === 'done' || core.progress(rec) >= to) ? null : core.mark(show, to, Date.now())(doc) })
  if (r?.after) progressToast(id, to, r)
}
/** 拓展要的一部番：名字、看到哪、有哪些集。 */
function describe(id) {
  const info = infoOf(id), rec = state.doc && core.recOf(state.doc, id)
  if (!info && !rec) return null
  const p = core.progress(rec), total = core.totalOf(info), aired = core.airedOf(info, state.day), count = Math.max(total, p, info?.list?.length || 0)
  return {
    id, name: titleOf(id), title: info?.n || rec?.n || info?.o || rec?.o || '', original: info?.o || rec?.o || '', listed: !!rec, watched: rec?.s === 'done' ? total || p : p, next: total ? Math.min(total, p + 1) : p + 1, total,
    episodes: Array.from({ length: count }, (_, i) => { const e = info?.list?.[i]; return { n: i + 1, label: String(core.epNo(info, i + 1)), title: e ? (L(1, 0) ? e[3] || e[2] : e[2] || e[3]) || '' : '', aired: !(aired !== null && i + 1 > aired) } }),
  }
}
async function removeShow(id) {
  const n = core.notesOf(state.doc, id).length, t = titleOf(id)
  const ok = await ctx.ui.confirm({ title: L(`把《${t}》移出列表？`, `Remove "${t}" from your list?`), body: L(`进度和评分${n ? `，还有 ${n} 条观看笔记` : ''}会一起删掉。`, `Its progress and rating${n ? ` and ${n} watch ${n === 1 ? 'note' : 'notes'}` : ''} go with it.`), ok: L('移出', 'Remove'), danger: true })
  if (!ok) return
  const r = await edit(core.remove(id))
  if (!r?.after) return
  const rec = r.before.shows[String(id)], notes = r.before.notes.filter((x) => core.isObj(x) && x.show === id)
  toast(L(`《${t}》移出了列表`, `Removed "${t}"`), { key: 'progress', undo: true, action: { label: L('撤销', 'Undo'), run: () => edit(core.restore(id, rec, notes)) } })
}
function rateMenu(el, id) {
  const r = core.recOf(state.doc || core.blank(), id)?.r
  const rows = Array.from({ length: 10 }, (_, i) => 10 - i).map((v) => ({ label: String(v), checked: r === v, run: () => edit(core.setRate(showOf(id), v, Date.now())) }))
  ctx.ui.contextMenu({ anchor: el, align: 'start' }, r ? [...rows, { separator: true }, { label: L('去掉评分', 'Clear rating'), run: () => edit(core.setRate(showOf(id), 0, Date.now())) }] : rows)
}
function moreMenu(el, id) {
  const t = titleOf(id), listed = state.doc && core.recOf(state.doc, id)
  ctx.ui.contextMenu({ anchor: el, align: 'end' }, [
    { label: L('观看笔记', 'Watch notes'), icon: 'notebook-pen', run: () => { navigation++; set({ noteTarget: null, noteJust: null }); openNotes() } },
    ...(ctx.tangu?.startChat ? [{ label: L('问 Tangu', 'Ask Tangu'), icon: 'bot', async run() { const r = await ctx.tangu.startChat({ prompt: L(`看看${APP.name}里《${t}》的进度和观看笔记，帮我整理一下。`, `Look at my progress and watch notes for "${t}" in ${APP.name} and sum them up.`) }); if (r && r.ok === false) toast(L('没能打开对话。', "The chat couldn't be opened."), { level: 'error' }) } }] : []),
    { label: L('在 Bangumi 打开', 'Open on Bangumi'), icon: 'external-link', run: () => window.open(`https://bgm.tv/subject/${id}`, '_blank', 'noopener') },
    { label: L('更新资料', 'Refresh details'), icon: 'refresh', run: () => refreshShow(id, true).catch((e) => toast(errText(e), { level: 'warning', key: 'error' })) },
    ...(listed ? [{ separator: true }, { label: L('移出列表', 'Remove from list'), icon: 'trash', danger: true, run: () => removeShow(id) }] : []),
  ])
}
function act(raw, el) {
  const [k, x] = raw.split(':'), id = state.id
  ;({
    back: goBack, open: () => openShow(Number(x)), day: () => { state.openDays.add(Number(x)); publish() }, more20: () => { if (state.cat.phase === 'ok' && state.cat.next < state.cat.total) findShows(true) },
    refresh: () => { refreshCal(true); refreshMine(true) }, again: () => refreshShow(id, true).catch(() => {}), reload: () => load(),
    remind: () => ctx.app.openSettings?.(`fplugin:${APP.id}`), import: () => importDialog(),
    play: () => emit('player', { show: id }).play?.(Number(x)),
    mark: () => mark(id, Number(x)), track: () => edit(core.setStatus(showOf(id), x, Date.now())).then((r) => { if (r?.after) { remember(infoOf(id) || showOf(id)); keepCover(id) } }),
    finish: () => edit(core.setStatus(showOf(id), 'done', Date.now())), bell: () => edit(core.setBell(showOf(id), !core.bellOn(core.recOf(state.doc, id)), Date.now())),
    rate: () => rateMenu(el, id), menu: () => moreMenu(el, id),
  })[k]?.()
}

// ── 观看笔记 ───────────────────────────────────────────────────────────────
const openNotes = () => ctx.openView('notes', { location: 'right' })
const pickers = new WeakMap()
const drafts = new Map(), edits = new Map() // 每部番没记下的草稿，右栏关了再开还在
function canJump(player, x) {
  const aired = core.airedOf(infoOf(x.show), state.day)
  return typeof player.seek === 'function' && idOf(x.ep) && hasEpisode(x.show, x.ep) && (aired === null || x.ep <= aired) && player.has?.(x.ep) !== false
}
function notesPage() {
  const id = noteTarget()
  if (!id) return [emptyPart('empty', { icon: 'notebook-pen', title: L('先打开一部番', 'Open a show first'), line: L('笔记跟着正在看的那部番走。', 'Notes follow the show you have open.') })]
  if (!state.doc) return blockedPart()
  const info = infoOf(id), rec = core.recOf(state.doc, id), all = core.notesOf(state.doc, id).sort((a, b) => (b.ep || 0) - (a.ep || 0) || core.byTime(b, a))
  const ep = drafts.get(id)?.ep ?? core.progress(rec), one = state.noteScope === 'ep', ls = one ? all.filter((x) => (x.ep || 0) === ep) : all
  const where = (n) => (n ? epText(info, n) : L('整部番', 'Whole show')), max = Math.min(5000, Math.max(ep, core.totalOf(info), core.progress(rec), ...all.map((x) => x.ep || 0)))
  const opts = [{ value: '0', label: where(0) }, ...Array.from({ length: max }, (_, i) => ({ value: String(max - i), label: where(max - i) }))]
  const player = emit('player', { show: id }), editing = edits.get(id)
  const prompt = player.now?.() ? L('记一笔，会带上当前时间', 'Add a note with the current time') : L('记一笔，时间点可以不填', 'Add a note. The time is optional.')
  const shotPart = (x) => {
    if (!x.p) return ''
    const src = shotUrl(x), alt = L(`${where(x.ep)} ${x.t || ''} 截图`, `Screenshot from ${where(x.ep)} ${x.t || ''}`)
    return src ? `<button type="button" class="ffl-shot" data-act="zoom" style="aspect-ratio:${x.p.w}/${x.p.h}"><img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async"></button>` : `<div class="ffl-shot-missing">${esc(L('截图不在这台电脑上', 'This screenshot is not on this computer'))}</div>`
  }
  const textPart = (x) => x.x ? `<span>${esc(x.x)}</span>` : x.p ? `<button type="button" class="ffl-note-placeholder" data-act="nedit:${esc(x.id)}">${esc(L('写点什么', 'Write something'))}</button>` : ''
  const timePart = (x) => x.t ? (canJump(player, x) ? `<button type="button" class="ffl-note-time" data-act="ntime:${esc(x.id)}">${esc(x.t)}</button>` : `<small class="ffl-tc">${esc(x.t)}</small>`) : ''
  const head = { k: 'head', cls: 'ffl-nh', sig: `${state.noteScope}${ep}`, html: `<div class="ffl-sh"><h3>${esc(titleOf(id))}</h3><span class="ffl-sp"></span>${all.length ? ib('tonote', 'notebook-text', L('整理成一篇笔记', 'Turn into a note')) : ''}</div><span></span>`,
    live: (el) => control(el.lastChild, { type: 'segmented', value: state.noteScope, label: L('范围', 'Range'), options: [{ value: 'show', label: L('全部', 'All') }, { value: 'ep', label: where(ep) }], onChange: (v) => set({ noteScope: v }) }) }
  const row = (x) => (editing && editing.id === x.id
    ? `<div class="ffl-note" data-note="${esc(x.id)}">${shotPart(x)}<div class="ffl-note-body ffl-edit"><div class="ffl-row"><input class="ffl-in ffl-time" data-in="etime" placeholder="00:00" aria-label="${esc(L('时间点', 'Time'))}"></div><textarea class="ffl-in" data-in="etext" rows="4" aria-label="${esc(L('笔记', 'Note'))}"></textarea><div class="ffl-row">${btn(`esave:${x.id}`, L('存下', 'Save'), '', 'primary')}${btn('ecancel', L('取消', 'Cancel'))}</div></div></div>`
    : `<div class="ffl-note" data-note="${esc(x.id)}">${shotPart(x)}<div class="ffl-note-body"><p>${one ? '' : `<small>${esc(where(x.ep))}</small>`}${timePart(x)}${textPart(x)}</p>${ib(`nmenu:${x.id}`, 'more', L('更多', 'More'))}</div></div>`)
  const input = { k: 'input', cls: 'ffl-new', sig: `${id}:${L(1, 2)}`, html: `<div class="ffl-row"><span class="ffl-pick"></span><input class="ffl-in ffl-time" data-in="time" placeholder="00:00" aria-label="${esc(L('时间点，可以不填', 'Time, optional'))}"></div><textarea class="ffl-in" data-in="note" rows="3" placeholder="${esc(prompt)}" aria-label="${esc(L('笔记', 'Note'))}"></textarea><div class="ffl-row"><span class="ffl-sp"></span>${btn('addnote', L('记下', 'Add'), '', 'primary')}</div>`,
    live(el) {
      const d = drafts.get(id)
      el.querySelector('[data-in=time]').value = d?.t || ''
      el.querySelector('[data-in=note]').value = d?.x || ''
      const picker = ctx.ui.mountControl(el.querySelector('.ffl-pick'), {
        type: 'select', value: String(ep), label: L('第几集', 'Episode'), options: opts,
        onChange: (v) => { drafts.set(id, { ...drafts.get(id), ep: Number(v), manualEp: true }); publish() },
      })
      pickers.set(el, { picker, ep, max })
      return () => picker.dispose()
    },
    sync(el) {
      const old = pickers.get(el)
      if (old.ep === ep && old.max === max) return
      old.picker.update({ value: String(ep), options: opts })
      old.ep = ep; old.max = max
    },
  }
  const rows = ls.map((x) => ({ k: `note:${x.id}`, cls: 'ffl-nl', html: row(x), live(el) {
    if (editing && editing.id === x.id) {
      el.querySelector('[data-in=etime]').value = editing.t
      el.querySelector('[data-in=etext]').value = editing.x
    }
  } }))
  if (!rows.length) rows.push({ k: 'empty', html: `<p class="ffl-mut">${esc(one ? L('这一集还没有笔记。', 'No notes for this episode yet.') : L('还没有笔记。', 'No notes yet.'))}</p>` })
  return [head, ...blockedPart(), ...rows, input]
}
function noteInput(root, field) {
  const id = noteTarget(), kind = field.dataset.in
  if (kind === 'etime' || kind === 'etext') {
    edits.set(id, { ...edits.get(id), [kind === 'etime' ? 't' : 'x']: field.value })
    return
  }
  if (kind !== 'note' && kind !== 'time') return
  const time = root.querySelector('[data-in=time]'), x = root.querySelector('[data-in=note]').value
  const old = drafts.get(id), d = { ep: core.progress(core.recOf(state.doc, id)), ...old, x, t: time.value }
  if (kind === 'time') d.manualTime = !!d.t
  if (kind === 'note' && x && !old?.x) {
    const now = emit('player', { show: id }).now?.()
    if (idOf(now?.episode) && Number.isFinite(now.seconds) && now.seconds >= 0) {
      if (!d.manualTime) d.t = time.value = core.clockAt(now.seconds)
      if (!d.manualEp) d.ep = now.episode
    }
  }
  if (!x && !d.manualTime) { time.value = ''; drafts.delete(id) }
  else drafts.set(id, d)
  if (d.ep !== old?.ep || !x) publish()
}
const badTime = () => toast(L('时间写成 13:25 或 1:02:03。', 'Write the time as 13:25 or 1:02:03.'), { level: 'warning', key: 'error' })
async function addNote(root) {
  const id = noteTarget(), time = root.querySelector('[data-in=time]'), text = root.querySelector('[data-in=note]'), x = text.value.trim(), t = core.clock(time.value)
  if (!x) return text.focus()
  if (t === null) return badTime()
  const rec = core.recOf(state.doc, id), show = showOf(id), sent = drafts.get(id), ep = sent?.ep ?? core.progress(rec)
  const note = { id: crypto.randomUUID(), show: id, ep, t, x, at: Date.now() }
  // 没加进列表的番也能记；顺手加成「在看」，免得笔记没有番可挂
  const r = await edit((doc) => core.addNote(note)(core.recOf(doc, id) ? doc : core.setStatus(show, 'doing', Date.now())(doc)))
  if (!r?.after) return // 没存上：字留在框里
  if (drafts.get(id) === sent) {
    drafts.delete(id)
    if (id === noteTarget() && root.isConnected) { root.querySelector('[data-in=note]').value = ''; root.querySelector('[data-in=time]').value = '' }
    publish()
  }
}
async function noteAct(raw, el, root) {
  const [k, x] = raw.split(':')
  if (k === 'addnote') return addNote(root)
  if (k === 'tonote') return toVault(noteTarget())
  if (k === 'zoom') {
    const img = el.querySelector('img')
    return ctx.ui.openDialog({ title: img.alt, width: 'md', mount(box) {
      const large = img.cloneNode(); large.loading = 'eager'
      large.style.cssText = 'display:block;width:100%;max-height:70vh;object-fit:contain'
      box.appendChild(large)
    } })
  }
  const id = noteTarget(), startEdit = () => {
    const n = core.notesOf(state.doc, id).find((n) => n.id === x)
    if (!n) return
    edits.set(id, { id: x, t: n.t || '', x: n.x }); publish()
    queueMicrotask(() => root.querySelector('[data-in=etext]')?.focus())
  }
  if (k === 'nedit') return startEdit()
  if (k === 'ntime') {
    const note = core.notesOf(state.doc, id).find((n) => n.id === x), seconds = note?.t?.split(':').reduce((n, v) => n * 60 + Number(v), 0)
    const player = emit('player', { show: id })
    if (note && Number.isFinite(seconds) && canJump(player, note)) player.seek(note.ep, seconds)
    return
  }
  if (k === 'ecancel') { edits.delete(id); return publish() }
  if (k === 'reload') return load()
  if (k === 'esave') {
    const box = el.closest('[data-note]'), text = box.querySelector('[data-in=etext]').value.trim(), t = core.clock(box.querySelector('[data-in=etime]').value)
    if (t === null) return badTime()
    const old = state.doc?.notes.find((n) => core.isObj(n) && n.id === x)
    if (!text && !old?.p) return box.querySelector('[data-in=etext]').focus()
    const sent = edits.get(id)
    if (await edit(core.editNote(x, { t, x: text })) && edits.get(id) === sent) { edits.delete(id); publish() }
    return
  }
  if (k === 'nmenu') ctx.ui.contextMenu({ anchor: el, align: 'end' }, [
    { label: L('编辑', 'Edit'), icon: 'edit', run: startEdit },
    { label: L('删除', 'Delete'), icon: 'trash', danger: true, async run() {
      const r = await edit(core.dropNote(x)), old = r?.before?.notes.find((n) => core.isObj(n) && n.id === x)
      if (r?.after && old) toast(L('删掉了一条笔记', 'Note deleted'), { key: 'note', undo: true, action: { label: L('撤销', 'Undo'), run: () => edit(core.addNote(old)) } })
    } },
  ])
}
const openNote = (path) => (ctx.app.openNote ? ctx.app.openNote(path) : ctx.app.openFile(path))
const encodeDest = (path) => path.replace(/[ %#|()<>]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
async function toVault(id) {
  const app = ctx.app, root = app.vaultRoot?.()
  if (!root || !app.workFolder) return toast(L('先打开一个智库，笔记要存在里面。', 'Open a vault first. The note is saved there.'), { level: 'warning' })
  const folder = app.workFolder(), base = core.fileName(titleOf(id)), info = infoOf(id), notes = core.notesOf(state.doc, id)
  const pictures = notes.filter((x) => x.p), images = new Map(), dirs = new Set()
  const canWrite = app.writeBytes && app.vaultKind !== 'online' && !root.startsWith('cloud://')
  const checkRoot = () => { if (app.vaultRoot() !== root) throw core.fail('vault-changed') }
  const exists = async (path) => {
    const found = app.stat ? !!(await app.stat(path)) : (await app.readFile(path)) !== null
    checkRoot()
    return found
  }
  const warn = (text) => {
    try { toast(text, { level: 'warning', key: 'vault' }) } catch { /* 提示不影响创建结果 */ }
  }
  const location = () => dirs.size ? L(` 请到智库 ${root} 的 ${[...dirs].join('、')} 查看已写出的截图。`, ` Check ${[...dirs].join(', ')} in vault ${root} for saved screenshots.`) : ''
  const open = async (path) => {
    try { checkRoot(); await openNote(path) } catch { warn(L(`请在智库 ${root} 中打开 ${path}。`, `Open ${path} in vault ${root}.`)) }
  }
  async function create(path, body) {
    if (!app.writeFileScoped && await exists(path)) return false
    checkRoot()
    try {
      if (app.writeFileScoped) return await app.writeFileScoped(path, body, root, { create: true })
      await app.writeFile(path, body)
      return true
    } catch { return null }
  }
  async function writeImages(name) {
    if (!images.size) return ''
    const label = `${name} ${L('截图', 'images')}`
    let dir = label, i = 1
    while (await exists(`${folder}/${dir}`)) dir = `${label} ${++i}`
    for (const [id, bytes] of images) {
      const path = `${folder}/${dir}/${id}.jpg`
      if (await exists(path)) throw core.fail('image-exists')
      // writeBytes 不能绑定智库根或独占新建。核对到宿主实际写入之间仍可能换库或出现同名文件。
      dirs.add(`${folder}/${dir}`)
      checkRoot()
      if (app.commitBytes) {
        const result = await app.commitBytes(path, bytes, { expected: null, root })
        if (!result.ok) throw core.fail('image-write')
      } else await app.writeBytes(path, bytes)
      checkRoot()
    }
    return dir
  }
  async function save(start) {
    checkRoot()
    if (start === 1 && canWrite) {
      for (const x of pictures) {
        if (!validShot(x)) continue
        try {
          const bytes = await store.readBytes(shotPath(x.id))
          if (bytes?.byteLength) images.set(x.id, bytes)
        } catch { /* 缺图时仍保留这条笔记的文字和时间 */ }
      }
      checkRoot()
    }
    for (let i = start; ; i++) {
      const name = i === 1 ? base : `${base} ${i}`, path = `${folder}/${name}.md`
      if (await exists(path)) {
        if (i !== 1) continue
        ctx.ui.openDialog({
          title: L(`已经有一篇《${base}》了`, `"${base}" already exists`),
          body: L('原来的笔记会保留。', 'Your existing note will stay unchanged.'),
          actions: [{ label: L('取消', 'Cancel') }, { label: L('打开原来那篇', 'Open existing'), run: () => open(path) },
            { label: L('另存一篇', 'Save a new one'), run: () => run(2) }],
        })
        return
      }
      const dir = await writeImages(name)
      const body = core.noteBody(notes, info, { zh: L(true, false), ep: (n) => L(`第 ${n} 集`, `Episode ${n}`), whole: L('整部番', 'Whole show') },
        (x) => images.has(x.id) && encodeDest(`${dir}/${x.id}.jpg`))
      const created = await create(path, body)
      if (created === false) {
        checkRoot()
        if (await exists(path)) continue
        throw core.fail('create-failed')
      }
      if (created !== true) return { unknown: path }
      if (dir) dirs.delete(`${folder}/${dir}`)
      return { path }
    }
  }
  async function run(start) {
    let result
    try {
      result = await navigator.locks.request(`${APP.id}:export`, () => save(start))
    } catch (e) {
      const why = e.code === 'vault-changed' ? L('智库已切换。', 'The vault changed. ') : ''
      return warn(why + L('笔记没有写成。', 'The note could not be written.') + location())
    }
    if (!result) return
    if (result.unknown) return warn(L(`无法确认是否写成，请检查智库 ${root} 中的 ${result.unknown}。`, `Could not confirm the save. Check ${result.unknown} in vault ${root}.`) + location())
    await open(result.path)
    const missing = pictures.length - images.size
    if (!canWrite && pictures.length) warn(L('笔记写好了，这个智库不支持放入截图，只写了文字。', 'Only text was saved. This vault does not support screenshots.'))
    else if (missing) warn(L(`笔记写好了，但少了 ${missing} 张截图。`, `Note saved, but ${missing === 1 ? '1 screenshot was' : `${missing} screenshots were`} missing.`) + location())
    else if (dirs.size) warn(L('笔记写好了。', 'Note saved.') + location())
  }
  return run(1)
}

// ── 从 Bangumi 导入 ────────────────────────────────────────────────────────
function importDialog(preset = '') {
  const stop = new AbortController()
  let input, note, dialog, busy = false
  const say = (text, bad) => { if (note) { note.textContent = text; note.classList.toggle('ffl-bad', !!bad) } }
  const cancel = { label: L('取消', 'Cancel') }
  const start = { label: L('读取', 'Read'), primary: true, run() { go(); return false } }
  async function go() {
    const user = core.userName(input.value)
    if (busy) return
    if (!user) return say(L('先填 Bangumi 用户名。', 'Enter a Bangumi username first.'), true)
    busy = true; input.disabled = true; dialog.update({ actions: [cancel] }); say(L('正在读…', 'Reading…'))
    try {
      const { items, total, odd } = await api.collections(user, (got, all) => say(L(`读到 ${got} / ${all} 部`, `Read ${got} of ${all}`)), stop.signal)
      if (stop.signal.aborted) return
      if (!items.length) { reset(); return say(L('这个账号没有公开的动画收藏。', 'This account has no public anime collection.'), true) }
      if (!state.doc) { reset(); return say(errText({ code: state.blocked || 'read-failed' }), true) }
      const { fresh, kept } = core.importPlan(state.doc, items), missing = total - items.length
      say([L(`读完了，共 ${items.length} 部。新加 ${fresh.length} 部，${kept} 部已经在你的列表里，不会改动。`, `Done: ${items.length} shows. ${fresh.length} will be added; ${kept} already on your list stay as they are.`),
        missing > 0 ? L(`另有 ${missing} 部${odd ? '认不出来' : '没有返回'}，跳过了。`, `${missing} more ${odd ? "couldn't be read" : "weren't returned"} and are skipped.`) : ''].filter(Boolean).join(L('', ' ')))
      dialog.update({ actions: fresh.length ? [cancel, { label: L(`加入 ${fresh.length} 部`, `Add ${fresh.length}`), primary: true, run: () => write(items) }] : [{ label: L('好', 'OK'), primary: true }] })
    } catch (e) {
      if (stop.signal.aborted) return
      reset()
      say(e.code === 'gone' && !e.got ? L(`找不到用户「${user}」。用户名是个人主页网址里 /user/ 后面那一段。`, `No user "${user}". The username is the part after /user/ in the profile address.`)
        : `${errText(e)}${L(`${e.got ? `读到第 ${e.got} 部时断的，` : ''}什么都没有写进列表。`, `${e.got ? ` It stopped after ${e.got}.` : ''} Nothing was added to your list.`)}`, true)
    }
  }
  function reset() { busy = false; input.disabled = false; dialog.update({ actions: [cancel, start] }) }
  /** 一次写完。写之前重新看一遍谁已经在列表里。 */
  async function write(items) {
    try {
      const r = await change(core.importMerge(items, Date.now()))
      for (const { show } of items) if (!infoOf(show.id)?.at) remember(show)
      const n = r ? Object.keys(r.after.shows).length - Object.keys(r.before.shows).length : 0
      toast(L(`加入了 ${n} 部，${items.length - n} 部原来就有，没有改动`, `Added ${n}. ${items.length - n} already on your list were left as they were.`), { level: 'success', key: 'import' })
      refreshMine()
    } catch (e) { say(errText(e), true); reset(); return false }
  }
  dialog = ctx.ui.openDialog({
    title: L('从 Bangumi 导入', 'Import from Bangumi'), body: L('只读你公开的动画收藏，不用登录。已经在列表里的番不会改动。', 'Reads your public anime collection. No sign-in. Shows already on your list are left alone.'),
    mount(el) {
      el.innerHTML = `<div class="ffl-dlg"><input class="ffl-in" autocomplete="off" spellcheck="false" placeholder="${esc(L('用户名，或个人主页网址', 'Username or profile address'))}" aria-label="${esc(L('Bangumi 用户名', 'Bangumi username'))}"><p class="ffl-mut" role="status"></p></div>`
      input = el.querySelector('input'); note = el.querySelector('p'); input.value = preset
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); go() } })
      setTimeout(() => { if (stop.signal.aborted || off.signal.aborted) return; if (preset) go(); else input.focus() }, 50)
    },
    actions: [cancel, start], onClose: () => stop.abort(),
  })
}

const CSS_TEXT = `
.ffl{box-sizing:border-box;height:100%;overflow:auto;padding:10px 20px 28px;color:var(--text);font:400 var(--ui-font-body)/1.5 var(--font-ui);container:ffl/inline-size}
.ffl *{box-sizing:border-box}.ffl h2,.ffl h3,.ffl p{margin:0;font-weight:inherit}.ffl button{font:inherit}
.ffl small,.ffl-mut{font-size:var(--ui-font-meta);color:var(--text-muted)}.ffl-sp{flex:1}.ffl-ic,.ffl-ic svg{flex:none;display:inline-block;vertical-align:-2px}.ffl-ic{display:inline-flex}
.ffl-card,.ffl-line,.ffl-ib,.ffl-ck{border:0;background:none;padding:0;color:inherit;cursor:pointer;text-align:left}
.ffl :focus-visible{outline:var(--focus-ring) solid var(--accent-ink);outline-offset:1px}
.ffl-ib{display:grid;place-items:center;width:28px;height:28px;border-radius:var(--radius-sm);color:var(--text-muted);flex:none}.ffl-ib:hover{background:var(--overlay-medium)}
.ffl-head{display:flex;align-items:center;gap:10px;min-height:32px;margin-bottom:14px}.ffl-head>b{font-weight:600;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.ffl-head>:not(b){flex-shrink:0}.ffl-head>.ffl-sp{flex-shrink:1}
.ffl-bar{display:flex;align-items:center;gap:10px;padding:6px 6px 6px 12px;min-height:40px;border-radius:var(--radius-md);background:var(--overlay-light);margin-bottom:12px;color:var(--text-muted)}.ffl-bar>span{flex:1}
.ffl .btn{white-space:nowrap;flex:none}
.ffl-back .btn{max-width:100%}.ffl-back span{overflow:hidden;text-overflow:ellipsis}.ffl-back svg{flex:none}
.ffl-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px}
.ffl-col{padding:8px 7px 12px;border-radius:var(--radius-md);min-height:340px;min-width:0}.ffl-on{background:var(--overlay-light)}
.ffl-day{display:flex;align-items:baseline;gap:6px;margin-bottom:8px;color:var(--text-muted);font-size:var(--ui-font-meta)}.ffl-day b{font-size:var(--ui-font-heading);color:var(--text);font-weight:600}
.ffl-cv{display:grid;place-items:center;width:100%;aspect-ratio:5/7;border-radius:var(--radius-sm);background:var(--overlay-light);color:var(--text-faint);overflow:hidden}.ffl-cv img{width:100%;height:100%;object-fit:cover;display:block}
.ffl-card{position:relative;display:block;width:100%;min-width:0;align-self:start}.ffl-items .ffl-card{margin-bottom:14px}
.ffl-card>b{display:block;margin-top:7px;font-weight:600;line-height:1.35;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ffl-card>small{display:flex;align-items:center;gap:3px;white-space:nowrap}
.ffl-card:hover .ffl-cv img{filter:brightness(.96)}
.ffl-due{color:var(--text);font-weight:600}.ffl-due::before{content:"";display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--accent-ink);margin-right:6px;vertical-align:1px}
.ffl-line{display:block;width:100%;padding:4px 0;font-size:var(--ui-font-meta);color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ffl-line:hover{color:var(--text)}.ffl-faint{color:var(--text-faint)}
.ffl-card em{position:absolute;left:8px;top:8px;padding:1px 8px;border-radius:var(--radius-pill);background:var(--bg-card);font-style:normal;font-size:var(--ui-font-caption)}
.ffl-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(142px,1fr));gap:20px 16px}.ffl-more{display:grid;justify-items:center;gap:8px;padding:24px 0 8px}
.ffl-gap{display:none}.ffl-find,.ffl-tools{display:inline-flex;align-items:center;gap:10px;min-height:32px;margin-bottom:14px;vertical-align:top}.ffl-find{width:290px;padding-right:10px}.ffl-tools{width:calc(100% - 290px)}
.ffl-search{display:flex;align-items:center;gap:8px;height:32px;width:100%;padding:0 12px;border-radius:var(--radius-sm);background:var(--overlay-light);color:var(--text-muted)}
.ffl-search input{flex:1;min-width:0;border:0;background:none;outline:0;color:var(--text);font:inherit;padding:0}.ffl-search:focus-within{outline:var(--focus-ring) solid var(--accent-ink)}.ffl ::placeholder{color:var(--text-faint)}
.ffl-sk{display:block;border-radius:var(--radius-sm);background:var(--overlay-light);animation:ffl-sk 1.6s ease-in-out infinite}.ffl-skc{width:100%;aspect-ratio:5/7}.ffl-skt{height:12px;width:70%;margin-top:9px}
@keyframes ffl-sk{50%{opacity:.45}}@media (prefers-reduced-motion:reduce){.ffl-sk{animation:none}}
.ffl-empty>div{min-height:60vh;display:grid}
.ffl-main:has(.ffl-dh)>div{max-width:860px;margin-left:auto;margin-right:auto}
.ffl-dh{display:flex;gap:24px;padding-top:14px}.ffl-big{width:150px;height:210px;flex:none;border-radius:var(--radius-md)}.ffl-di{min-width:0;flex:1}
.ffl h2{font-size:var(--ui-font-display);line-height:1.3;font-weight:650;overflow-wrap:anywhere}.ffl h3{font-size:var(--ui-font-heading);font-weight:600}
.ffl-orig{color:var(--text-muted);margin:2px 0 0;overflow-wrap:anywhere}.ffl-mt{line-height:1.8}.ffl-orig+.ffl-mt{margin-top:14px}.ffl-mt span{color:var(--text-muted)}
.ffl-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.ffl-acts{margin-top:20px}.ffl-dh+.ffl-bar{margin-top:16px}
.ffl-pg{display:flex;align-items:center;gap:20px;padding-top:22px;min-height:52px}.ffl-pg>div{flex:1;min-width:0}.ffl-tr{display:block;height:4px;border-radius:2px;background:var(--overlay-medium);margin-top:8px;overflow:hidden}.ffl-tr i{display:block;height:100%;border-radius:2px;background:var(--accent-ink)}
.ffl-src:not(:empty){padding-top:26px}
.ffl-sh{display:flex;align-items:center;gap:8px;min-height:28px;margin:26px 0 6px}.ffl-nh .ffl-sh{margin-top:0}.ffl-sh h3{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ffl-eps{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 28px}.ffl-ep{display:flex;align-items:center;gap:10px;height:36px;min-width:0}.ffl-ep>b{min-width:18px;font-weight:600;font-variant-numeric:tabular-nums}.ffl-ep>span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ffl-ep small{white-space:nowrap}.ffl-ibx{width:28px;flex:none}
.ffl-ck{position:relative;display:grid;place-items:center;width:18px;height:18px;border-radius:50%;box-shadow:inset 0 0 0 1.5px var(--text-faint);flex:none}.ffl-ck::before{content:"";position:absolute;inset:-9px}.ffl-ck:hover{background:var(--overlay-light)}.ffl-ck:disabled{opacity:.35;cursor:default}
.ffl-seen .ffl-ck{background:var(--overlay-medium);box-shadow:none;color:var(--text-muted)}.ffl-seen>span,.ffl-seen>b,.ffl-fut>span,.ffl-fut>b{color:var(--text-muted);font-weight:400}
.ffl-syn{line-height:var(--reading-line-height, 1.75);max-width:640px;white-space:pre-line;overflow-wrap:anywhere}
.ffl-notes{padding:12px 14px;display:flex;flex-direction:column;gap:12px}.ffl-nh{display:grid;gap:8px;justify-items:start}.ffl-nh .ffl-sh{width:100%;margin-bottom:0}.ffl-nl{scroll-margin-bottom:180px}.ffl-edit{flex-direction:column}
.ffl-note{display:flex;align-items:flex-start;gap:6px;flex-wrap:wrap}.ffl-note-body{display:flex;align-items:flex-start;gap:6px;width:100%}.ffl-note-body>p{flex:1;min-width:0;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}.ffl-note small{margin-right:8px;white-space:nowrap}.ffl-note-time,.ffl-note-placeholder{border:0;background:none;padding:0;font:inherit;color:inherit;cursor:pointer;text-align:left}.ffl-note .ffl-tc,.ffl-note .ffl-note-time{margin-right:8px;color:var(--accent-ink);font-variant-numeric:tabular-nums}.ffl-note .ffl-note-time{color:var(--signal)}.ffl-note .ffl-note-placeholder{color:var(--text-muted)}.ffl-note-time:hover,.ffl-note-placeholder:hover{text-decoration:underline}.ffl-shot{width:100%;border:0;padding:0;cursor:zoom-in;overflow:hidden;border-radius:var(--radius-sm);background:var(--overlay-light)}.ffl-shot img{display:block;width:100%;height:auto}.ffl-shot-missing{width:100%;padding:22px 10px;border-radius:var(--radius-sm);background:var(--overlay-light);color:var(--text-muted);text-align:center;font-size:var(--ui-font-meta)}
.ffl-new{margin-top:auto;position:sticky;bottom:0;display:grid;gap:8px;padding-top:8px;background:var(--bg)}
.ffl-in{width:100%;min-width:0;border:0;border-radius:var(--radius-sm);background:var(--overlay-light);color:var(--text);font:inherit;padding:7px 10px;resize:vertical}.ffl-in:focus{outline:var(--focus-ring) solid var(--accent-ink)}.ffl-time{width:84px;font-variant-numeric:tabular-nums}
.ffl-dlg{display:grid;gap:8px;padding:2px 0}.ffl-dlg p{margin:0;min-height:1.5em}.ffl-dlg .ffl-in::placeholder{color:var(--text-faint)}.ffl-dlg .ffl-mut{font-size:var(--ui-font-meta);color:var(--text-muted)}.ffl-dlg .ffl-bad{color:var(--danger)}
@container ffl (max-width:640px){
.ffl-week{display:block}.ffl-week>div:not(.ffl-col){display:none}.ffl-col{min-height:0;display:grid;grid-template-columns:48px minmax(0,1fr);gap:0 10px;padding:10px 6px}.ffl-day{display:grid;align-content:start;gap:0;margin:0}
.ffl-items .ffl-card{display:grid;grid-template-columns:40px minmax(0,1fr);gap:0 12px;margin-bottom:8px;align-items:center}.ffl-items .ffl-cv{grid-row:1/3}.ffl-items .ffl-card>b{margin:0;align-self:end}.ffl-items .ffl-card>small{align-self:start}
.ffl-find,.ffl-tools{display:flex;width:100%;padding:0}.ffl-find{margin-bottom:8px}.ffl-tools{flex-wrap:wrap}.ffl-grid{grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:14px 10px}
.ffl-dh{gap:16px}.ffl-big{width:104px;height:146px}.ffl-acts{margin-top:12px}.ffl-eps{grid-template-columns:minmax(0,1fr)}.ffl-ep{height:44px}.ffl-pg{flex-wrap:wrap;gap:12px}.ffl-pg>div{flex:1 0 100%}}
@container ffl (max-width:340px){.ffl-dh{gap:12px}.ffl-big{width:84px;height:118px}}
`

// ── 装上 ───────────────────────────────────────────────────────────────────
function mountPage(kind, el, draw, onAct) {
  const root = document.createElement('div'); root.className = `ffl ffl-${kind}`; el.appendChild(root)
  // 封面、选集和拓展可能稍后才撑高页面。高度不足时不先滚到半路。
  let retry, restoringPage, deadline
  function abandon() {
    clearTimeout(retry)
    if (restoringPage === pageKey) scrollToRestore = null
  }
  function restore() {
    clearTimeout(retry)
    if (scrollToRestore === null) return
    if (restoringPage !== pageKey) { restoringPage = pageKey; deadline = Date.now() + 3000 }
    if (root.scrollTop || Date.now() >= deadline || off.signal.aborted) return abandon()
    if (root.scrollHeight - root.clientHeight >= scrollToRestore) {
      root.scrollTop = scrollToRestore
      return abandon()
    }
    retry = setTimeout(() => { if (restoringPage === pageKey) restore() }, 60)
  }
  if (kind === 'main') {
    root.addEventListener('scroll', () => { if (root.scrollTop) abandon() })
    root.addEventListener('wheel', abandon, { passive: true })
    root.addEventListener('touchmove', abandon, { passive: true })
  }
  const p = pane(root), paint = () => {
    try {
      p.draw(...draw())
      if (kind === 'main') restore()
      if (kind === 'notes' && state.noteJust) {
        const row = root.querySelector(`[data-note="${state.noteJust}"]`)?.parentElement
        if (row) {
          state.noteJust = null
          row.dataset.motion = 'enter'
          row.scrollIntoView({ block: 'nearest' })
          setTimeout(() => { delete row.dataset.motion }, 300)
        }
      }
    } catch (e) { console.error(`[${APP.id}]`, e) }
  }
  root.addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (b && root.contains(b) && !b.disabled) onAct(b.dataset.act, b, root) })
  // 封面打不开就退回占位图
  root.addEventListener('error', (e) => {
    if (e.target.tagName !== 'IMG') return
    if (e.target.closest('.ffl-cv')) { const svg = ctx.ui?.icon?.('video', { size: 22 }); svg ? e.target.replaceWith(svg) : e.target.remove() }
    else if (e.target.closest('.ffl-shot')) e.target.closest('.ffl-shot').outerHTML = `<div class="ffl-shot-missing">${esc(L('截图不在这台电脑上', 'This screenshot is not on this computer'))}</div>`
  }, true)
  subs.add(paint); paint()
  return { root, off: () => { clearTimeout(retry); subs.delete(paint); p.dispose(); root.remove() } }
}
ctx.addStyle?.(CSS_TEXT)
ctx.registerView({
  id: 'main', title: APP.name, icon: 'video', singleton: true, workspaceSource: 'list',
  mount(el) {
    wake()
    const v = mountPage('main', el, () => [pageKey, state.page === 'detail' ? detailPage() :
      [...(trail.length ? [backPart()] : []), ...(state.page === 'catalog' ? catalogPage() : weekPage())]], act)
    mainRoot = v.root
    const typed = (e) => {
      if (e.target.dataset.in !== 'q' || e.isComposing || e.target.value === state.cat.q) return
      const c = reviseCatalog({ q: e.target.value, items: [], next: 0, total: 0, phase: 'load', err: null })
      publish()
      c.typing = setTimeout(() => { c.typing = null; findShows(false, c) }, 450)
    }
    for (const type of ['mousedown', 'mouseup', 'auxclick']) v.root.addEventListener(type, (e) => {
      if (e.button !== 3) return
      e.preventDefault(); e.stopPropagation()
      if (type === 'mousedown') goBack()
    }, true)
    v.root.addEventListener('input', typed); v.root.addEventListener('compositionend', typed)
    return () => { if (mainRoot === v.root) mainRoot = null; v.off() }
  },
})
ctx.registerView({
  id: 'notes', title: { zh: '观看笔记', en: 'Watch notes' }, icon: 'notebook-pen', singleton: true,
  mount(el) {
    const v = mountPage('notes', el, () => [`notes:${noteTarget()}`, notesPage()], noteAct)
    v.root.addEventListener('input', (e) => noteInput(v.root, e.target))
    v.root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && ['note', 'time'].includes(e.target.dataset.in)) { e.preventDefault(); addNote(v.root) } })
    return v.off
  },
})
// 宿主每次重画都同步取列表。只有换词或点重试才排一次请求。
const sidebar = { q: '', cache: new Map(), error: null, timer: null, stop: null }
function searchSidebar(q, retry = false) {
  if (q === sidebar.q && !retry) return
  clearTimeout(sidebar.timer); sidebar.stop?.abort()
  sidebar.q = q; sidebar.error = null
  if (!q || sidebar.cache.has(q) || off.signal.aborted) return
  const stop = sidebar.stop = new AbortController()
  sidebar.timer = setTimeout(async () => {
    try {
      const result = await api.search({ q }, stop.signal)
      if (stop.signal.aborted) return
      sidebar.cache.set(q, result)
      if (sidebar.cache.size > 24) sidebar.cache.delete(sidebar.cache.keys().next().value)
    } catch (e) {
      if (stop.signal.aborted) return
      sidebar.error = e
    }
    publish()
  }, retry ? 0 : 400)
}
// 左栏缓存的搜索摘要可能早于详情页，只补空字段。
function fillSummary(show) {
  const old = infoOf(show.id)
  if (!old) return remember(show)
  const missing = Object.entries(show).filter(([k, v]) => !old[k] && v)
  if (missing.length) remember({ id: show.id, ...Object.fromEntries(missing) })
}
function appendResults(rows, q) {
  const group = L('全部番剧', 'All shows'), result = sidebar.cache.get(q)
  const have = new Set(rows.map((r) => r.key)), before = rows.length
  if (result) {
    for (const s of result.shows) {
      const key = String(s.id)
      if (have.has(key)) continue
      have.add(key)
      rows.push({ key, title: titleOf(s.id, s), icon: 'video', group })
      if (rows.length - before === 8) break
    }
    if (!rows.length) rows.push({ key: 'empty', group, icon: 'search', title: L('没有找到，换个译名或原名试试', 'No matches. Try another title or the original name.') })
  } else if (sidebar.error) {
    rows.push({ key: 'retry', group, icon: 'refresh', title: sidebar.error.code === 'limited' ? L('请求太多，稍后再搜', 'Too many requests. Try later.') : errText(sidebar.error), subtitle: L('点这里重试', 'Click to retry') })
  } else rows.push({ key: 'loading', group, icon: 'search', title: L('正在搜…', 'Searching…') })
  rows.push({ key: 'all', group, icon: 'layout-grid', title: L('在目录里看全部结果', 'See all results in the catalog') })
}
ctx.registerListSource?.({
  id: 'list', title: APP.name, search: true,
  subscribe(cb) { wake(); subs.add(cb); return () => subs.delete(cb) },
  activeKey: () => (state.page === 'detail' ? String(state.id) : state.page),
  open({ key }) {
    const { q, cache } = sidebar, result = cache.get(q)
    if (key === 'retry' && sidebar.error) { searchSidebar(q, true); publish(); return }
    if (key === 'week' || key === 'catalog') visit(key)
    else if (key === 'all' && q) {
      const same = state.page === 'catalog' && state.cat.q === q
      if (!same || state.cat.err || !state.cat.items.length) {
        const reset = { q, items: [], total: 0, next: 0, phase: 'idle', err: null, stop: null, typing: null }
        const cat = same ? reviseCatalog(reset) : { ...state.cat, ...reset }
        if (result) showResults(cat, result, true)
        if (!same) visit('catalog', { cat })
        else if (!result) findShows(false, cat)
        else publish()
      }
    } else {
      const id = Number(key)
      if (!Number.isSafeInteger(id) || id <= 0) return
      const show = result?.shows.find((s) => s.id === id)
      if (show) fillSummary(show)
      openShow(id)
    }
    ctx.openView('main')
  },
  items(f) {
    const word = (f?.query || '').trim(), q = word.toLowerCase(), st = ST(), rows = q ? [] : [{ key: 'week', title: L('时间表', 'Schedule'), icon: 'calendar-days' }, { key: 'catalog', title: L('目录', 'Catalog'), icon: 'layout-grid' }]
    if (f) searchSidebar(word) // 手机还会无参数取一次全表来判断布局
    const matches = new Set(sidebar.cache.get(word)?.shows.map((s) => s.id))
    const recs = (state.doc ? core.listed(state.doc) : []).map((r) => ({ ...r, left: core.leftOf(r, infoOf(r.id), state.day) || 0 })).filter((r) => !q || matches.has(r.id) || [r.n, r.o, infoOf(r.id)?.n].some((x) => String(x || '').toLowerCase().includes(q)))
    for (const s of core.STATUS) {
      const own = recs.filter((r) => r.s === s).sort((a, b) => (s === 'doing' ? b.left - a.left : 0) || (b.up || 0) - (a.up || 0))
      // 宿主会给每一行都取图，导入几百部时只给前 60 行封面
      own.forEach((r, i) => { const total = core.totalOf(infoOf(r.id)); rows.push({ key: String(r.id), title: titleOf(r.id), group: st[s], icon: 'video', ...(i < 60 && coverUrl(r.id, true) ? { iconUrl: coverUrl(r.id, true) } : {}), hint: s === 'doing' ? (total ? `${core.progress(r)} / ${total}` : String(core.progress(r))) : r.r ? String(r.r) : '', unread: s === 'doing' && r.left > 0 }) })
    }
    if (word) appendResults(rows, word)
    return rows
  },
  itemMenu(it) {
    const id = Number(it.key), rec = state.doc && id && core.recOf(state.doc, id)
    if (!rec) return []
    const p = core.progress(rec), left = core.leftOf(rec, infoOf(id), state.day)
    return [...(rec.s === 'doing' && left !== 0 ? [{ id: 'next', label: L(`${epText(infoOf(id), p + 1)}看完了`, `Watched ${epText(infoOf(id), p + 1)}`), icon: 'check', run: () => mark(id, p + 1) }] : []),
      { id: 'remove', label: L('移出列表', 'Remove from list'), icon: 'trash', danger: true, run: () => removeShow(id) }]
  },
})
ctx.registerSettingsPage?.({
  title: APP.name, keywords: 'anime bangumi bgm 追番 番剧 提醒 导入 reminder import',
  mount(page) {
    let user = ''
    const save = (k) => async (v) => { if (!(await edit(core.setPref(k, v)))) throw new Error('not saved') }
    const draw = () => {
      if (!state.ready) return page.update({ state: { type: 'loading' } })
      const lock = !!state.blocked, n = state.doc ? core.listed(state.doc).length : 0
      page.update({ groups: [
        { id: 'remind', icon: 'bell', title: L('更新提醒', 'Reminders'), ...(lock ? { desc: errText({ code: state.blocked }) } : {}), items: [
          { id: 'on', type: 'switch', title: L('有新一集时提醒', 'Remind me about new episodes'), desc: L('在看的番都会提醒，在详情页里可以逐部关掉。Forsion 没开着时不会提醒。', 'Covers everything you are watching; turn single shows off on their page. Nothing appears while Forsion is closed.'), value: pref('remind', true), disabled: lock, onChange: save('remind') },
          { id: 'at', type: 'select', title: L('几点提醒', 'Time'), desc: L('Bangumi 只给播出日期，不给几点。同一天的几部合成一条。', 'Bangumi only gives the air date, not the hour. Shows on the same day are combined.'), value: remindAt(), disabled: lock || !pref('remind', true), options: Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`).map((v) => ({ value: v, label: L(`当天 ${v}`, `${v} that day`) })), onChange: save('remindAt') },
        ] },
        { id: 'data', icon: 'globe', title: L('资料', 'Data'), items: [
          { id: 'title', type: 'segmented', title: L('番名显示', 'Show titles in'), value: pref('title', L('zh', 'orig')), disabled: lock, options: [{ value: 'zh', label: L('中文译名', 'Chinese') }, { value: 'orig', label: L('原名', 'Original') }], onChange: save('title') },
          { id: 'import', type: 'input', title: L('从 Bangumi 导入', 'Import from Bangumi'), desc: L('只读你公开的动画收藏，不用登录。已经在列表里的番不会改动。', 'Reads your public anime collection. No sign-in. Shows already on your list are left alone.'), placeholder: L('用户名', 'Username'), onChange: (v) => { user = v }, button: { label: L('读取', 'Read'), onClick: (v) => importDialog(typeof v === 'string' ? v : user) } },
          { id: 'count', type: 'value', title: L('你的列表', 'Your list'), value: state.doc ? L(`${n} 部，${state.doc.notes.length} 条笔记`, `${n} ${n === 1 ? 'show' : 'shows'}, ${state.doc.notes.length} ${state.doc.notes.length === 1 ? 'note' : 'notes'}`) : L('读不到', "Can't be read") },
        ] },
      ] })
    }
    subs.add(draw); draw()
    return () => subs.delete(draw)
  },
})
const go = (page) => { visit(page); ctx.openView('main') }
ctx.registerCommand({ id: `${APP.id}.open`, title: () => L(`${APP.name}：时间表`, `${APP.name}: Schedule`), run: () => go('week') })
ctx.registerCommand({ id: `${APP.id}.catalog`, title: () => L(`${APP.name}：目录`, `${APP.name}: Catalog`), run: () => go('catalog') })
ctx.registerCommand({ id: `${APP.id}.import`, title: () => L(`${APP.name}：从 Bangumi 导入`, `${APP.name}: Import from Bangumi`), run: () => importDialog() })

// 拓展的事件。detail 由对方建好，这边当场填进去
const hear = (name, fn) => window.addEventListener(`${APP.id}:${name}`, (e) => { if (core.isObj(e.detail)) fn(e.detail) }, { signal: off.signal })
const idOf = (v) => (Number.isInteger(v) && v > 0 ? v : null)
hear('ask', (d) => { const id = d.show === null ? (state.page === 'detail' ? state.id : null) : idOf(d.show); d.answer = id && describe(id) })
hear('watched', (d) => { const id = idOf(d.show), n = idOf(d.episode); if (id && n && hasEpisode(id, n)) { d.heard = true; finishEpisode(id, n) } })
async function saveShot(d) {
  const id = idOf(d.show), ep = idOf(d.episode), seconds = d.seconds, image = d.image
  const raw = image?.bytes, when = navigation
  let bytes
  try {
    if (raw instanceof ArrayBuffer) bytes = new Uint8Array(raw)
    else if (ArrayBuffer.isView(raw)) bytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  } catch { /* 已分离的缓冲区没有可读的图像 */ }
  const valid = id && ep && hasEpisode(id, ep) && Number.isFinite(seconds) && seconds >= 0 && image?.mime === 'image/jpeg'
    && bytes && bytes.length <= 4 * 1024 * 1024 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && goodSize(image.width) && goodSize(image.height)
  if (!valid) { toast(L('截图数据不对，没有存下。', 'The screenshot data was invalid, so it was not saved.'), { level: 'warning', key: 'shot' }); return false }
  if (!store) { toast(L('这个版本存不了截图。', 'This version cannot store screenshots.'), { level: 'warning', key: 'shot' }); return false }
  const note = { id: crypto.randomUUID(), show: id, ep, t: core.clockAt(seconds), x: '', p: { w: image.width, h: image.height }, at: Date.now() }, path = shotPath(note.id)
  try { await store.write(path, bytes) } catch { toast(L('截图没有存上，请再试一次。', 'Could not save the screenshot. Try again.'), { level: 'warning', key: 'shot' }); return false }
  try {
    const r = await change((doc) => core.addNote(note)(core.recOf(doc, id) ? doc : core.setStatus(showOf(id), 'doing', Date.now())(doc)))
    if (!r?.after) return false
  } catch (e) {
    // 保存报错时宿主可能已经写入，只有确认没写记录才移除新图。
    if (['read-failed', 'unreadable', 'restart', 'damaged', 'newer', 'too-big', 'no-storage'].includes(e?.code)) {
      try { await store.remove(path) } catch { /* 留给孤图清理 */ }
    }
    const reason = e.code === 'save-failed' ? L('没能确认截图是否存好，请先检查观看笔记。', 'Could not confirm the save. Check your watch notes first.') : errText(e)
    toast(reason, { level: 'error', key: 'shot' })
    return false
  }
  showShot(note, when).catch(() => {})
  return true
}
async function showShot(note, when) {
  if (when === navigation) {
    set({ noteTarget: note.show, noteScope: 'show', noteJust: note.id })
    const focus = document.activeElement
    try { await openNotes() } catch { /* 独立窗口可能没有右栏 */ }
    if (focus?.isConnected && document.activeElement !== focus) focus.focus({ preventScroll: true })
  }
  toast(L(`截下了 ${note.t} 的画面`, `Captured the frame at ${note.t}`), { key: 'shot' })
}
hear('shot', (d) => { d.done = saveShot(d).catch(() => false) })
hear('refresh', () => publish())
hear('open', (d) => { const id = idOf(d.show); if (id) openShow(id, d.returning === true); if (id || d.show === null) ctx.openView('main') })

const boot = Promise.all([loadCache(), load()]).then(([, doc]) => { publish(); if (doc) cleanShots() })
const offLocale = ctx.subscribeLocale?.(() => publish())
// 别的窗口、别的设备改过：窗口之间靠 storage 事件，回到前台时再读一次。读到什么就画什么，不写。
const back = () => { if (document.visibilityState !== 'hidden' && Date.now() - loadedAt > 1500) load().then(tick) }
window.addEventListener('storage', (e) => { if (e.key === KEY('rev')) load() }, { signal: off.signal })
window.addEventListener('focus', back, { signal: off.signal })
document.addEventListener('visibilitychange', back, { signal: off.signal })
/** 每半分钟看一眼：跨了天就重画，到点就提醒，资料旧了就更新。 */
function tick() {
  if (off.signal.aborted) return
  if (state.day !== today()) { state.openDays.clear(); set({ day: today() }) }
  if (awake) { refreshCal(); if (Date.now() - lastMine > HOUR) { lastMine = Date.now(); refreshMine() } }
  if (shareDue) share()
  remind().catch(() => {})
}
let lastMine = Date.now()
const timer = setInterval(tick, 30e3)
boot.then(tick)

return () => {
  off.abort(); clearInterval(timer); clearTimeout(cacheTimer); clearTimeout(shareTimer)
  for (const { cat } of [...trail, state]) clearTimeout(cat?.typing)
  for (const stop of pendingCatalogs) stop.abort()
  sidebar.stop?.abort(); clearTimeout(sidebar.timer); offLocale?.(); subs.clear()
}

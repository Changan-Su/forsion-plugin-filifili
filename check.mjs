/**
 * 自检：node check.mjs [名字里的字]
 * 假 Bangumi + 假宿主跑真的 main.js。会丢用户内容的规矩标 R1–R7，和 README「数据的规矩」一一对应：
 *   R1 读不出来不等于没存过：停下来提示，不当空的，不写回
 *   R2 导入只补没有的番，已有的状态、进度、评分一律不改
 *   R3 导入翻页中途失败，一部都不写，说明取到哪里
 *   R4 Bangumi 取不到、条目没了、集数变少，用户的记录都不动；断网能看能改
 *   R5 点第 N 集 = 1 到 N 都看过，可以撤销回原来的样子
 *   R6 笔记文件已经存在时不覆盖
 *   R7 别的窗口、别的设备改过之后，写之前重新读，不拿旧的整份盖掉
 */
import { strict as A } from 'node:assert'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APP, core, makeBangumi, makeHost, real, sleep } from './test/fake-host.mjs'
import { aired as toolAired, answer, load as toolLoad, TOOL } from './tangu-plugins/filifili-tools/dist/index.mjs'
import { APP as NAMES, files } from './rename.mjs'

const only = process.argv[2], all = [], T = (n, f) => all.push([n, f])
const TODAY = core.dayOf(new Date()), show = (id, n = `番 ${id}`) => ({ id, n, o: `Show ${id}` })
const world = () => makeBangumi(TODAY).add(1, '甲番', 'Ko').add(2, '乙番', 'Otsu', { offset: -1 }).add(3, '丙番', 'Hei', { last: 12, offset: -30 })
const seed = (shows, notes = [], more = {}) => JSON.stringify({ v: 1, shows, notes, prefs: {}, ...more })
const REC = (s, p, x = {}) => ({ s, p, n: '甲番', o: 'Ko', at: 1, up: 1, ...x })
const lastNote = (h) => h.notes.at(-1)

// ── 会丢内容的规矩 ──
T('R1 读不出来：不写、不画成空的、工具也报错；能读之后仍要重启才写', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }), unreadable: true }), before = h.data, p = await h.open()
  A.equal(p.state.doc, null); A.equal(p.state.blocked, 'unreadable'); A.deepEqual(h.list(p), [])
  await p.mark(1, 5); A.equal(h.data, before); A.equal(h.saves, 0); A.match(lastNote(h).m, /重启/)
  await sleep(20); A.equal(JSON.parse(h.files.get('agent/list.json')).error, 'unreadable')
  h.unreadable = false; await p.load(); A.equal(h.list(p).length, 1, '能看了'); await p.mark(1, 5); A.equal(h.data, before, '这次运行里仍然不写')
  const q = await h.open(); await q.mark(1, 5); A.equal(h.show(1).p, 5, '重启后正常')
})
T('R1 改到一半读不出来：这一次不写', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }) }), p = await h.open(), before = h.data
  h.unreadable = true; await p.mark(1, 5); A.equal(h.data, before); A.equal(h.saves, 0); A.equal(p.state.blocked, 'unreadable')
})
T('R1 格式不对、版本更新、接口暂时失败：都停住', async () => {
  for (const [data, code] of [['[]', 'damaged'], ['{"v":1}', 'damaged'], ['{"v":1,"shows":[],"notes":[]}', 'damaged'], ['"x"', 'damaged'], [seed({ 1: REC('doing', 3) }, [], { v: 2 }), 'newer'], ['{}', 'damaged']]) {
    const h = makeHost(world(), { data }), p = await h.open(); A.equal(p.state.blocked, code, data)
    await p.edit(core.setStatus(show(9), 'doing', 1)); A.equal(h.data, data); A.equal(h.saves, 0)
  }
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }), loadFails: true }), p = await h.open(); A.equal(p.state.blocked, 'read-failed')
  h.loadFails = false; await p.load(); await p.mark(1, 5); A.equal(h.show(1).p, 5, '不是坏文件，读到了就能接着用')
})
T('R1 从没存过才当空的；认不得的字段和读不懂的记录原样留着', async () => {
  const h = makeHost(world()), p = await h.open(); A.equal(p.state.blocked, null); A.deepEqual(h.list(p), []); A.equal(h.saves, 0, '什么都没做就不写')
  const g = makeHost(world(), { data: seed({ 1: REC('doing', 3, { later: { a: 1 } }), 8: { s: 'unknown-state' }, 9: 'odd' }, ['odd', { id: 'n', show: 1, x: '字' }], { extra: [1] }) }), q = await g.open()
  await q.mark(1, 4); const d = g.doc()
  A.deepEqual([d.extra, d.shows[1].later, d.shows[8], d.shows[9], d.notes], [[1], { a: 1 }, { s: 'unknown-state' }, 'odd', ['odd', { id: 'n', show: 1, x: '字' }]])
})
const users = (b, n = 120) => b.collect('test-user', Array.from({ length: n }, (_, i) => [1000 + i, (i % 5) + 1, i % 5 === 1 ? 0 : i % 9, i % 11]))
const runImport = async (h, p, name = 'test-user') => { p.importDialog(); const d = h.dialogs.at(-1); d.input.value = name; d.actions.at(-1).run(); for (let i = 0; i < 400 && (d.input.disabled && !d.actions.some((a) => a.primary)); i++) await sleep(3); return d }
T('R2 导入：已有的一律不动，只补没有的，数得出来', async () => {
  const b = world(); users(b); const mine = REC('drop', 7, { r: 3, bell: true }), h = makeHost(b, { data: seed({ 1000: mine, 1001: { s: 'future' } }) }), p = await h.open()
  const d = await runImport(h, p); A.match(d.note.textContent, /共 120 部。新加 118 部，2 部/); A.equal(h.saves, 0, '点「加入」之前不写')
  await d.actions.at(-1).run(); A.equal(h.saves, 1, '一次写完'); const doc = h.doc()
  A.deepEqual(doc.shows[1000], mine); A.deepEqual(doc.shows[1001], { s: 'future' }); A.equal(Object.keys(doc.shows).length, 120)
  A.deepEqual([1005, 1006, 1007, 1008, 1009].map((k) => doc.shows[k].s), ['wish', 'done', 'doing', 'hold', 'drop']); A.equal(doc.shows[1006].p, 12, '看过但没有集数进度，按看完算'); A.equal(doc.shows[1007].r, 7)
  A.ok(!h.data.includes('短评'), '短评和标签不读进来'); A.match(lastNote(h).m, /加入了 118 部，2 部/)
})
T('R2 预览之后别处又加了同一部：写的时候再看一遍', async () => {
  const b = world(); users(b, 3); const h = makeHost(b), p = await h.open(), d = await runImport(h, p)
  h.data = seed({ 1001: REC('hold', 5) }); await d.actions.at(-1).run(); A.equal(h.show(1001).s, 'hold'); A.equal(h.show(1001).p, 5); A.equal(Object.keys(h.doc().shows).length, 3)
})
T('R3 翻页中途断了、被限流、返回变了：一部都不写，说明取到哪里', async () => {
  for (const f of [(b) => { b.failAt = (u) => u.searchParams.get('offset') === '100' }, (b) => { const o = b.fetch; b.fetch = async (u, i) => { if (String(u).includes('offset=100')) b.status = 429; return o(u, i) } }, (b) => { const o = b.fetch; b.fetch = async (u, i) => { if (String(u).includes('offset=100')) b.garbage = { data: [], total: 120 }; return o(u, i) } }]) {
    const b = world(); users(b); const h = makeHost(b, { data: seed({ 1: REC('doing', 3) }) }), before = h.data, p = await h.open(); f(b)
    const d = await runImport(h, p); A.match(d.note.textContent, /读到第 100 部时断的，什么都没有写进列表/); A.equal(h.data, before); A.equal(h.saves, 0)
  }
})
T('R3 网络只抖了一下：那一页再读一次，接着读完；被限流不重试', async () => {
  const b = world(); users(b); let once = true; b.failAt = (u) => (u.searchParams.get('offset') === '50' && once ? !(once = false) : false); const h = makeHost(b), p = await h.open(), d = await runImport(h, p); A.match(d.note.textContent, /读完了，共 120 部/); A.equal(b.calls.filter((c) => c.path.includes('offset=50')).length, 2)
  const b2 = world(); users(b2); const h2 = makeHost(b2), q = await h2.open(); b2.status = 429; const n = b2.calls.length; await runImport(h2, q); A.equal(b2.calls.length, n + 1)
})
T('R3 用户名：找不到说清楚；主页网址也认；空的不请求；存不上时可以重来', async () => {
  const b = world(); users(b, 3); const h = makeHost(b), p = await h.open()
  A.match((await runImport(h, p, 'nobody')).note.textContent, /找不到用户「nobody」/); const n = b.calls.length; A.match((await runImport(h, p, '  ')).note.textContent, /先填/); A.equal(b.calls.length, n)
  const d = await runImport(h, p, 'https://bgm.tv/user/test-user'); h.saveFails = true; A.equal(await d.actions.at(-1).run(), false); A.equal(h.data, null); A.match(d.note.textContent, /没有存上/)
})
T('R3 超过能同步的大小：一部都不加', () => { const items = Array.from({ length: 6000 }, (_, i) => ({ show: show(i + 1, '很长的名字'.repeat(4)), rec: { s: 'done', p: 1 } })); A.ok(core.sizeOf(core.importMerge(items, 1)(core.blank())) > core.LIMIT) })
T('上限在保存那一步拦：导入、笔记都不写，已经超了也还能删', async () => {
  const b = world(); b.collect('big', [[1, 3, 2]]); const pad = (n) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, show: 9, ep: 1, x: '字'.repeat(1700), at: 1 })), h = makeHost(b, { data: seed({ 9: REC('doing', 3) }, pad(99)) }), p = await h.open(), was = h.data; A.ok(was.length > 0)
  const over = p.edit((d) => ({ ...d, notes: [...d.notes, { id: 'z', show: 9, ep: 1, x: '字'.repeat(9000), at: 1 }] })); A.equal(await over, null); A.equal(h.data, was); A.match(h.notes.at(-1).m, /500 KB/)
  const h2 = makeHost(world(), { data: seed({ 9: REC('doing', 3) }, pad(120)) }), q = await h2.open(); await q.removeShow(9); A.equal(JSON.parse(h2.data).shows[9], undefined, '超了也能移出')
})
T('接口总数不对：当接口变了，不当成取全了，也不一直翻', async () => {
  const page = (total, n = 50) => ({ data: Array.from({ length: n }, (_, i) => ({ type: 0, sort: i + 1, ep: i + 1 })), total }), run = async (body) => { let n = 0; const c = core.client(async () => { n++; return { ok: true, status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) } }, { sleep: async () => {} }); for (const f of [() => c.episodes(1), () => c.collections('u')]) await A.rejects(f(), (e) => e.code === 'changed'); return n }
  for (const t of [undefined, 0, -1, 1.5, '50', 10, 1e9]) A.equal(await run(page(t)), 2, String(t)); await run(page(500, 0))
})
T('分集还在取的时候，没看过的集不让点；取不到就照样能点', async () => {
  const b = world(), h = makeHost(b, { data: seed({ 1: REC('doing', 3) }) }), p = await h.open(); p.state.busy.add(1); p.state.id = 1; p.state.page = 'detail'; const info = p.infoOf(1), list = info.list, off = () => (p.detailPage().find((x) => x.k === 'eps').html.match(/ disabled/g) || []).length
  A.equal(off(), 2, '取到了，只挡没播的'); delete info.list; A.equal(off(), 9); p.state.busy.delete(1); A.equal(off(), 0); info.list = list
})
T('时间表没取成：不会每次巡查都重试；停用之后不再发请求', async () => {
  const b = world(); b.offline = true; const h = makeHost(b, { now: at('12:00') }), p = await h.open(); p.tick(); await h.idle(p); const n = b.calls.length; for (let i = 0; i < 5; i++) { p.tick(); await h.idle(p) } A.equal(b.calls.length, n); h.now = at('12:04'); p.tick(); await h.idle(p); A.equal(b.calls.length, n + 1)
  b.offline = false; p.stop(); await p.refreshShow(1, true).catch(() => {}); A.equal(b.calls.length, n + 1)
})
T('R4 断网：列表还在，进度能改；连上之后不丢', async () => {
  const b = world(), h = makeHost(b, { data: seed({ 1: REC('doing', 3) }) }); let p = await h.open(); await sleep(20); p.stop()
  b.offline = true; p = await h.open(); const row = h.list(p)[0]; A.deepEqual([row.title, row.hint, row.unread], ['甲番', '3 / 12', true]); await p.mark(1, 6); A.equal(h.show(1).p, 6); A.equal(p.state.calErr, null, '时间表还新鲜就不请求')
  h.files.clear(); p.stop(); p = await h.open(); A.equal(h.list(p)[0].title, '甲番', '缓存清了也认得出是哪部'); A.equal(h.list(p)[0].hint, '6'); await p.mark(1, 7); A.equal(h.show(1).p, 7); A.equal(p.state.calErr.code, 'offline')
})
T('R4 条目没了、集数变少：记录不动，上次的资料留着', async () => {
  const b = world(), h = makeHost(b, { data: seed({ 1: REC('doing', 11, { r: 9 }) }, [{ id: 'a', show: 1, ep: 11, x: '字' }]) }), before = h.data, p = await h.open()
  b.eps.set(1, b.eps.get(1).slice(0, 5)); b.shows.get(1).eps = 5; await p.refreshShow(1, true); A.equal(h.data, before); A.equal(core.leftOf(h.show(1), p.infoOf(1), TODAY), 0, '不出负数')
  b.shows.delete(1); await A.rejects(p.refreshShow(1, true), { code: 'gone' }); A.equal(h.data, before); A.equal(p.infoOf(1).gone, true); A.equal(p.infoOf(1).n, '甲番'); A.equal(p.infoOf(1).list.length, 5)
})
T('R5 点第 N 集、再点一次退一集、撤销', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3, { r: 8 }) }) }), p = await h.open(), old = h.show(1)
  await p.mark(1, 8); A.equal(h.show(1).p, 8); await lastNote(h).action.run(); A.deepEqual(h.show(1), old)
  await p.mark(1, 3); A.equal(h.show(1).p, 2, '点的就是现在这一集，退回上一集'); await p.mark(2, 4); A.deepEqual([h.show(2).s, h.show(2).p, h.show(2).n], ['doing', 4, '乙番'], '没加过的顺手加成在看'); await lastNote(h).action.run(); A.equal(h.show(2), undefined, '撤销后也不在列表里')
})
T('R5 点完之后又改过：撤销不生效，并且说明', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }) }), p = await h.open(); await p.mark(1, 8); const undo = lastNote(h).action
  await p.edit(core.setRate(show(1), 9, 5)); await undo.run(); A.deepEqual([h.show(1).p, h.show(1).r], [8, 9]); A.match(lastNote(h).m, /没有撤销/)
})
T('R5 移出列表：先问；笔记一起删，撤销一起回来；没点确定就不动', async () => {
  const notes = [{ id: 'a', show: 1, ep: 1, x: '字' }, { id: 'b', show: 2, ep: 1, x: '别的番' }], h = makeHost(world(), { data: seed({ 1: REC('doing', 3), 2: REC('wish', 0) }, notes), confirm: false }), before = h.data, p = await h.open()
  await p.removeShow(1); A.equal(h.data, before); h.confirm = true; await p.removeShow(1); A.deepEqual([h.show(1), h.doc().notes], [undefined, [notes[1]]])
  await lastNote(h).action.run(); A.deepEqual(h.show(1), JSON.parse(before).shows[1]); A.equal(h.doc().notes.length, 2)
})
T('R6 整理成笔记：同名不覆盖，另起名字；检查和写之间冒出来的也不盖', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }, [{ id: 'a', show: 1, ep: 2, t: '13:25', x: '雾散了', at: 2 }, { id: 'b', show: 1, ep: 0, x: '总的感觉', at: 1 }]) }), p = await h.open(), dir = `Plugins/${APP.id}`
  await p.toVault(1); const text = h.vault.get(`${dir}/甲番.md`); A.equal(text, '## 整部番\n\n总的感觉\n\n## 第 2 集 第 2 话的标题\n\n**13:25** 雾散了\n'); A.equal(h.opened.at(-1), `${dir}/甲番.md`)
  h.vault.set(`${dir}/甲番.md`, '用户后来写的'); await p.toVault(1); A.equal(h.vault.get(`${dir}/甲番.md`), '用户后来写的'); const d = h.dialogs.at(-1); A.match(d.title, /已经有一篇/)
  h.beforeCreate = (f) => { if (f.endsWith('甲番 2.md') && !h.vault.has(f)) h.vault.set(f, '抢先写的') }; await d.actions.at(-1).run(); A.equal(h.vault.get(`${dir}/甲番 2.md`), '抢先写的'); A.ok(h.vault.has(`${dir}/甲番 3.md`))
})
T('R6 没有智库、查不出文件在不在：不写', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }, [{ id: 'a', show: 1, ep: 2, x: '字' }]), root: null }), p = await h.open(); await p.toVault(1); A.equal(h.vault.size, 0); A.match(lastNote(h).m, /智库/)
  h.root = '/vault'; h.statFails = true; await p.toVault(1); A.equal(h.vault.size, 0); A.match(lastNote(h).m, /没有写成/)
})
T('R7 两个窗口交替改、同时改：谁的都不丢', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3), 2: REC('doing', 1) }) }), a = await h.open(), b = await h.open({ search: '?window=settings' })
  await a.mark(1, 5); await b.edit(core.setPref('remindAt', '09:00')); await a.edit(core.setRate(show(2), 7, 1)); await Promise.all([a.mark(1, 6), b.mark(2, 9), a.edit(core.addNote({ id: 'x', show: 1, x: '甲' })), b.edit(core.addNote({ id: 'y', show: 1, x: '乙' }))])
  const d = h.doc(); A.deepEqual([d.shows[1].p, d.shows[2].p, d.shows[2].r, d.prefs.remindAt, d.notes.map((x) => x.id).sort()], [6, 9, 7, '09:00', ['x', 'y']])
  await sleep(20); A.equal(a.state.doc.shows[2].p, 9, '另一个窗口的改动自己画出来')
})
T('R7 别的设备换掉了整份：写之前重新读；回到前台只读不写', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }) }), p = await h.open(); h.data = seed({ 1: REC('doing', 8), 2: REC('wish', 0) }); await p.edit(core.setRate(show(1), 9, 1)); A.deepEqual([h.show(1).p, h.show(1).r, h.show(2).s], [8, 9, 'wish'])
  h.data = seed({ 1: REC('done', 12) }); h.now = Date.now() + 5000; const n = h.saves; p.win.dispatchEvent(new Event('focus')); await sleep(30); A.equal(p.state.doc.shows[1].s, 'done'); A.equal(h.saves, n)
})
T('没存上：界面说明，内存里不假装改了', async () => { const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }), saveFails: true }), p = await h.open(); await p.mark(1, 8); A.equal(p.state.doc.shows[1].p, 3); A.match(lastNote(h).m, /没有存上/) })

// ── 资料 ──
T('取不到、限流、出错、返回变了：各有代号；限流后不再追着发', async () => {
  const b = world(), wait = [], mk = () => core.client((u, i) => b.fetch(u, i), { sleep: async (ms) => { wait.push(ms) } })
  b.offline = true; await A.rejects(mk().calendar(), { code: 'offline' }); b.offline = false; b.status = 500; await A.rejects(mk().show(1), { code: 'server' }); b.status = 404; await A.rejects(mk().show(1), { code: 'gone' })
  b.status = 429; const c = mk(), n = b.calls.length; await A.rejects(c.show(1), { code: 'limited' }); await A.rejects(c.show(2), { code: 'limited' }); A.equal(b.calls.length, n + 1)
  b.status = 0; for (const g of ['<html>', '[]', { data: 1 }, { weekday: 1 }]) { b.garbage = g; await A.rejects(mk().episodes(1), { code: 'changed' }); await A.rejects(mk().calendar(), { code: 'changed' }) }
})
T('同时最多两个请求，两次之间有间隔；不带 cookie，不带用户名以外的东西', async () => {
  const b = world(), wait = [], c = core.client((u, i) => b.fetch(u, i), { sleep: async (ms) => { wait.push(ms) } }); await Promise.all([1, 2, 3, 1, 2, 3].map((i) => c.show(i))); A.ok(b.peak <= 2); A.ok(wait.length >= 4)
  A.ok(b.calls.every((x) => x.credentials === 'omit' && !x.headers))
})
T('缺字段：没有译名、封面、日期、评分、集数都能显示；认不出的跳过', () => {
  A.deepEqual(core.toShow({ id: 5, name: 'X' }), { id: 5, n: 'X', o: 'X', img: '', date: '', eps: 0, score: 0, votes: 0 }); A.equal(core.toShow({ id: 5 }), null); A.equal(core.toShow(null), null); A.equal(core.toShow({ id: 5, name: 'X', date: '2026-13-40' }).date, '')
  A.equal(core.toCollection({ type: 9, subject_id: 1, subject: { name: 'x' } }), null); A.equal(core.toCollection({ type: 3, subject_id: 1, subject: null }), null)
  A.deepEqual(core.toEpisodes([{ sort: 2, ep: 2, airdate: '', name: 'b' }, { sort: 1, ep: 1, airdate: '2026-10-01', name: 'a', name_cn: '甲' }, { type: 1, sort: 1.5, name: 'SP' }, null]), [[1, '2026-10-01', 'a', '甲'], [2, '', 'b', '']])
})
T('封面：只认 Bangumi 图床，http 换成 https', () => { A.equal(core.cover({ large: 'http://lain.bgm.tv/pic/cover/l/a/b/1_x.jpg' }), 'https://lain.bgm.tv/r/400/pic/cover/l/a/b/1_x.jpg'); A.equal(core.cover('https://lain.bgm.tv/r/400/pic/cover/l/a/b/1_x.jpg', 100), 'https://lain.bgm.tv/r/100/pic/cover/l/a/b/1_x.jpg'); A.equal(core.cover({ large: 'https://evil.example/pic/cover/l/1.jpg' }), ''); A.equal(core.cover({ large: 'https://lain.bgm.tv/pic/cover/l/1.jpg"onerror=x' }), '') })
T('已播几集：按日期；中间缺日期；全没有日期时不乱猜；没有总集数', () => {
  const L = (...d) => d.map((x, i) => [i + 1, x, '', '']), t = '2026-12-24', f = (x) => core.airedOf(x, t)
  A.equal(f({ eps: 12, list: L('2026-12-10', '2026-12-17', '2026-12-24', '2026-12-31') }), 3); A.equal(f({ eps: 4, list: L('2026-12-10', '', '2026-12-24', '') }), 3); A.equal(f({ eps: 12, date: '2027-01-05', list: [] }), 0)
  A.equal(f({ eps: 12, date: '2020-01-05', list: L('', '') }), 12); A.equal(f({ eps: 12, date: '2026-12-01', list: [] }), null); A.equal(f({ eps: 0, date: '2020-01-05', list: [] }), null); A.equal(f(null), null)
  A.equal(core.leftOf({ s: 'doing', p: 4 }, { eps: 0, list: [] }, t), null)
})
T('跨天、跨年、跨季', () => {
  A.deepEqual(core.weekOf('2027-01-01'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']); A.equal(core.weekday('2026-12-27'), 7)
  A.deepEqual(['2026-12-31', '2027-01-01', '2026-04-01'].map(core.seasonOf), ['2026-4', '2027-1', '2026-2']); A.equal(core.shiftSeason('2026-4', 1), '2027-1'); A.equal(core.shiftSeason('2027-1', -5), '2025-4'); A.deepEqual(core.seasonRange('2026-4'), ['2026-10-01', '2027-01-01'])
})
T('过了零点：今天那一列、已播集数跟着变', async () => {
  const b = world(), h = makeHost(b, { data: seed({ 1: REC('doing', 10) }) }), p = await h.open(); A.equal(core.leftOf(h.show(1), p.infoOf(1), p.state.day), 0)
  h.now = Date.now() + 7 * 86400e3; p.tick(); A.equal(p.state.day, core.addDays(TODAY, 7)); A.equal(core.leftOf(h.show(1), p.infoOf(1), p.state.day), 1)
})
T('我追的这一周：只有在看的；停播那周不出现；没取到分集时按星期占位', () => {
  const t = '2026-12-24', doc = { ...core.blank(), shows: { 1: REC('doing', 1), 2: REC('wish', 0), 3: REC('doing', 0), 4: REC('doing', 0) } }, info = { 1: { list: [[1, '2026-12-22', '', ''], [2, '2026-12-22', '', '']] }, 3: { list: [[1, '2026-12-14', '', ''], [2, '2027-01-04', '', '']] } }
  const w = core.myWeek(doc, (i) => info[i], { 5: [{ id: 4 }, { id: 3 }], 2: [{ id: 2 }] }, t); A.deepEqual(w.map((c) => c.items), [[], [{ id: 1, n: 2 }], [], [], [{ id: 4, n: 0 }], [], []])
})
T('有第 0 集的、续作：集号照 Bangumi', () => { const e = core.toEpisodes([{ sort: 0, ep: 0, name: '序' }, { sort: 1, ep: 1, name: 'a' }]); A.deepEqual([core.epNo({ list: e }, 1), core.epNo({ list: e }, 2)], [0, 1]); A.equal(core.epNo({ list: core.toEpisodes([{ sort: 13, ep: 1, name: 'a' }]) }, 1), 1); A.equal(core.epNo(null, 7), 7) })
T('一千多集的番：分页取全', async () => { const b = world().add(7, '长番', 'Long', { eps: 1155, last: 1150 }); A.equal((await core.client((u, i) => b.fetch(u, i), { sleep: async () => {} }).episodes(7)).length, 1155); A.equal(b.calls.length, 6) })
T('缓存坏了、读不到：重新取，用户的记录不受影响', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }) }); h.files.set('cache/shows.json', '{"v":1,"sho'); let p = await h.open(); A.equal(h.list(p)[0].hint, '3 / 12'); p.stop(); h.cacheFails = true; p = await h.open(); A.equal(h.list(p)[0].hint, '3 / 12'); A.equal(h.show(1).p, 3)
})
T('没有插件文件夹的宿主也能用', async () => { const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }), tweak: (c) => { delete c.storage } }), p = await h.open(); A.equal(h.list(p)[0].hint, '3 / 12'); await p.mark(1, 4); A.equal(h.show(1).p, 4) })
T('打开应用时不联网，用到界面才取', async () => { const b = world(), h = makeHost(b, { now: new Date(`${TODAY}T08:00:00`).getTime(), data: seed({ 1: REC('doing', 3) }) }), p = h.boot(); await p.boot; p.tick(); await sleep(30); A.equal(b.calls.length, 0) })
T('左栏：分组、差的排前面、搜索、英文界面用原名', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 10), 2: { ...REC('doing', 2), n: '乙番', o: 'Otsu' }, 3: { ...REC('hold', 2, { r: 6 }), n: '丙番', o: 'Hei' } }) }), p = await h.open(), src = p.ctx.sources.list
  A.deepEqual(src.items().map((r) => [r.key, r.group, r.hint, !!r.unread]), [['week', undefined, undefined, false], ['catalog', undefined, undefined, false], ['2', '在看', '2 / 12', true], ['1', '在看', '10 / 12', false], ['3', '搁置', '6', false]])
  A.deepEqual(src.items({ query: 'ots' }).map((r) => r.key), ['2']); h.locale = 'en'; A.deepEqual(src.items().map((r) => r.title), ['Schedule', 'Catalog', 'Otsu', 'Ko', 'Hei'])
  A.deepEqual(src.itemMenu({ key: '2' }).map((x) => x.id), ['next', 'remove']); A.deepEqual(src.itemMenu({ key: 'week' }), []); await src.itemMenu({ key: '2' })[0].run(); A.equal(h.show(2).p, 3)
})

// ── 提醒 ──
const at = (hm, plus = 0) => new Date(`${core.addDays(TODAY, plus)}T${hm}:00`).getTime()
T('提醒：没到点不弹；到点一条，几部合在一起；重启、多开窗口不重复；第二天没有就不弹', async () => {
  const h = makeHost(world().add(4, '丁番', 'Tei'), { data: seed({ 1: REC('doing', 9), 4: REC('doing', 2), 2: REC('doing', 1) }), now: at('19:59') }), p = await h.open(); await p.remind(); A.equal(h.notes.length, 0)
  h.now = at('20:00'); const q = await h.open(); await Promise.all([p.remind(), q.remind()]); A.equal(h.notes.length, 1); A.match(h.notes[0].title, /今天有 2 部更新/); A.match(h.notes[0].m, /《甲番》第 10 集/); A.match(h.notes[0].m, /《丁番》第 10 集/); A.ok(!h.notes[0].m.includes('乙番'))
  p.stop(); q.stop(); h.now = at('22:00'); const r = await h.open(); await r.remind(); A.equal(h.notes.length, 1); h.now = at('20:30', 1); await r.remind(); A.equal(h.notes.length, 1)
})
T('提醒：看过的、关了提醒的、想看的不提醒；总开关关了不提醒；设置窗不弹；时间能改', async () => {
  const open = async (shows, prefs = {}, now = at('20:01'), x) => { const h = makeHost(world(), { data: seed(shows, [], { prefs }), now }), p = await h.open(x); await p.remind(); return h.notes.length }
  A.equal(await open({ 1: REC('doing', 10) }), 0); A.equal(await open({ 1: REC('doing', 9, { bell: false }) }), 0); A.equal(await open({ 1: REC('wish', 0) }), 0); A.equal(await open({ 1: REC('wish', 0, { bell: true }) }), 1); A.equal(await open({ 1: REC('doing', 9) }, { remind: false }), 0)
  A.equal(await open({ 1: REC('doing', 9) }, {}, at('20:01'), { search: '?window=settings' }), 0); A.equal(await open({ 1: REC('doing', 9) }, { remindAt: '09:00' }, at('09:00')), 1)
})
T('提醒：断网没取全时不下「今天没有」的结论，连上再说', async () => {
  const b = world(), h = makeHost(b, { data: seed({ 1: REC('doing', 9) }), now: at('20:01') }); b.offline = true; const p = await h.open(); await p.remind(); A.equal(h.notes.length, 0)
  b.offline = false; h.now = at('20:30'); await p.remind(); A.equal(h.notes.length, 1)
})

// ── 给 Tangu 的工具 ──
T('工具：读快照，已播几集按提问那天算；看不到就报错，不说成空的', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 7, { r: 9 }), 2: { ...REC('wish', 0), n: '乙番', o: 'Otsu' } }, [{ id: 'a', show: 1, ep: 2, t: '13:25', x: '雾散了', at: 1 }]) }), p = await h.open(); await p.mark(1, 8); await sleep(20)
  const dir = mkdtempSync(join(tmpdir(), 'shelf-')); try {
    mkdirSync(join(dir, 'agent')); const file = join(dir, 'agent/list.json'), put = (x) => writeFileSync(file, x), err = async () => JSON.parse((await toolLoad(dir)).error)
    A.equal((await err()).error, 'NOT_READY'); put('{'); A.equal((await err()).error, 'DAMAGED'); put('{"schema":9}'); A.equal((await err()).error, 'UNKNOWN_FORMAT'); put('{"schema":1,"writtenAt":"x","error":"unreadable"}'); A.equal((await err()).error, 'PLUGIN_CANNOT_READ'); A.match((await err()).message, /not mean the list is empty/); A.equal(JSON.parse((await toolLoad()).error).error, 'NO_DATA_FOLDER')
    put(h.files.get('agent/list.json')); const { snap } = await toolLoad(dir), a = JSON.parse(answer(snap)); A.deepEqual([a.ok, a.matched, a.remaining, a.shows[0].title, a.shows[0].watched, a.shows[0].airedEpisodes, a.shows[0].unwatchedAired, a.shows[0].rating, a.notes[0].text], [true, 2, 0, '甲番', 8, 10, 2, 9, '雾散了'])
    A.equal(JSON.parse(answer(snap, {}, new Date(at('12:00', 7)))).shows[0].airedEpisodes, 11); A.deepEqual(JSON.parse(answer(snap, { query: 'ots' })).shows.map((s) => s.id), [2]); A.match(JSON.parse(answer(snap, { status: 'x' })).message, /^status: must be one of/)
    A.equal(JSON.parse(answer({ ...snap, shows: [], notes: [] })).ok, true, '真的空和读不到分得开')
  } finally { rmSync(dir, { recursive: true }) }
})
T('工具：快照没写成会补写；里面有认不出的条目就报错', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 7) }) }), p = await h.open(), seenNow = () => JSON.parse(h.files.get('agent/list.json')).shows[0].watched; await sleep(20); h.shareFails = true; await p.mark(1, 8); await sleep(20); A.equal(seenNow(), 7); h.shareFails = false; p.tick(); await sleep(20); A.equal(seenNow(), 8)
  const dir = mkdtempSync(join(tmpdir(), 'shelf-')); try { mkdirSync(join(dir, 'agent')); for (const x of [{ shows: [null], notes: [] }, { shows: [{ title: 'a' }], notes: [] }, { shows: [], notes: [{}] }]) { writeFileSync(join(dir, 'agent/list.json'), JSON.stringify({ schema: 1, ...x })); A.equal(JSON.parse((await toolLoad(dir)).error).error, 'UNKNOWN_FORMAT') } } finally { rmSync(dir, { recursive: true, force: true }) }
})
T('工具：几百部时分批给，说明还剩多少；笔记太长也说明', () => {
  const shows = Array.from({ length: 150 }, (_, i) => ({ id: i + 1, title: `t${i}`, originalTitle: '', status: 'done', watched: 1, airDates: null, updatedAt: null })), notes = Array.from({ length: 30 }, () => ({ showId: 1, text: '长'.repeat(500) })), a = JSON.parse(answer({ schema: 1, writtenAt: 'x', shows, notes }))
  A.deepEqual([a.returned, a.remaining], [60, 90]); A.equal(a.notes.length + a.notesLeftOut, 30); A.equal(JSON.parse(answer({ schema: 1, shows, notes }, { offset: 120 })).remaining, 0)
})
T('工具和界面算出来的已播集数一致', () => { const t = '2026-12-24'; for (const info of [{ eps: 12, date: '2026-10-01', list: [[1, '2026-12-01', '', ''], [2, '', '', ''], [3, '2026-12-24', '', '']] }, { eps: 12, date: '2020-01-01', list: [] }, { eps: 12, date: '2026-12-20', list: [] }, { eps: 0, date: '', list: [] }, { eps: 3, date: '2027-01-01', list: [] }]) { const s = core.snapshot({ ...core.blank(), shows: { 1: REC('doing', 0) } }, () => info, null, Date.now()).shows[0]; A.equal(toolAired(s, t), core.airedOf(info, t)) } })

// ── 其他 ──
T('时间写法和文件名', () => {
  A.deepEqual(['', '7:52', '07:52', '125:10', '1:02:03', '13：25', '13:75', 'abc', '1:70:00'].map(core.clock), ['', '07:52', '07:52', '125:10', '1:02:03', '13:25', null, null, null])
  A.equal(core.fileName('Re:从零/开始 [第二季]?'), 'Re 从零 开始 第二季'); A.equal(core.fileName('...'), 'note 1'); A.equal(core.fileName('CON'), 'CON 1'); A.ok(core.fileName('长'.repeat(300)).length <= 80)
})
// ── 和拓展说话 ──
const tell = (p, name, d) => { const detail = { ...d }; p.win.dispatchEvent(new CustomEvent(`${APP.id}:${name}`, { detail })); return detail }
T('拓展说看完了：只往前记；记过的、看过的不动；读不出来时不写', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3), 2: { ...REC('done', 0), n: '乙番' } }) }), p = await h.open()
  A.equal(tell(p, 'watched', { show: 1, episode: 5 }).heard, true); await h.idle(p); A.equal(h.show(1).p, 5); A.match(lastNote(h).m, /第 5 集/); await lastNote(h).action.run(); A.equal(h.show(1).p, 3)
  const before = h.data; tell(p, 'watched', { show: 1, episode: 2 }); tell(p, 'watched', { show: 1, episode: 3 }); tell(p, 'watched', { show: 2, episode: 1 }); await h.idle(p); A.equal(h.data, before)
  for (const d of [{}, { show: '1', episode: 4 }, { show: 1, episode: 0 }, { show: 1, episode: 1.5 }]) A.equal(tell(p, 'watched', d).heard, undefined); await h.idle(p); A.equal(h.data, before)
  tell(p, 'watched', { show: 3, episode: 1 }); await h.idle(p); A.equal(h.show(3).p, 1); A.equal(h.show(3).s, 'doing')
  const u = makeHost(world(), { data: seed({ 1: REC('doing', 3) }), unreadable: true }), q = await u.open(), was = u.data; tell(q, 'watched', { show: 1, episode: 4 }); await u.idle(q); A.equal(u.data, was)
})
T('拓展能问一部番：名字、进度、每集播没播；没开着详情页时是空的', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }) }), p = await h.open()
  A.equal(tell(p, 'ask', { show: null }).answer, null); A.equal(tell(p, 'ask', { show: 999 }).answer, null)
  tell(p, 'open', { show: 1 }); await h.idle(p); const a = tell(p, 'ask', { show: null }).answer
  A.deepEqual([a.id, a.title, a.original, a.watched, a.next, a.listed, a.episodes[0].label], [1, '甲番', 'Ko', 3, 4, true, '1']); A.equal(a.episodes.length, a.total); A.ok(a.episodes[0].aired); A.equal(h.opened.at(-1), 'main')
})
T('时间表缺省看哪一份：没加过看全部，加了看我追的，自己选过就按选的，读不出来不当成没加', async () => {
  const h = makeHost(world()), p = await h.open(); A.equal(p.scope(), 'all'); await p.mark(1, 1); A.equal(p.scope(), 'mine')
  h.ls.set(`plugin.${APP.id}.scope`, 'all'); const q = await h.open(); A.equal(q.scope(), 'all')
  const u = makeHost(world(), { data: seed({}), unreadable: true }), r = await u.open(); A.equal(r.scope(), 'mine')
})

T('名字和 ID 只出现在点名的文件里，处处一致；包里没有示例数据', () => {
  const root = import.meta.dirname, rel = files().map((p) => p.slice(root.length + 1).replaceAll('\\', '/')), text = (p) => readFileSync(join(root, p), 'utf8')
  A.deepEqual(NAMES, APP); const m = JSON.parse(text('manifest.json')); A.deepEqual([m.id, m.name, m.nameEn, m.syncData], [APP.id, APP.name, APP.name, true]); A.equal(TOOL, `${APP.id.replace(/-/g, '_')}_list`)
  const space = JSON.parse(text(`spaces/${APP.id}/space.json`)); A.deepEqual([space.id, space.name], [APP.id, { zh: APP.name, en: APP.name }]); A.equal(JSON.parse(text(`tangu-plugins/${APP.id}-tools/tangu-plugin.json`)).id, `${APP.id}-tools`)
  const main = text('main.js').split('\n').filter((l) => !l.startsWith('const APP =')).join('\n'); for (const w of Object.values(APP)) A.ok(!main.includes(w), `main.js 里散写了 ${w}`)
  const may = /^(manifest\.json|main\.js|README\.md|CHANGELOG\.md|install\.sh|check\.mjs|spaces\/.*|tangu-plugins\/.*|test\/(ui\.cjs|live\.mjs))$/; for (const p of rel) if (new RegExp(`${APP.id}|${APP.name}`).test(text(p))) A.match(p, may)
  A.match(text('CHANGELOG.md'), new RegExp(`^## ${m.version.replaceAll('.', '\\.')} `, 'm'))
})

let bad = 0
const t0 = Date.now()
for (const [n, f] of all.filter(([n]) => !only || n.includes(only))) { let timer; try { await Promise.race([f(), new Promise((_, no) => { timer = real(() => no(new Error('超过 10 秒')), 10000) })]); console.log('PASS ', n) } catch (e) { bad++; console.log('FAIL ', n, '\n     ', String(e.stack).split('\n').slice(0, 9).join('\n      ')) } finally { clearTimeout(timer) } }
console.log(`\n${bad ? `${bad} 条没过` : '全部通过'}，${((Date.now() - t0) / 1000).toFixed(1)} 秒`)
process.exit(bad ? 1 : 0)

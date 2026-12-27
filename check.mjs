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
T('R6 整理成笔记：同名不覆盖，打开原文或取消都不写', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }, [{ id: 'a', show: 1, ep: 2, t: '13:25', x: '雾散了', at: 2 }, { id: 'b', show: 1, ep: 0, x: '总的感觉', at: 1 }]) }), p = await h.open(), dir = `Plugins/${APP.id}`
  await p.toVault(1); const text = h.vault.get(`${dir}/甲番.md`); A.equal(text, '## 整部番\n\n总的感觉\n\n## 第 2 集 第 2 话的标题\n\n**13:25** 雾散了\n'); A.equal(h.opened.at(-1), `${dir}/甲番.md`)
  h.vault.set(`${dir}/甲番.md`, '用户后来写的'); await p.toVault(1); A.equal(h.vault.get(`${dir}/甲番.md`), '用户后来写的'); const d = h.dialogs.at(-1); A.match(d.title, /已经有一篇/); A.equal(d.actions.length, 3)
  h.opened.length = 0
  await d.actions[0].run?.(); A.equal(h.opened.length, 0); A.equal(h.vault.size, 1)
  await d.actions[1].run(); A.equal(h.opened.at(-1), `${dir}/甲番.md`); A.equal(h.vault.size, 1)
  h.beforeCreate = (path) => { if (path.endsWith(' 2.md')) h.vault.set(path, '别人先写的') }
  await d.actions[2].run()
  A.deepEqual(['', ' 2', ' 3'].map((s) => h.vault.get(`${dir}/甲番${s}.md`)), ['用户后来写的', '别人先写的', text])
  A.equal(h.opened.at(-1), `${dir}/甲番 3.md`)
})
T('R6 没有智库、查不出文件在不在：不写', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 3) }, [{ id: 'a', show: 1, ep: 2, x: '字' }]), root: null }), p = await h.open(); await p.toVault(1); A.equal(h.vault.size, 0); A.match(lastNote(h).m, /智库/)
  h.root = '/vault'; h.statFails = true; await p.toVault(1); A.equal(h.vault.size, 0); A.match(lastNote(h).m, /笔记没有写成/)
})
const jpeg = new Uint8Array([255, 216, 255, 224]), pic = { bytes: jpeg, mime: 'image/jpeg', width: 640, height: 360 }
const shots = (h) => [...h.files.keys()].filter((k) => k.startsWith('shots/'))
function shot(p, patch = {}) {
  const d = tell(p, 'shot', { show: 1, episode: 1, seconds: 1112, image: pic, ...patch })
  A.ok(d.done instanceof Promise)
  return d.done
}
T('截图事件：非法输入和缺存储都回 false，记录和文件不变', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 0) }) }), p = await h.open(), before = h.data
  const detached = new ArrayBuffer(4); structuredClone(detached, { transfer: [detached] })
  const large = new Uint8Array(4 * 1024 * 1024 + 1); large.set(jpeg)
  const bad = [{ bytes: detached }, { bytes: large }, { bytes: jpeg.slice(1) }, { mime: 'image/png' }, { width: 0 }, { height: -1 }, { width: 1.2 }, { height: NaN }]
  for (const x of [{ show: 999 }, { show: '1' }, { episode: 0 }, { episode: 13 }, { episode: 1.5 }, { image: null },
    ...[-1, NaN, Infinity, '1'].map((seconds) => ({ seconds })), ...bad.map((b) => ({ image: { ...pic, ...b } }))]) A.equal(await shot(p, x), false)
  const q = await makeHost(world(), { data: before, tweak: (ctx) => { delete ctx.storage } }).open()
  A.equal(await shot(q), false); A.equal(h.data, before); A.deepEqual(shots(h), [])
})
T('截图：先写图再加番，右栏独立；删除和移出用原来的撤销，保留后来状态', async () => {
  const h = makeHost(world()), p = await h.open()
  p.openShow(2); await h.idle(p)
  const save = p.ctx.saveData
  p.ctx.saveData = async (d) => { for (const n of d.notes) A.deepEqual(h.files.get(`shots/${n.id}.jpg`), jpeg); return save(d) }
  A.equal(await shot(p), true)
  const n = h.doc().notes[0], path = `shots/${n.id}.jpg`
  A.deepEqual([h.show(1).s, h.saves, n.x, n.t, n.p, p.state.id, p.state.noteTarget], ['doing', 1, '', '18:32', { w: 640, h: 360 }, 2, 1])
  A.match(lastNote(h).m, /截下了 18:32 的画面/)
  await p.noteAct(`nmenu:${n.id}`); await h.menu.at(-1).run(); A.equal(h.doc().notes.length, 0); A.ok(h.files.has(path))
  await lastNote(h).action.run(); A.deepEqual(h.doc().notes, [n])
  await p.removeShow(1); const undo = lastNote(h).action; A.equal(h.doc().notes.length, 0); A.ok(h.files.has(path))
  await p.change(core.setStatus(show(1), 'wish', 3)); await shot(p); await undo.run()
  A.equal(h.show(1).s, 'wish'); A.equal(h.doc().notes.length, 2); A.deepEqual(h.doc().notes.at(-1), n); A.ok(h.files.has(path))
  const pending = shot(p); p.openShow(2); A.equal(await pending, true); A.equal(p.state.noteTarget, null)
  const focused = { isConnected: true, focus() { p.doc.activeElement = this } }
  p.doc.activeElement = focused; p.ctx.openView = () => { p.doc.activeElement = null }
  A.equal(await shot(p), true); A.equal(p.doc.activeElement, focused)
  p.ctx.openView = () => { throw Error() }; p.ctx.notify = () => { throw Error() }
  A.equal(await shot(p), true); A.equal(h.doc().notes.length, 5)
})
T('截图：写图、读记录、超上限和结果未知', async () => {
  for (const failure of ['image', 'loadFails', 'unreadable', 'huge', 'saveFails']) {
    const data = seed({ 1: REC('doing', 1) }, failure === 'huge' ? [{ id: 'old', show: 1, x: 'x'.repeat(500 * 1024) }] : [])
    const h = makeHost(world(), { data }), p = await h.open()
    if (failure === 'image') p.ctx.storage.write = async () => { throw Error() }
    h[failure] = true
    A.equal(await shot(p), false); A.equal(h.data, data); A.equal(shots(h).length, failure === 'saveFails' ? 1 : 0)
    if (failure === 'saveFails') A.match(lastNote(h).m, /检查/)
    if (failure === 'unreadable') { h.unreadable = false; A.equal(await shot(p), false); A.equal(shots(h).length, 0) }
  }
})
T('截图和文字按集数、时间、写入时间倒排，单张异常不妨碍其他行；只给可跳时间按钮', async () => {
  const a = crypto.randomUUID(), b = crypto.randomUUID()
  const data = seed({ 1: REC('doing', 1) }, [[a, 1, '07:52', 3], ['bad/id', 1, '18:32', 1], ['all', 0, '11:20', 2], [b, 1, '13:25', 2], ['txt', 1, '13:25', 9]].map(([id, ep, t, at]) => ({ id, show: 1, ep, t, at, x: '字', p: id === 'txt' ? undefined : { w: id === b ? -1 : 2, h: 1 } })))
  const h = makeHost(world(), { data }), p = await h.open(); p.state.id = 1
  const rows = () => p.notesPage().filter((x) => x.k.startsWith('note:'))
  A.deepEqual(rows().map((x) => x.k), ['bad/id', 'txt', b, a, 'all'].map((x) => `note:${x}`))
  A.equal(rows().filter((x) => x.html.includes('data-act="zoom"')).length, 1)
  let seek = null
  p.win.addEventListener('filifili:player', ({ detail }) => Object.assign(detail, { play() {}, seek }))
  A.ok(!rows().some((x) => x.html.includes('ntime:')))
  seek = () => {}; A.equal(rows().filter((x) => x.html.includes('ntime:')).length, 4)
  p.ctx.storage.url = () => { throw Error() }; A.match(rows()[3].html, /截图不在/)
})
T('截图：分番保存草稿，手填时间或集数各自优先，保存期间继续输入不丢字', async () => {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 1) }) }), p = await h.open(); p.state.id = 1
  const field = (kind) => ({ dataset: { in: kind }, value: '' }), note = field('note'), time = field('time')
  const root = { querySelector: (s) => s.includes('time') ? time : note }, type = (el, v) => { el.value = v; p.noteInput(root, el) }
  A.doesNotMatch(p.notesPage().at(-1).html, /会带上/)
  p.win.addEventListener('filifili:player', ({ detail }) => { detail.now = () => ({ episode: 3, seconds: 125 }) })
  let selected
  p.ctx.ui.mountControl = (_, o) => ({ update: ({ value }) => { selected = value }, dispose() {} })
  const panel = { querySelector: () => ({}) }
  p.notesPage().at(-1).live(panel)
  type(time, '01:12'); type(note, '草稿'); A.equal(p.drafts.get(1).ep, 3); A.equal(time.value, '01:12'); p.notesPage().at(-1).sync(panel); A.equal(selected, '3')
  type(time, ''); type(note, ''); p.drafts.set(1, { ep: 2, manualEp: true }); type(note, '手选')
  p.openShow(2); await h.idle(p); A.equal(p.drafts.get(2), undefined)
  await shot(p); A.equal(p.drafts.get(1).ep, 2); A.equal(time.value, '02:05')
  const saving = p.addNote(root); type(note, '下一条'); await saving
  A.equal(p.drafts.get(1).x, '下一条'); A.equal(h.doc().notes.at(-1).x, '手选')
})
const dir = `Plugins/${APP.id}`, md = `${dir}/甲番.md`
async function pictured() {
  const h = makeHost(world(), { data: seed({ 1: REC('doing', 1) }) }), p = await h.open()
  await shot(p); await shot(p, { seconds: 5 })
  return { h, p, ids: h.doc().notes.map((x) => x.id) }
}
T('截图整理进智库：先读齐两张图、选空目录、写图、独占建文；同名打开和取消零写入', async () => {
  const { h, p, ids } = await pictured()
  h.vault.set(`${dir}/甲番 截图/留着.jpg`, jpeg)
  await p.toVault(1)
  const paths = ids.map((id) => `${dir}/甲番 截图 2/${id}.jpg`)
  A.deepEqual(h.vaultLog, [...ids.map((id) => `read:shots/${id}.jpg`), `stat:${md}`, `stat:${dir}/甲番 截图`, `stat:${dir}/甲番 截图 2`, ...paths.flatMap((path) => [`stat:${path}`, `writeBytes:${path}`]), `writeFileScoped:${md}`])
  const body = h.vault.get(md); A.ok(body.indexOf(ids[1]) < body.indexOf(ids[0])); A.ok(body.includes(`![](甲番%20截图%202/${ids[0]}.jpg)\n\n**18:32**`))
  A.equal(p.encodeDest('%#| ()<>'), '%25%23%7C%20%28%29%3C%3E')
  for (const i of [0, 1]) {
    h.vaultLog.length = 0; await p.toVault(1); await h.dialogs.at(-1).actions[i].run?.()
    A.deepEqual(h.vaultLog.map((s) => s.split(':')[0]), ['read', 'read', 'stat'])
  }
  h.beforeCreate = (path) => { if (path.endsWith(' 2.md')) h.vault.set(path, '先到') }
  await h.dialogs.at(-1).actions[2].run()
  A.equal(h.vault.get(md), body); A.equal(h.vault.get(`${dir}/甲番 2.md`), '先到')
  const copy = h.vault.get(`${dir}/甲番 3.md`)
  for (const id of ids) { A.ok(copy.includes(`甲番%203%20截图/${id}.jpg`)); A.ok(h.vault.has(`${dir}/甲番 3 截图/${id}.jpg`)) }
})
T('截图整理：双窗口共用导出锁；在线、旧宿主、缺图和独占图片写入', async () => {
  const { h, p } = await pictured(), q = await h.open({ search: '?window=popout' })
  await Promise.all([p.toVault(1), q.toVault(1)])
  A.equal(h.vault.size, 3); A.equal(h.dialogs.length, 1)
  for (const mode of ['online', 'noBytes', 'missing', 'commit', 'legacy']) {
    const { h, p, ids } = await pictured(), app = p.ctx.app
    if (mode === 'online') app.vaultKind = 'online'
    if (mode === 'noBytes') delete app.writeBytes
    if (mode === 'missing') h.files.delete(`shots/${ids[0]}.jpg`)
    if (mode === 'legacy') delete app.writeFileScoped
    if (mode === 'commit') app.commitBytes = async (path, bytes, opts) => { A.deepEqual(opts, { expected: null, root: h.root }); h.vault.set(path, bytes); return { ok: true } }
    await p.toVault(1)
    A.ok(h.vault.has(md)); A.ok(h.vaultLog.at(-1).startsWith(mode === 'legacy' ? 'writeFile:' : 'writeFileScoped:'))
    if (mode === 'online' || mode === 'noBytes') { A.match(lastNote(h).m, /只写了文字/); A.equal(h.vault.size, 1) }
    if (mode === 'missing') A.match(lastNote(h).m, /少了 1 张/)
    if (mode === 'commit') A.ok(!h.vaultLog.some((s) => s.startsWith('writeBytes:')))
  }
})
T('截图整理：切库、写到一半、建文结果不明、打开失败都不回收', async () => {
  for (const mode of ['stat', 'image', 'partial', 'unknown', 'open', 'notice', 'occupied', 'dialog']) {
    const { h, p } = await pictured(), vault = h.vault, app = p.ctx.app
    if (mode === 'stat') h.afterStat = (path) => { if (path.endsWith('.jpg')) h.root = '/other' }
    if (mode === 'image') h.afterImage = (path) => { h.root = '/other'; h.vault.set(path, '原图') }
    if (mode === 'partial') h.afterImage = () => { throw Error() }
    if (mode === 'unknown') app.writeFileScoped = async (path, body) => { h.vault.set(path, body); throw Error() }
    if (mode === 'open') app.openNote = () => { throw Error() }
    if (mode === 'notice') { h.files.delete(shots(h)[0]); p.ctx.notify = () => { throw Error() } }
    if (mode === 'occupied') {
      const target = `${dir}/甲番 截图/${h.doc().notes[0].id}.jpg`
      h.afterStat = (path) => { if (path === `${dir}/甲番 截图`) vault.set(target, '原图') }
    }
    if (mode === 'dialog') vault.set(md, '原文')
    await p.toVault(1)
    if (mode === 'dialog') {
      h.root = '/other'; const actions = h.dialogs.at(-1).actions
      await actions[1].run(); await actions[2].run(); A.equal(h.vault.size, 0); A.ok(!h.opened.includes(md))
    }
    A.ok(!h.vaultLog.some((s) => s.startsWith('trash:')))
    if (mode === 'stat') A.equal(h.vault.size + vault.size, 0)
    if (mode === 'notice') { A.equal(vault.size, 2); A.ok(vault.has(md)) }
    if (mode === 'image' || mode === 'occupied') A.deepEqual([...h.vault.values()], ['原图'])
    if (['image', 'partial', 'unknown'].includes(mode)) A.match(lastNote(h).m, /\/vault.*Plugins\/filifili\/甲番 截图/)
    if (['open', 'unknown'].includes(mode)) { A.equal(vault.size, 3); A.doesNotMatch(lastNote(h).m, /没有写成/) }
  }
})
const orphanFile = 'cache/shot-orphans.json', day = 86400000
function orphanHost() {
  const id = crypto.randomUUID(), path = `shots/${id}.jpg`, now = Date.now(), old = now - 8 * day
  const h = makeHost(world(), { data: seed({}), now })
  h.files.set(path, jpeg); h.fileTimes.set(path, old); h.files.set(orphanFile, JSON.stringify({ [id]: old }))
  return { h, id, path }
}
T('截图清理：主窗一次，首次无引用重新计时，回归引用清掉标记，必须超过七天', async () => {
  const { h, id, path } = orphanHost()
  const q = await h.open({ search: '?window=settings' }); A.ok(h.files.has(path)); q.stop()
  h.files.set(orphanFile, '{')
  const p = await h.open(); A.equal(JSON.parse(h.files.get(orphanFile))[id], h.now)
  h.now += 8 * day; await p.cleanShots(); A.ok(h.files.has(path)); p.stop()
  h.data = seed({}, [{ id: id.toUpperCase() }]); (await h.open()).stop(); A.deepEqual(JSON.parse(h.files.get(orphanFile)), {})
  h.data = seed({}); (await h.open()).stop(); h.now += 7 * day; (await h.open()).stop(); A.ok(h.files.has(path))
  h.now++; await h.open(); A.ok(!h.files.has(path))
})
T('截图清理：拒绝非本插件文件、近照、空或损坏记录、读取失败、阻断和失效的窗口', async () => {
  for (const mode of ['null', 'bad', 'new', 'loadFails', 'unreadable', 'listFails', 'cacheFails', 'fresh', 'folder', 'blocked', 'stop', 'writeFails', 'secondNull', 'secondBad', 'secondNew', 'secondFail', 'secondBroken', 'secondRef']) {
    const { h, id, path } = orphanHost()
    if (mode === 'fresh') h.fileTimes.set(path, h.now)
    if (mode === 'null') h.data = null
    if (mode === 'bad') h.data = '{}'
    if (mode === 'new') h.data = '{"v":2}'
    h[mode] = true
    h.tweak = (ctx) => {
      const { list, write } = ctx.storage, load = ctx.loadData
      ctx.storage.list = async (dir) => {
        if (dir !== 'shots') return list(dir)
        if (mode === 'blocked') ctx.probe.state.blocked = 'damaged'
        if (mode === 'stop') p.stop()
        if (mode === 'folder') return [{ name: id + '.jpg', kind: 'folder', mtime: 1 }]
        return list(dir)
      }
      ctx.storage.write = async (k, v) => { if (k === orphanFile && mode === 'writeFails') throw Error(); return write(k, v) }
      let calls = 0
      ctx.loadData = async () => {
        if (++calls !== 3) return load()
        if (mode === 'secondFail') throw Error()
        if (mode === 'secondBroken') throw Object.assign(Error(), { code: 'plugin-data-unreadable' })
        return ({ secondNull: null, secondBad: {}, secondNew: { v: 2 }, secondRef: { ...core.blank(), notes: [{ id }] } })[mode] ?? (mode === 'secondNull' ? null : load())
      }
    }
    const p = h.boot(); await p.boot; await p.idle(); A.ok(h.files.has(path), mode); p.stop()
  }
  const { h, path, id } = orphanHost(), other = ['cover.jpg', 'holiday.2025.jpg', id.toUpperCase() + '.jpg', id + '.png', id + '.jpg.jpg', 'more/' + id + '.jpg']
  for (const x of other) { h.files.set('shots/' + x, jpeg); h.fileTimes.set('shots/' + x, 1) }
  await h.open(); A.ok(!h.files.has(path)); A.equal(shots(h).length, other.length)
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
  A.deepEqual(src.items({ query: 'ots' }).map((r) => r.key), ['2', 'loading', 'all']); h.locale = 'en'; A.deepEqual(src.items({ query: '  ' }).map((r) => r.title), ['Schedule', 'Catalog', 'Otsu', 'Ko', 'Hei'])
  A.deepEqual(src.itemMenu({ key: '2' }).map((x) => x.id), ['next', 'remove']); A.deepEqual(src.itemMenu({ key: 'week' }), []); await src.itemMenu({ key: '2' })[0].run(); A.equal(h.show(2).p, 3)
})

T('返回：目录和搜索结果各自保留，左栏切页再退不绕圈，不重新请求', async () => {
  const b = world(), p = await makeHost(b).open(), src = p.ctx.sources.list
  src.open({ key: 'catalog' })
  await p.findShows(false, p.reviseCatalog({ q: '番', tag: '原创', sort: 'rank', season: '2025-2' }))
  p.scroll(321); p.openShow(1); p.openShow(1)
  A.equal(p.trail.length, 2); A.equal(p.trail.at(-1).scroll, 321)
  A.match(p.detailPage()[0].html, /搜索结果/)
  p.openShow(2); A.match(p.detailPage()[0].html, /甲番/)
  tell(p, 'open', { show: 2, returning: true }); A.equal(p.trail.length, 3)
  src.open({ key: 'week' }); src.open({ key: 'catalog' })
  await p.findShows(false, p.reviseCatalog({ q: '乙', tag: '' }))
  await sleep(40)
  const n = b.calls.length
  for (const page of ['week', 'detail', 'detail', 'catalog']) {
    p.goBack(); A.equal(p.state.page, page)
  }
  const { q, items, tag, sort, season, phase } = p.state.cat
  A.deepEqual([q, items, tag, sort, season, phase], ['番', [1, 2, 3], '原创', 'rank', '2025-2', 'ok'])
  p.goBack(); p.goBack(); A.equal(p.state.page, 'week'); A.equal(p.trail.length, 0)
  A.equal(b.calls.length, n); p.stop()
})
T('返回：最多三十层，同一部不重复，退到底回时间表', async () => {
  const p = await makeHost(world()).open()
  for (let id = 1; id <= 35; id++) { p.state.busy.add(id); p.openShow(id); p.openShow(id) }
  A.equal(p.trail.length, 30)
  for (let id = 34; id >= 5; id--) { p.goBack(); A.equal(p.state.id, id) }
  p.goBack(); A.equal(p.state.page, 'week'); p.stop()
})
T('返回：加了第一部也能回到展开过的全部时间表，不改偏好', async () => {
  const h = makeHost(world()), p = await h.open()
  p.state.openDays.add(4)
  p.openShow(1); await p.mark(1, 2)
  p.goBack(); A.equal(p.scope(), 'all'); A.ok(p.state.openDays.has(4))
  A.equal(h.ls.get(`plugin.${APP.id}.scope`), undefined)
  p.openShow(1); p.ctx.sources.list.open({ key: 'week' }); A.equal(p.scope(), 'mine')
  p.stop()
})
T('左栏搜索：防抖、换字中止、结果去重、缓存、目录复用，提示行不跳页', async () => {
  const b = world(), h = makeHost(b, { data: seed({ 1: REC('doing', 2) }) })
  for (let i = 4; i < 15; i++) b.add(i, '番 ' + i, 'Show ' + i)
  const p = await h.open(), src = p.ctx.sources.list, items = (query) => src.items({ query })
  const sent = [], fetch = b.fetch, delays = []
  let release, started, notices = 0
  const pending = new Promise((r) => { started = r })
  h.onTimer = (ms) => delays.push(ms)
  src.subscribe(() => notices++)
  b.fetch = async (url, opts) => {
    if (url.includes('/search/')) {
      const word = JSON.parse(opts.body).keyword
      sent.push({ word, signal: opts.signal })
      if (word === '甲') await new Promise((r) => { release = r; started() })
    }
    return fetch(url, opts)
  }
  items('甲番'); for (let i = 0; i < 10; i++) items('甲')
  src.items(); A.equal(notices, 0); A.equal(sent.length, 0)
  A.deepEqual(delays, [400, 400])
  src.open({ key: 'loading' }); A.equal(h.opened.length, 0)
  await pending; A.deepEqual(sent.map((x) => x.word), ['甲'])
  items(' 番 '); A.ok(sent[0].signal.aborted)
  await new Promise((done) => {
    const unsub = src.subscribe(() => { if (p.sidebar.cache.has('番')) { unsub(); done() } })
  })
  release(); await h.idle(p)
  const rows = items('番')
  A.ok(notices > 0); A.equal(rows[0].group, '在看')
  A.deepEqual(rows.filter((x) => x.group === '全部番剧').map((x) => x.key), ['2', '3', '4', '5', '6', '7', '8', '9', 'all'])
  src.open(rows[1]); A.equal(p.state.id, 2); p.goBack()
  items('  '); src.open(items('番').at(-1)); A.equal(p.state.page, 'catalog')
  A.equal(p.state.cat.q, '番'); A.equal(p.state.cat.items.length, 14)
  await h.idle(p); A.equal(sent.length, 2); A.equal(h.saves, 0); p.stop()
})
T('左栏搜索：离线点重试、没搜到、限流、缓存有上限', async () => {
  const b = world(), p = await makeHost(b).open(), src = p.ctx.sources.list, items = (query) => src.items({ query })
  const search = async (q, retry) => {
    if (retry) src.open(retry); else items(q)
    await new Promise((done) => {
      const unsub = src.subscribe(() => { if (items(q)[0].key !== 'loading') { unsub(); done() } })
    })
  }
  b.offline = true; await search('乙')
  const retry = items('乙')[0]; A.equal(retry.key, 'retry'); A.match(retry.title, /连不上/)
  b.offline = false; await search('乙', retry); A.equal(items('乙')[0].key, '2')
  for (let i = 0; i < 25; i++) await search('空' + i)
  A.equal(p.sidebar.cache.size, 24); A.ok(!p.sidebar.cache.has('乙'))
  const empty = items('空24')[0]; A.match(empty.title, /换个译名/); src.open(empty); A.equal(p.state.page, 'week')
  b.status = 429; await search('丙'); A.match(items('丙')[0].title, /请求太多/); p.stop()
})

// 主区只模拟可滚动高度和事件。页面里的按钮、输入框和布局由真窗口验证。
function fakePage(p) {
  const root = Object.assign(new EventTarget(), { clientHeight: 100, scrollHeight: 120, replaceChildren() {}, prepend() {}, remove() {} })
  let top = 0
  Object.defineProperty(root, 'scrollTop', { get: () => top, set: (v) => { top = Math.min(v, root.scrollHeight - root.clientHeight) } })
  let first = true
  p.doc.createElement = () => {
    if (first) { first = false; return root }
    return { dataset: {}, contains: () => false, after() {}, remove() {}, querySelector: () => ({}), querySelectorAll: () => [] }
  }
  return root
}
for (const more of [false, true]) T('16 换词立刻' + (more ? '拦住旧翻页动作' : '清卡片和分页并加载'), async () => {
  const p = await makeHost(world()).open(), root = fakePage(p)
  p.ctx.sources.list.open({ key: 'catalog' })
  p.reviseCatalog({ q: '番', phase: 'ok', items: [1, 2], next: 2, total: 3 })
  const close = p.ctx.views.main.mount({ appendChild() {} })
  Object.assign(root, { dataset: { in: 'q' }, value: '乙' })
  root.dispatchEvent(new Event('input'))
  if (more) p.act('more20')
  const c = p.state.cat
  A.deepEqual([c.q, c.phase, c.items, c.next, c.total, !!c.typing], ['乙', 'load', [], 0, 0, true])
  await sleep(50)
  A.deepEqual(p.state.cat.items, [2])
  close(); p.stop()
})
T('17 从拓展退到最近的同一部番，没找到或只切主区时保留栈', async () => {
  const p = await makeHost(world()).open()
  for (const id of [1, 2, 1, 2, 3]) { p.scroll(id * 10); p.openShow(id) }
  const before = p.trail.slice(0, 3)
  tell(p, 'open', { show: 1, returning: true })
  A.deepEqual(p.trail, before); A.equal(p.state.id, 1)
  tell(p, 'open', { show: 3, returning: true })
  A.equal(p.state.id, 3); A.deepEqual(p.trail, before)
  tell(p, 'open', { show: null, returning: true })
  A.equal(p.state.id, 3); A.deepEqual(p.trail, before)
  p.goBack(); A.equal(p.state.id, 2); p.stop()
})
for (const phase of ['err', 'ok']) T('18 同词目录没有内容时接收左栏结果 ' + phase, async () => {
  const p = await makeHost(world()).open(), src = p.ctx.sources.list
  src.open({ key: 'catalog' }); p.reviseCatalog({ q: '乙', phase, items: [], err: phase === 'err' ? Error() : null })
  p.sidebar.cache.set('乙', { shows: [show(2)], total: 1, next: 1 })
  src.open(src.items({ query: '乙' }).at(-1))
  A.deepEqual(p.state.cat.items, [2]); A.equal(p.state.cat.err, null); A.equal(p.trail.length, 1)
  p.stop()
})
for (const cancel of ['', '用户滚动', '换页', '超时']) T('19 滚动目标等待高度 ' + cancel, async () => {
  const h = makeHost(world(), { now: Date.now() }), p = await h.open(), root = fakePage(p)
  const v = p.mountPage('main', { appendChild() {} }, () => [p.page(), []], p.act)
  p.scroll(300); p.publish(); await Promise.resolve()
  A.equal(root.scrollTop, 0, '不够高时不滚到半路')
  if (cancel === '用户滚动') { root.scrollTop = 12; root.dispatchEvent(new Event('scroll')) }
  if (cancel === '换页') p.openShow(2)
  if (cancel === '超时') h.now += 3001
  await sleep(3); root.scrollHeight = 600; p.publish(); await sleep(5)
  A.equal(root.scrollTop, cancel === '用户滚动' ? 12 : cancel ? 0 : 300)
  v.off(); p.stop()
})
T('20 远程匹配到本地别名仍然按在看显示分组、进度和未读', async () => {
  const p = await makeHost(world(), { data: seed({ 1: REC('doing', 3) }) }).open(), src = p.ctx.sources.list
  const own = src.items().find((r) => r.key === '1')
  p.sidebar.cache.set('别名', { shows: [show(2), show(1, '别名'), show(1)] })
  const rows = src.items({ query: '别名' })
  A.deepEqual(rows.map((r) => r.key), ['1', '2', 'all']); A.deepEqual(rows[0], own)
  p.stop()
})
for (const key of ['all', '1']) T('21 左栏旧摘要只补缺的资料 ' + key, async () => {
  const p = await makeHost(world()).open(), src = p.ctx.sources.list
  p.remember({ id: 1, n: '新名', eps: 12, o: '', score: 8, at: Date.now() })
  p.sidebar.cache.set('旧', { shows: [{ id: 1, n: '旧名', eps: 8, o: 'Original', score: 6 }], next: 1, total: 1 })
  src.items({ query: '旧' }); src.open({ key })
  const { n, eps, o, score } = p.infoOf(1)
  A.deepEqual([n, eps, o, score], ['新名', 12, 'Original', 8]); p.stop()
})
T('22 左栏缓存和主区返回约定中英一致', () => {
  const doc = readFileSync(join(import.meta.dirname, 'README.md'), 'utf8')
  for (const pattern of [/输入新词，停 400 毫秒后查询，最近 24 个词的结果存在内存里/, /主区.*左栏.*不变/, /returning: true.*最近.*找不到/, /show: null.*不改变/, /sidebar query stays/i, /returning: true.*most recent/i]) A.ok(pattern.test(doc), String(pattern))
})
T('23 真窗口脚本在换词的同一次操作里检查旧卡片和翻页消失', () => {
  const ui = readFileSync(join(import.meta.dirname, 'test/ui.cjs'), 'utf8')
  A.ok(/dispatchEvent\(new Event\('input'[\s\S]{0,200}ffl-card[\s\S]{0,70}more20/.test(ui))
})

T('17 returning 时即便当前也开着同一部，仍从栈顶查找', async () => {
  const p = await makeHost(world()).open()
  p.openShow(1); p.openShow(2); p.openShow(1)
  tell(p, 'open', { show: 1, returning: true })
  A.deepEqual(p.trail.map((entry) => entry.page), ['week'])
  A.equal(p.state.id, 1); p.goBack(); A.equal(p.state.page, 'week'); p.stop()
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
T('快照和智库正文：截图只带标记，正文带标准 Markdown 图片，空正文可读', () => {
  const doc = { ...core.blank(), shows: { 1: REC('doing', 1) }, notes: [{ id: 'shot-1', show: 1, ep: 1, t: '18:32', x: '', p: { w: 640, h: 360 }, at: 1 }] }, snap = core.snapshot(doc, () => ({ eps: 1, list: [[1, '', '', '']] }), null, Date.now())
  A.deepEqual(snap.notes[0].hasScreenshot, true); A.equal(Object.hasOwn(snap.notes[0], 'path'), false)
  const body = (path) => core.noteBody(doc.notes, { list: [[1, '', '', '']] }, { zh: true, ep: (n) => `第 ${n} 集`, whole: '整部番' }, path)
  A.equal(body(() => 'dir/image.jpg'), '## 第 1 集\n\n![](dir/image.jpg)\n\n**18:32**\n')
  A.doesNotMatch(body(), /!\[/)
  A.equal(JSON.parse(answer({ schema: 1, shows: [{ id: 1, title: 'a', status: 'doing', watched: 0 }], notes: [{ showId: 1, text: '旧' }] })).notes[0].hasScreenshot, false)
  A.equal(JSON.parse(answer({ schema: 1, shows: [{ id: 1, title: 'a', originalTitle: '', status: 'doing', watched: 0 }], notes: [{ showId: 1, text: '', hasScreenshot: true }] })).notes[0].hasScreenshot, true)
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

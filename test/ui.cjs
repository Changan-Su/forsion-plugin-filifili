/**
 * 真界面台架：隔离的 Forsion（临时 home + 临时智库）里装上真的 main.js，点一遍，截图，核对落盘。
 *   GENESIS_DESKTOP=<已构建的 desktop 检出> node test/ui.cjs <fake|look|real>
 * fake：网络换成假 Bangumi，走完主要操作并核对磁盘。look：同一份假数据，拍亮、暗、非默认配色、中英文、最小窗口和主视图 720 宽。
 * real：连真的 Bangumi 跑时间表、目录、搜索、详情；另给 BGM_USER=<公开账号> 就试一次导入。用户名和真实返回不进仓库。
 * 截图和收据写进 .raw/。要占界面锁，在 Forsion 仓里用 .claude/skills/forsion-demo/scripts/locked-run.cjs 跑。
 */
const fs = require('fs'), path = require('path'), zlib = require('zlib')
const REPO = path.join(__dirname, '..'), { open } = require(path.join(REPO, '../../.claude/skills/forsion-demo/scripts/shoot-lib.cjs'))
const MODE = process.argv[2], REAL = MODE === 'real', ID = JSON.parse(fs.readFileSync(path.join(REPO, 'manifest.json'), 'utf8')).id
const makeBangumi = new Function(`${fs.readFileSync(path.join(__dirname, 'fake-bangumi.js'), 'utf8')};return makeBangumi`)()
const p2 = (n) => String(n).padStart(2, '0'), now = new Date(), TODAY = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`
if (!['fake', 'look', 'real'].includes(MODE)) { console.error('要写明模式：fake、look 或 real。它会打开真窗口，所以 node --test 顺手带起来时什么都不做。'); process.exit(process.env.NODE_TEST_CONTEXT ? 0 : 2) }
let failed = 0, home, vault
const check = (n, ok, d = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d === '' ? '' : `  | ${d}`}`) }
const until = async (f, ms = 10000) => { for (const end = Date.now() + ms; ;) { try { const v = await f(); if (v) return v } catch { /* 还没好 */ } if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 80)) } }

// ── 假数据：番名都是编的 ──
const b = makeBangumi(TODAY), wd = now.getDay() || 7
const NAMES = [['晨雾邮局', '朝霧郵便局', 12, 11], ['纸鸢航线', '紙鳶航路', 13, 11], ['第七码头的猫', '七番埠頭の猫', 12, 11], ['雨季观测站', '雨季観測所', 12, 11], ['星港修理铺', '星港修理店', 24, 12], ['灯塔值班表', '灯台の当番表', 12, 12], ['慢车与海', '鈍行と海', 12, 11], ['月面菜园', '月面菜園', 13, 11], ['山下的放映机', '麓の映写機', 12, 12], ['钟楼拾音', '鐘楼の音', 12, 11], ['盐湖来信', '塩湖の手紙', 12, 11], ['玻璃温室', '硝子の温室', 12, 11]]
NAMES.forEach(([cn, jp, eps, last], i) => b.add(101 + i, cn, jp, { eps, last, offset: (i % 7) + 1 - wd, score: 8.1 - i * 0.15, sum: '山谷里的邮局只在有雾的早晨开门。新来的分拣员发现，每天总有一封信的收件人是十年前的自己。' }))
for (let i = 0; i < 70; i++) b.add(300 + i, `测试番 ${i + 1}`, `テスト ${i + 1}`, { last: 11, offset: (i % 7) + 1 - wd, score: 6 })
b.add(900, '绕岛列车', '島の環状線', { eps: 1155, last: 1150, date: '2004-10-02' }); b.eps.get(900).forEach((e, i) => { e.airdate = i < 1150 ? '2026-01-01' : '' }); b.shows.get(900).off = true
b.collect('test-user', [[101, 3, 2, 5], [109, 2, 0, 9], ...Array.from({ length: 70 }, (_, i) => [300 + i, (i % 5) + 1, 3, i % 11])])
const SEED = { v: 1, shows: Object.fromEntries([[101, 'doing', 10], [102, 'doing', 9], [103, 'doing', 11], [104, 'doing', 10], [105, 'doing', 12], [106, 'doing', 11], [107, 'wish', 0], [108, 'wish', 0], [109, 'done', 12, 9]].map(([id, s, p, r], i) => [id, { s, p, ...(r ? { r } : {}), n: NAMES[id - 101][0], o: NAMES[id - 101][1], at: 1, up: 100 - i }])), notes: [{ id: 'n1', show: 101, ep: 11, t: '13:25', x: '邮车开过桥的时候雾正好散了，和第一集开头是同一个机位。', at: 1 }, { id: 'n2', show: 101, ep: 10, t: '18:06', x: '停电后只剩一盏灯，整场没有配乐。', at: 2 }], prefs: { remind: false } }
/** 一张真的 PNG 渐变图，颜色按条目分 */
function png(id) {
  const W = 100, H = 140, raw = Buffer.alloc((W * 3 + 1) * H), hue = [[214, 150, 120], [110, 160, 180], [210, 170, 90], [130, 160, 130], [130, 110, 180], [90, 120, 190]][id % 6]
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) for (let c = 0; c < 3; c++) raw[y * (W * 3 + 1) + 1 + x * 3 + c] = Math.max(0, Math.min(255, hue[c] + 50 - y * 0.9))
  const crc = (buf) => { let c = ~0; for (const v of buf) { c ^= v; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1 } return ~c >>> 0 }
  const chunk = (t, d) => { const n = Buffer.alloc(4), e = Buffer.alloc(4), body = Buffer.concat([Buffer.from(t), d]); n.writeUInt32BE(d.length); e.writeUInt32BE(crc(body)); return Buffer.concat([n, body, e]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST' }
const net = { off: false }
async function route(r) {
  const q = r.request(), u = q.url()
  if (net.off) return r.abort('internetdisconnected')
  if (q.method() === 'OPTIONS') return r.fulfill({ status: 204, headers: cors })
  if (u.includes('lain.bgm.tv')) return r.fulfill({ status: 200, contentType: 'image/png', headers: cors, body: png(Number(/(\d+)_test/.exec(u)?.[1] || 0)) })
  return r.fulfill({ status: 404, headers: cors })
}
/** 接口的假返回直接换掉窗口里的 fetch：Playwright 在 Electron 里拦不好带预检的 POST，页面读到的状态是 0 */
const answer = async (u, method, body) => { if (net.off) return null; try { const x = await b.fetch(u, { method, body }); return { status: x.status, text: await x.text() } } catch { return null } }
const patch = () => {
  if (window.__bgmOn) return
  window.__bgmOn = true; const real = window.fetch.bind(window)
  window.fetch = async (u, i = {}) => { if (String(u?.url || u).startsWith('https://lain.bgm.tv/')) { const x = await window.__cover(String(u)); if (!x) throw new TypeError('Failed to fetch'); return new Response(Uint8Array.from(atob(x), (c) => c.charCodeAt(0)), { headers: { 'Content-Type': 'image/png' } }) } if (!String(u?.url || u).startsWith('https://api.bgm.tv/')) return real(u, i); const x = await window.__bgm(String(u), i.method || 'GET', i.body); if (i.signal?.aborted) throw new DOMException('', 'AbortError'); if (!x) throw new TypeError('Failed to fetch'); return new Response(x.text, { status: x.status, headers: { 'Content-Type': 'application/json' } }) }
}
const install = (x) => {
  home = x.home; vault = x.vault; const d = path.join(home, 'plugins', ID); fs.mkdirSync(d, { recursive: true })
  for (const f of ['manifest.json', 'main.js', 'icon.png', 'icon.svg', 'spaces', 'tangu-plugins', 'README.md', 'CHANGELOG.md']) if (fs.existsSync(path.join(REPO, f))) fs.cpSync(path.join(REPO, f), path.join(d, f), { recursive: true })
  if (MODE === 'look') { fs.mkdirSync(path.join(home, 'plugins-data'), { recursive: true }); fs.writeFileSync(path.join(home, 'plugins-data', `${ID}.json`), JSON.stringify(SEED)) }
}
const disk = () => JSON.parse(fs.readFileSync(path.join(home, 'plugins-data', `${ID}.json`), 'utf8'))

;(async () => {
  const s = await open({ dir: REPO, tag: `filifili-${MODE}`, space: 'amadeus', beforeLaunch: install, settle: 700 }), { win, app } = s
  win.setDefaultTimeout(8000); const T0 = Date.now(), logs = []
  win.on('console', (m) => { if (m.type() === 'error') logs.push(m.text().slice(0, 240)) })
  if (!REAL) { const c = app.context(); await c.route(/https:\/\/(api|lain)\.bgm\.tv\//, route); await c.exposeFunction('__bgm', answer); await c.exposeFunction('__cover', (u) => (net.off ? null : png(Number(/(\d+)_test/.exec(u)?.[1] || 0)).toString('base64'))); await c.addInitScript(patch); for (const w of app.windows()) await w.evaluate(patch) }
  const go = async () => { await win.locator(`.rb-slot[data-id*="${ID}"] .rb-space, button[aria-label="Filifili"]`).first().click(); await win.waitForSelector('.ffl-main', { timeout: 9000 }) }
  const main = win.locator('.ffl-main'), notes = win.locator('.ffl-notes'), row = (t) => win.locator('.t2sw').filter({ visible: true }).getByText(t, { exact: true }).first()
  const act = (a) => win.locator(`.ffl [data-act="${a}"]`).first().click(), menu = (t) => win.locator('.ctx-menu').getByText(t, { exact: true }).last().click()
  const fits = async (n) => { const v = await s.ev(() => [...document.querySelectorAll('.ffl')].filter((e) => e.offsetParent).map((e) => [e.className, e.scrollWidth, e.clientWidth, ...[...e.querySelectorAll('.ffl-col,.ffl-ep,.ffl-head,.ffl-find,.ffl-tools,.ffl-pg,.ffl-dh,.ffl-row')].filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.className)])); check(`${n}：不横着滚、没有东西被挤出去`, v.every((x) => x[1] <= x[2] + 1 && x.length === 3), JSON.stringify(v)) }
  const still = async (n) => { const v = await s.ev(() => { const r = document.scrollingElement, H = innerHeight; if (r.scrollHeight <= H && document.body.scrollHeight <= H) return []; return [`${r.scrollHeight}/${H}`, ...[...document.querySelectorAll('body *')].filter((e) => { const b = e.getBoundingClientRect(); return b.height && b.bottom > H + 1 && !e.closest('.ffl') }).slice(0, 6).map((e) => `${e.tagName}.${String(e.className).slice(0, 60)}`)] }); check(`${n}：整个窗口没有滚动条`, !v.length, JSON.stringify(v)) }
  const quiet = () => until(async () => !(await win.locator('.ntf').count()), 15000)
  /** 从时间表的铃铛进设置，应该直接落在本插件那一页 */
  const settings = async () => { await go(); await row('时间表').click(); await quiet(); await act('remind'); const sp = await until(async () => { for (const w of app.windows()) if (await w.locator('.settings-main').count().catch(() => 0)) return w }); sp.setDefaultTimeout(8000); await sp.getByText('几点提醒').first().waitFor(); return sp }
  try {
    await go()
    if (MODE === 'fake') {
      check('刚装好时时间表直接显示全部', await until(async () => (await main.locator('.ffl-card').count()) > 5)); check('留着从 Bangumi 导入', (await main.locator('[data-act=import]').count()) === 1); check('什么都没做就不写数据', !fs.existsSync(path.join(home, 'plugins-data', `${ID}.json`))); await s.shot('fake-empty')
      await row('目录').click(); check('目录列出当季', await until(async () => (await main.locator('.ffl-card').count()) === 20)); check('封面显示出来了', await until(() => s.ev(() => ((v) => v.length === 6 && v.every((i) => i.naturalWidth > 0))([...document.querySelectorAll('.ffl-card img')].slice(0, 6)))))
      await act('more20'); check('再看 20 部', await until(async () => (await main.locator('.ffl-card').count()) === 40))
      const sidebar = win.locator('.t2sw:visible .t2sw-plug-toolbar .t2s-search input').first()
      const top = await main.evaluate((el) => { el.scrollTop = 260; return el.scrollTop })
      await sidebar.fill('月面'); await row('月面菜园').waitFor()
      check('左栏搜到没加过的番', await row('全部番剧').isVisible() && await row('在目录里看全部结果').isVisible())
      await s.shot('fake-sidebar-search'); await row('月面菜园').click()
      await main.locator('h2').filter({ hasText: '月面菜园' }).waitFor()
      check('返回按钮写着来处', await main.locator('[data-act=back]').innerText() === '目录')
      await s.shot('fake-detail-back'); await act('back')
      check('回到原来 40 部的目录，滚动和左栏搜索字都还在', await until(async () => (await main.locator('.ffl-card').count()) === 40 && (await sidebar.inputValue()) === '月面' && top > 0 && Math.abs(await main.evaluate((el) => el.scrollTop) - top) < 2))
      await row('在目录里看全部结果').click(); await main.locator('[data-in=q]').waitFor()
      await main.locator('.ffl-card').filter({ hasText: '月面菜园' }).click()
      await act('back'); check('回到目录里的搜索结果', await until(async () => (await main.locator('[data-in=q]').inputValue()) === '月面' && (await main.locator('.ffl-card').count()) === 1))
      check('目录换词后旧卡片和翻页立即消失', await main.locator('[data-in=q]').evaluate(async (input) => {
        const view = input.closest('.ffl-main')
        if (!view.querySelector('.ffl-card')) return false
        input.value = '晨雾'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await Promise.resolve()
        return !view.querySelector('.ffl-card, [data-act=more20]') && view.textContent.includes('正在搜')
      }))
      await main.dispatchEvent('mousedown', { button: 3 })
      check('鼠标后退回到之前的目录', await until(async () => (await main.locator('.ffl-card').count()) === 40 && (await main.locator('[data-in=q]').inputValue()) === ''))
      await sidebar.fill('')
      const q = main.locator('[data-in=q]'); await q.click(); await win.keyboard.type('没有这部', { delay: 30 }); check('搜不到说清楚', await until(() => main.getByText('没有找到「没有这部」').count())); check('打字时焦点没丢', await q.evaluate((e) => e === document.activeElement)); await q.fill('晨雾'); await until(async () => (await main.locator('.ffl-card').count()) === 1); await main.locator('.ffl-card').click()
      check('详情页有分集', await until(async () => (await main.locator('.ffl-ep').count()) === 12)); await act('track:doing'); check('加入在看落盘', await until(() => disk().shows[101].s === 'doing')); check('左栏出现这部番', await until(() => row('晨雾邮局').count()))
      await s.ev(() => { const i = document.createElement('i'); i.dataset.guest = '1'; document.querySelector('.ffl-src').append(i) })
      await act('mark:10'); check('点第 10 集 = 看到第 10 集', await until(() => disk().shows[101].p === 10)); check('前面的都打勾', (await main.locator('.ffl-ep.ffl-seen').count()) === 10)
      const src = await s.ev(() => { const e = document.querySelector('.ffl-src'); return { ...e.dataset, guest: !!e.querySelector('[data-guest]'), h: Math.round(e.getBoundingClientRect().height) } }); check('片源的挂接位置写着番剧和下一集，重画后插进来的还在', src.showId === '101' && src.nextEpisode === '11' && src.guest, JSON.stringify(src))
      await s.ev(() => document.querySelector('[data-guest]').remove()); check('没人插东西时看不出空位', (await s.ev(() => document.querySelector('.ffl-src').getBoundingClientRect().height)) === 0)
      await win.getByRole('button', { name: '撤销' }).last().click(); check('撤销回到之前', await until(() => disk().shows[101].p === 0)); await act('mark:10'); await until(() => disk().shows[101].p === 10)
      const engine = path.join(home, 'tangu/plugin-data', ID), { load } = await import(require('url').pathToFileURL(path.join(REPO, `tangu-plugins/${ID}-tools/dist/index.mjs`))); check('工具读得到界面写的那份', await until(async () => (await load(engine)).snap?.shows[0]?.watched === 10), JSON.stringify(await load(engine)).slice(0, 160))
      await act('rate'); await menu('9'); check('打分', await until(() => disk().shows[101].r === 9)); await act('bell'); check('关掉这部的提醒', await until(() => disk().shows[101].bell === false)); await act('bell'); await until(() => disk().shows[101].bell === true)
      await main.locator('.ffl-status button').first().click(); await win.getByRole('option', { name: '搁置' }).first().click(); check('换状态', await until(() => disk().shows[101].s === 'hold')); await main.locator('.ffl-status button').first().click(); await win.getByRole('option', { name: '在看' }).first().click(); await until(() => disk().shows[101].s === 'doing')
      await act('menu'); await menu('观看笔记'); await notes.waitFor(); await notes.locator('[data-in=time]').fill('13：25'); await notes.locator('[data-in=note]').click(); await win.keyboard.type('雾正好散了'); await act('mark:11'); check('写到一半改进度，字还在', (await notes.locator('[data-in=note]').inputValue()) === '雾正好散了')
      await notes.locator('[data-in=note]').click(); await win.keyboard.press('Enter'); check('回车记下一条', await until(() => disk().notes[0]?.x === '雾正好散了' && disk().notes[0].t === '13:25'), JSON.stringify(disk().notes)); check('记下后框清空', await until(async () => (await notes.locator('[data-in=note]').inputValue()) === ''))
      await notes.locator('[data-in=time]').fill('99'); await notes.locator('[data-in=note]').fill('x'); await notes.getByRole('button', { name: '记下' }).click(); await s.sleep(300); check('时间写错不存，字留着', disk().notes.length === 1 && (await notes.locator('[data-in=note]').inputValue()) === 'x'); await notes.locator('[data-in=time]').fill(''); await notes.locator('[data-in=note]').fill('')
      await still('写完笔记'); await s.shot('fake-note-new'); await quiet(); await notes.locator('[data-act^="nmenu"]').click(); await menu('编辑'); await notes.locator('[data-in=etext]').fill('改过的字'); await notes.getByRole('button', { name: '存下' }).click(); check('改一条', await until(() => disk().notes[0].x === '改过的字')); await s.shot('fake-notes')
      const md = path.join(vault, `Plugins/${ID}/晨雾邮局.md`); await act('tonote'); check('整理成一篇笔记', await until(() => fs.existsSync(md)), fs.existsSync(md) ? JSON.stringify(fs.readFileSync(md, 'utf8')) : '没写出来'); check('写好后直接打开', await until(() => win.locator('.dv-tab, [role=tab]').filter({ hasText: '晨雾邮局' }).count())); await s.sleep(900); await s.shot('fake-vault-note')
      fs.appendFileSync(md, '\n用户后来写的\n'); await go(); await until(() => main.count()); await row('晨雾邮局').click(); if (!(await notes.count())) { await act('menu'); await menu('观看笔记') } await act('tonote'); check('同名先问', await until(() => win.getByText('已经有一篇《晨雾邮局》了').count())); await s.shot('fake-exists'); await win.getByRole('button', { name: '另存一篇' }).click(); check('另存一篇，原来那篇没动', await until(() => fs.existsSync(md.replace('.md', ' 2.md')) && fs.readFileSync(md, 'utf8').includes('用户后来写的')))
      await go(); await row('时间表').click(); const before = disk().shows[101]
      const sp = await settings(); await s.sleep(500); await sp.screenshot({ path: path.join(REPO, '.raw/fake-settings.png') })
      await sp.locator('input[placeholder="用户名"]').fill('test-user'); await sp.getByRole('button', { name: '读取' }).click(); check('设置窗里导入：先给预览', await until(() => sp.getByText(/共 72 部。新加 71 部，1 部已经在你的列表里/).count())); await sp.screenshot({ path: path.join(REPO, '.raw/fake-import.png') }); await sp.getByRole('button', { name: '加入 71 部' }).click()
      check('导入落盘，已有的没动', await until(() => Object.keys(disk().shows).length === 72) && JSON.stringify(disk().shows[101]) === JSON.stringify(before)); check('主窗口自己跟上', await until(() => row('山下的放映机').count()))
      await sp.locator('select').filter({ hasText: '当天 20:00' }).selectOption('00:00'); check('改提醒时间', await until(() => disk().prefs.remindAt === '00:00')); await sp.close().catch(() => {})
      check('到点弹一条', await until(() => win.getByText(/今天有 \d+ 部更新/).count(), 45000)); await s.shot('fake-remind'); await win.getByRole('button', { name: '看看' }).first().click(); await s.sleep(800); await s.shot('fake-week-all-mine')
      net.off = true; await win.reload(); await win.waitForSelector('.rb-space'); await go(); check('重启后、断网时列表和进度都在', await until(() => row('晨雾邮局').count()) && await until(() => main.locator('.ffl-card').count())); await s.sleep(1500); check('重启后不重复提醒', !(await win.getByText(/今天有 \d+ 部更新/).count()))
      await act('refresh'); check('断网时说明白，照样显示上次的', await until(() => main.getByText(/连不上 Bangumi。下面是今天/).count())); await s.shot('fake-offline'); await row('晨雾邮局').click(); await until(() => main.locator('.ffl-ep').count()); check('断网时封面还在', await until(() => s.ev(() => ((i) => i?.naturalWidth > 0 && !i.src.includes('bgm.tv'))(document.querySelector('.ffl-big img'))))); const p = disk().shows[101].p; await act(`mark:${p - 2}`); check('断网时能改进度', await until(() => disk().shows[101].p === p - 2))
      await row('目录').click(); check('断网时目录说明白', await until(() => main.getByText('目录要联网才能看').count())); await s.shot('fake-cat-offline'); net.off = false
      fs.writeFileSync(path.join(home, 'plugins-data', `${ID}.json`), '{"v":1,"sho'); await win.reload(); await win.waitForSelector('.rb-space'); await go(); check('记录坏了：停住说明，不画成空的', await until(() => main.getByText('读不出来，所以先停住').count()) && !(await main.getByText('还没有在追的番').count())); await s.shot('fake-damaged'); check('坏文件一个字没动', fs.readFileSync(path.join(home, 'plugins-data', `${ID}.json`), 'utf8') === '{"v":1,"sho')
    }
    if (MODE === 'look') {
      await until(async () => (await main.locator('.ffl-card').count()) === 6 && s.ev(() => [...document.querySelectorAll('.ffl-card img')].every((i) => i.naturalWidth))); await until(async () => /11 \/ 12/.test(await win.locator('.t2sw').filter({ visible: true }).innerText())); await s.sleep(600); await s.shot('look-week'); await fits('时间表')
      await main.getByRole('tab', { name: '全部' }).or(main.getByRole('radio', { name: '全部' })).or(main.getByRole('button', { name: '全部', exact: true })).first().click(); await s.sleep(700); await s.shot('look-week-all'); await fits('全部时间表')
      await row('目录').click(); await until(async () => (await main.locator('.ffl-card').count()) === 20); await s.sleep(600); await s.shot('look-cat'); await fits('目录'); await row('晨雾邮局').click(); await until(async () => (await main.locator('.ffl-ep').count()) === 12); await s.sleep(500); await s.shot('look-detail'); await fits('详情')
      await s.setTheme('dark'); await s.shot('look-detail-dark'); await s.setTheme('zhi'); await s.shot('look-detail-zhi'); await row('时间表').click(); await s.sleep(400); await s.shot('look-week-zhi'); await s.setTheme('dark'); await s.shot('look-week-dark'); await s.setTheme('light')
      await row('晨雾邮局').click(); await act('menu'); await s.sleep(300); await s.shot('look-menu', { park: false }); await menu('观看笔记'); await notes.waitFor(); await s.sleep(700); await s.shot('look-notes'); await fits('详情加右栏')
      const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => { const x = BrowserWindow.getAllWindows()[0]; x.setMinimumSize(300, 300); x.setContentSize(w, h) }, [w, h])
      const inside = async (n) => { const v = await s.ev(() => [innerWidth, ...[...document.querySelectorAll('.ffl')].filter((e) => e.offsetParent).map((e) => Math.round(e.getBoundingClientRect().right))]); check(`${n}：没有被窗口右缘切掉`, v.slice(1).every((x) => x <= v[0] + 1), JSON.stringify(v)) }
      const wide = () => s.ev(() => document.querySelector('.ffl-main').clientWidth)
      await size(880, 900); await s.sleep(1200); await s.shot('look-880-notes'); await fits('最小窗口、右栏开着'); console.log('NOTE 最小窗口 [窗口宽, 各栏右缘]：界面放大到 110% 时宿主各栏的最小宽度之和会超出窗口一点', await s.ev(() => JSON.stringify([innerWidth, ...[...document.querySelectorAll('.ffl')].map((e) => Math.round(e.getBoundingClientRect().right))]))); await row('时间表').click(); await s.sleep(500); await s.shot('look-880-week'); await fits('最小窗口的时间表')
      // 主视图 720 宽：窗口宽度按差多少补，右栏一直开着
      for (let k = 0, w = 1300; k < 4 && Math.abs((await wide()) - 720) > 6; k++) { await size(w, 900); await s.sleep(700); w += Math.round((720 - (await wide())) * 1.1) }
      check('主视图调到了 720 宽', Math.abs((await wide()) - 720) <= 6, String(await wide())); await s.shot('look-main720-week'); await fits('主视图 720：时间表'); await inside('主视图 720：时间表'); await row('目录').click(); await until(async () => (await main.locator('.ffl-card').count()) === 20); await s.shot('look-main720-cat'); await fits('主视图 720：目录'); await row('晨雾邮局').click(); await s.sleep(500); await s.shot('look-main720-detail'); await fits('主视图 720：详情'); await size(1512, 950); await s.sleep(800)
      await s.ev(() => { localStorage.setItem('tangu_locale', 'en') }); await win.reload(); await win.waitForSelector('.rb-space'); await go(); await until(async () => (await main.locator('.ffl-card').count()) > 0); await s.sleep(1200); await s.shot('look-en-week'); await fits('英文时间表'); check('英文界面里没有中文', !/[\u4e00-\u9fff]/.test((await s.ev(() => [...document.querySelectorAll('.ffl-main .btn,.ffl-main .ffl-head,.ffl-main .ffl-sh,.ffl-main .ffl-pg,.ffl-main .ffl-mt')].map((e) => e.innerText).join(' ')))))
      await win.locator('.t2sw').getByText('朝霧郵便局', { exact: true }).first().click(); await until(() => main.locator('.ffl-ep').count()); await s.sleep(500); await s.shot('look-en-detail'); await fits('英文详情')
    }
    if (REAL) {
      check('真的时间表', await until(async () => (await main.locator('.ffl-card').count()) > 5, 25000)); await row('目录').click(); check('真的目录', await until(async () => (await main.locator('.ffl-card').count()) >= 10, 25000)); await until(() => s.ev(() => [...document.querySelectorAll('.ffl-card img')].slice(0, 12).every((i) => i.naturalWidth)), 20000); await s.shot('real-cat')
      for (let i = 0; i < 4; i++) { await main.locator('.ffl-card').nth(i).click(); await until(() => main.locator('.ffl-ep small').filter({ hasText: '月' }).count(), 60000); await act('track:doing'); const n = await main.locator('.ffl-ep:not(.ffl-fut)').count(); if (n > 2) await main.locator('.ffl-ck').nth(n - 1 - (i % 3)).click(); await s.sleep(400); if (i < 3) { await row('目录').click(); await until(async () => (await main.locator('.ffl-card').count()) >= 10) } }
      await s.sleep(800); await s.shot('real-detail'); console.log('NOTE 落盘', JSON.stringify(Object.values(disk().shows).map((x) => [x.s, x.p]))); await row('时间表').click(); check('真的「我追的」这一周有番', await until(async () => (await main.locator('.ffl-card').count()) >= 1)); check('真的封面存进了本机', await until(() => s.ev(() => ((v) => v.length > 0 && v.every((i) => i.naturalWidth > 0 && !i.src.includes('bgm.tv')))([...document.querySelectorAll('.ffl-card img')])), 30000), (await s.ev(() => document.querySelector('.ffl-card img')?.src || '')).slice(0, 60)); await s.shot('real-week')
      await main.getByRole('tab', { name: '全部' }).or(main.getByRole('radio', { name: '全部' })).or(main.getByRole('button', { name: '全部', exact: true })).first().click(); await until(() => s.ev(() => [...document.querySelectorAll('.ffl-card img')].every((i) => i.naturalWidth)), 15000); await s.shot('real-week-all')
      await row('目录').click(); await main.locator('[data-in=q]').fill('葬送的芙莉莲'); check('真的搜索', await until(async () => (await main.locator('.ffl-card').count()) > 0 && (await main.locator('.ffl-card').first().innerText()).includes('芙莉莲'), 15000)); await main.locator('.ffl-card').first().click(); check('完结的番：分集全部可标', await until(async () => (await main.locator('.ffl-ep').count()) === 28 && !(await main.locator('.ffl-fut').count()), 60000))
      if (process.env.BGM_USER) { const sp = await settings(); await sp.locator('input[placeholder="用户名"]').fill(process.env.BGM_USER); await sp.getByRole('button', { name: '读取' }).click(); const box = sp.locator('.ffl-dlg'); check('真的导入：读完给预览', await until(() => box.getByText(/读完了，共 \d+ 部/).count(), 300000), (await box.locator('p').innerText())); const had = JSON.stringify(disk().shows), n = Object.keys(disk().shows).length; await sp.getByRole('button', { name: /^加入 \d+ 部$/ }).click(); await until(() => Object.keys(disk().shows).length > n); const d = disk().shows; check('真的导入：原来的没动', Object.entries(JSON.parse(had)).every(([k, v]) => JSON.stringify(d[k]) === JSON.stringify(v))); const by = {}; for (const x of Object.values(d)) by[x.s] = (by[x.s] || 0) + 1; console.log('NOTE 导入后', JSON.stringify(by), `${(fs.statSync(path.join(home, 'plugins-data', `${ID}.json`)).size / 1024).toFixed(0)} KB`); check('左栏还能用', await until(() => row('时间表').count())) }
    }
  } catch (e) { failed++; console.log('FAIL 台架中断', String(e.stack).slice(0, 900)); await s.shot(`fail-${MODE}`).catch(() => {}) } finally {
    const odd = logs.filter((x) => /filifili|ffl-|TypeError|plugin/i.test(x)); check('控制台没有插件报错', !odd.length, odd.slice(0, 3).join(' ‖ ')); console.log(`NOTE ${MODE} ${((Date.now() - T0) / 1000).toFixed(0)} 秒`)
    await s.done().catch(() => {}); console.log(failed ? `${failed} 条没过` : '全部通过'); process.exit(failed ? 1 : 0)
  }
})()

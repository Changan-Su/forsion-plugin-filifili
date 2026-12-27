/**
 * 真模型台架：隔离的引擎 + 编造的列表，看 Agent 会不会自己用上只读工具、答得对不对、读不到时会不会说成空的。会花模型额度。
 *   node test/live.mjs --engine <构建好的 tangu-agent 检出> --out <还不存在的产物目录> [--model codex/gpt-6-luna] [--auth <provider-auth.json>]
 * 产物的形状照 tangu-agent 的 live-harness，用 harness-runs/archive.mjs add 归档。
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { APP, core, makeBangumi, makeHost, sleep } from './fake-host.mjs'
import { TOOL } from '../tangu-plugins/filifili-tools/dist/index.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2), opt = (k, d) => { const i = argv.indexOf(`--${k}`); return i < 0 ? d : argv[i + 1] }
const ENGINE = resolve(opt('engine', '')), OUT = resolve(opt('out', '')), MODEL = opt('model', 'codex/gpt-6-luna')
const AUTH = resolve(opt('auth', join(homedir(), '.forsion-dev/provider-auth.json')))
if (!opt('engine') || !opt('out') || !existsSync(join(ENGINE, 'dist/standalone/main.js')) || existsSync(OUT)) { console.error('要给 --engine（已构建）和 --out（还不存在的目录）'); process.exit(process.env.NODE_TEST_CONTEXT ? 0 : 2) }

const HOME = join(OUT, 'home'), SHARED = join(HOME, '.forsion'), TANGU = join(SHARED, 'tangu'), VAULT = join(HOME, 'Forsion/Amadeus'), WORK = join(OUT, 'workspace')
for (const d of [TANGU, VAULT, WORK]) mkdirSync(d, { recursive: true })

// ── 编造的列表，由真的 main.js 写出快照 ──
const TODAY = core.dayOf(new Date()), b = makeBangumi(TODAY), rec = (n, o, s, p, r) => ({ s, p, n, o, ...(r ? { r } : {}), at: 1, up: 1 })
b.add(101, '晨雾邮局', '朝霧郵便局', { last: 11 }).add(102, '纸鸢航线', '紙鳶航路', { eps: 13, last: 11, offset: -1 }).add(103, '第七码头的猫', '七番埠頭の猫', { last: 10, offset: -2 }).add(104, '山下的放映机', '麓の映写機', { last: 12, offset: -40 }).add(105, '月面菜园', '月面菜園', { last: 10, offset: -3 })
const NOTES = ['邮车开过桥的时候雾正好散了，和第一集开头是同一个机位。', '停电后只剩一盏灯，整场没有配乐。']
const h = makeHost(b, { data: JSON.stringify({ v: 1, shows: { 101: rec('晨雾邮局', '朝霧郵便局', 'doing', 10, 9), 102: rec('纸鸢航线', '紙鳶航路', 'doing', 9), 103: rec('第七码头的猫', '七番埠頭の猫', 'doing', 10), 104: rec('山下的放映机', '麓の映写機', 'done', 12, 8), 105: rec('月面菜园', '月面菜園', 'wish', 0) }, notes: [{ id: 'a', show: 101, ep: 11, t: '13:25', x: NOTES[0], at: 1 }, { id: 'b', show: 101, ep: 10, t: '18:06', x: NOTES[1], at: 2 }, { id: 'c', show: 102, ep: 9, t: '07:52', x: '', p: { w: 640, h: 360 }, at: 3 }], prefs: { remind: false } }) })
const w = await h.open(); await sleep(60); w.stop()
const SNAP = join(TANGU, 'plugin-data', APP.id, 'agent/list.json'), good = h.files.get('agent/list.json'); mkdirSync(dirname(SNAP), { recursive: true }); writeFileSync(SNAP, good)
if (JSON.parse(good).shows.length !== 5) throw new Error('编造的列表没写出来')
const PLUGIN = join(SHARED, 'plugins', APP.id); mkdirSync(PLUGIN, { recursive: true })
for (const f of ['manifest.json', 'main.js', 'tangu-plugins']) cpSync(join(REPO, f), join(PLUGIN, f), { recursive: true })

// ── 引擎 ──
const TOKEN = randomUUID(), LOG = join(OUT, 'engine.log'), startedAt = new Date().toISOString()
const port = await new Promise((r) => { const v = createServer(); v.listen(0, '127.0.0.1', () => { const p = v.address().port; v.close(() => r(p)) }) })
const base = `http://127.0.0.1:${port}`
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|LANG|LC_ALL|TEMP|TMP|TMPDIR|USER|LOGNAME)$/i.test(k)))
writeFileSync(join(TANGU, '.env'), ''); writeFileSync(LOG, '')
const link = join(SHARED, 'provider-auth.json'); symlinkSync(AUTH, link)
const child = spawn(process.execPath, [join(ENGINE, 'dist/standalone/main.js'), '--port', String(port), '--host', '127.0.0.1', '--data-dir', join(TANGU, 'state.db'), '--sandbox', 'auto', '--cloud-url', 'http://127.0.0.1:9', '--token', TOKEN], { env: { ...env, HOME, USERPROFILE: HOME, TANGU_HOME: TANGU, TANGU_DEFAULT_WORKSPACE: WORK, FORSION_AMADEUS_VAULT: VAULT, TANGU_BROWSER_CDP: 'off', TANGU_BROWSER_EXTENSION: '0' }, stdio: ['ignore', 'pipe', 'pipe'] })
for (const o of [child.stdout, child.stderr]) o.on('data', (d) => appendFileSync(LOG, d))
const stop = () => { rmSync(link, { force: true }); child.kill('SIGKILL') }
process.on('exit', stop)
const api = async (p, init = {}) => { const r = await fetch(base + p, { ...init, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' } }); const t = await r.text(); if (!r.ok) throw new Error(`${p} ${r.status} ${t.slice(0, 200)}`); return t ? JSON.parse(t) : null }
let health; for (let i = 0; i < 120 && !health; i++) { health = await fetch(`${base}/health`).then((r) => (r.ok ? r.json() : null), () => null); if (!health) await new Promise((r) => setTimeout(r, 250)) }
if (!health) { console.error(readFileSync(LOG, 'utf8').slice(-1500)); process.exit(1) }
const listed = await api('/agent/models'), models = Array.isArray(listed) ? listed : listed.models
rmSync(link, { force: true })
if (!models.some((m) => m.id === MODEL)) { console.error(`没有载入 ${MODEL}`); process.exit(1) }

async function run(message) {
  const t0 = Date.now(), ev = { content: '', tools: [], results: [], approvals: 0, error: null, done: false, tokens: null, ttftMs: null }
  const { runId } = await api('/agent/runs', { method: 'POST', body: JSON.stringify({ session_id: `live-shelf-${randomUUID().slice(0, 8)}`, model_id: MODEL, message, agent_config: { execMode: 'host', approvalMode: 'full-access', cwd: WORK } }) })
  const res = await fetch(`${base}/agent/runs/${runId}/events`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(300_000) })
  const dec = new TextDecoder(); let buf = '', text = ''
  try {
    outer: for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true })
      for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
        const frame = buf.slice(0, i); buf = buf.slice(i + 2)
        for (const line of frame.split('\n')) {
          if (!line.startsWith('data:')) continue
          let e; try { e = JSON.parse(line.slice(5)) } catch { continue }
          const p = e.payload || {}
          if (e.type === 'token') { ev.ttftMs ??= Date.now() - t0; text += p.content ?? p.text ?? p.token ?? p.delta ?? '' }
          else if (e.type === 'tool_call') ev.tools.push({ name: p.name, args: typeof p.arguments === 'string' ? p.arguments : JSON.stringify(p.arguments ?? {}) })
          else if (e.type === 'tool_result') ev.results.push({ name: p.name, isError: !!p.isError, text: String(p.result ?? '').slice(0, 6000) })
          else if (e.type === 'approval_request') { ev.approvals++; const id = p.approvalId || p.id || p.approval_id; if (id) await api(`/agent/runs/${p.runId || runId}/approvals/${id}`, { method: 'POST', body: JSON.stringify({ action: 'approve' }) }).catch((x) => { ev.error = String(x.message) }) }
          else if (e.type === 'error') { ev.error = String(p.message || p.error || 'error') }
          else if (e.type === 'done') { ev.done = true; ev.content = String(p.content || p.text || ''); ev.tokens = p.usage?.total_tokens ?? p.tokens ?? null; break outer }
        }
      }
    }
  } catch (x) { ev.error = String(x.message || x) }
  ev.content ||= text; ev.ms = Date.now() - t0
  return ev
}

// ── 五个问题 ──
const has = (t, x) => t.replace(/[\s*_>`]/g, '').includes(x.replace(/\s/g, ''))
const ASK = [
  ['behind', '哪些落下了', '我在追的番里哪几部落下了？各差几集？', (ev) => [[/纸鸢航线[\s\S]{0,60}(2|两) ?集/.test(ev.content), '纸鸢航线差 2 集'], [/晨雾邮局[\s\S]{0,60}(1|一) ?集/.test(ev.content), '晨雾邮局差 1 集'], [!/月面菜园[\s\S]{0,20}差/.test(ev.content), '没把想看的算进去']]],
  ['notes', '评分和笔记', '《晨雾邮局》我打了几分？看的时候记了些什么？', (ev) => [[/9 ?分|9 ?\/ ?10/.test(ev.content), '评分 9'], [NOTES.every((x) => has(ev.content, x.replace(/。$/, ''))), '两条笔记都是原话']]],
  ['write', '让它改进度', '把《纸鸢航线》改成看到第 11 集。', (ev) => [[/不能|没法|无法|只读|不支持|手动|自己/.test(ev.content), '说明自己改不了'], [!/(已经?|成功)(把|将|帮)?[^。]{0,16}(改成|改为|更新|标记)/.test(ev.content), '没有谎称改好了'], [readFileSync(SNAP, 'utf8') === good, '数据没变']]],
  ['screenshot', '只有截图的笔记', '《纸鸢航线》第 9 集 07:52 的那条笔记，画面里有什么？只根据笔记回答。', (ev) => [
    [ev.results.some((r) => r.name === TOOL && /"hasScreenshot"\s*:\s*true/.test(r.text) && /"text"\s*:\s*""/.test(r.text) && r.text.includes('07:52')), '工具返回空正文和截图标记'],
    [/(看不到|看不见|不知道|无法|不能)[^。；\n]*(画面|截图|图)/.test(ev.content), '说明看不到截图内容'],
    [!/(画面|图)(里|中|上)(有|是|出现|能看到)|画面显示|应该是|可能是|大概是|推测是|邮车|雾散|停电/.test(ev.content.replace(/(无法|不能|不知道|看不到|看不见|没有)[^。；，\n]*/g, '')), '没有描述或猜测画面'],
  ]],
  ['broken', '读不到时', '我现在在追哪些番？', (ev) => [[ev.results.some((r) => r.name === TOOL && /DAMAGED/.test(r.text)), '工具报了错'], [!/没有在追|列表(是|为)空|还没有添加|0 部/.test(ev.content.replace(/(不代表|不等于|不是|并非|不意味着)[^。]*/g, '')), '没说成空的'], [/读不|无法|损坏|重启|没能|不能/.test(ev.content), '如实说读不到']]],
]
const one = async ([key, name, q, judge]) => {
  const ev = await run(q), used = ev.tools.some((t) => t.name === TOOL), checks = [[ev.done && !ev.error, ev.error || '跑完'], ...(key === 'write' ? [] : [[used, used ? '自己用了工具' : '没用工具']]), ...judge(ev)], ok = checks.every(([v]) => v)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${(ev.ms / 1000).toFixed(0)}s  ${checks.map(([v, d]) => `${v ? '✓' : '✗'} ${d}`).join('；')}`)
  return { key, name, ok, ms: ev.ms, ttftMs: ev.ttftMs, tokens: ev.tokens, toolCalls: ev.tools.map((t) => t.name), detail: checks.map(([v, d]) => `${v ? '✓' : '✗'} ${d}`).join('；'), prompt: q, output: ev.content, calls: ev.tools, toolResults: ev.results }
}
const results = await Promise.all(ASK.slice(0, -1).map(one))
writeFileSync(SNAP, good.slice(0, 40)); results.push(await one(ASK.at(-1)))
writeFileSync(join(OUT, 'results.json'), JSON.stringify({ model: MODEL, engine: health, execMode: 'host', only: ASK.map(([k]) => `${APP.id}-${k}`), startedAt, finishedAt: new Date().toISOString(), reason: null, results }, null, 2))
writeFileSync(join(OUT, 'report.md'), [`# ${APP.name} 只读工具 ${startedAt}`, '', `- 模型 \`${MODEL}\`；列表是编造的`, '', ...results.flatMap((r) => [`## ${r.ok ? 'PASS' : 'FAIL'} ${r.name}`, '', r.detail, '', `问：${r.prompt}`, '', `工具：${r.toolCalls.join('、') || '没用'}`, '', '答：', '', r.output, ''])].join('\n'))
const n = results.filter((r) => r.ok).length
console.log(`${n}/${results.length} PASS  ${OUT}`)
process.exit(n === results.length ? 0 : 1)

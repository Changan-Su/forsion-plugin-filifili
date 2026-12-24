/**
 * 改插件的名字或 ID：node rename.mjs <新 ID> <新中文名> <新英文名>
 * 现在的三个值从 main.js 的 APP 那一行读。文件里的字面值一次换完，Space 和工具的文件夹跟着改名。
 * 只能在上架前换 ID：装过的人的数据按 ID 存放，换了就找不到。
 */
import { readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const ROOT = import.meta.dirname, SKIP = new Set(['.git', '.raw', 'node_modules', 'icon.png', 'LICENSE'])
export const APP = JSON.parse(/const APP = (\{.*\})/.exec(readFileSync(join(ROOT, 'main.js'), 'utf8'))[1].replace(/(\w+): '/g, '"$1": \'').replace(/'/g, '"'))
export const files = (dir = ROOT) => readdirSync(dir).filter((n) => !SKIP.has(n)).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : [p] })
if (process.argv[1] === import.meta.filename) {
  const [id, zh, en] = process.argv.slice(2)
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id || '') || !zh || !en || /['"]/.test(zh + en)) { console.error('用法：node rename.mjs <新 ID> <新中文名> <新英文名>'); process.exit(2) }
  const under = (s) => s.replace(/-/g, '_')
  const swap = (s) => s.replaceAll(APP.id, id).replaceAll(under(APP.id), under(id)).replaceAll(APP.zh, zh).replaceAll(APP.en, en)
  for (const p of files()) { const a = readFileSync(p, 'utf8'), b = swap(a); if (a !== b) { writeFileSync(p, b); console.log('改了', p.slice(ROOT.length + 1)) } }
  for (const d of ['spaces', 'tangu-plugins']) for (const n of readdirSync(join(ROOT, d))) if (n.includes(APP.id)) renameSync(join(ROOT, d, n), join(ROOT, d, n.replaceAll(APP.id, id)))
}

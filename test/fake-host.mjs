// 假宿主：一台「电脑」上可以同时开几个窗口，共用插件数据、插件文件夹、Web Locks 和 localStorage。没有 DOM，界面由 ui.cjs 看。
import { readFileSync } from 'node:fs'
export const SRC = readFileSync(new URL('../main.js', import.meta.url), 'utf8')
export const makeBangumi = new Function(`${readFileSync(new URL('./fake-bangumi.js', import.meta.url), 'utf8')};return makeBangumi`)()
export const { core, APP } = new Function(`${SRC.split('/* @@HOST */')[0]};return { core, APP }`)()
export const real = globalThis.setTimeout
export const sleep = (ms) => new Promise((r) => real(r, ms))

export function makeLocks() {
  const queues = new Map()
  return {
    async request(name, opts, cb) {
      if (typeof opts === 'function') { cb = opts; opts = {} }
      const tail = queues.get(name)
      if (tail && opts.ifAvailable) return cb(null)
      const run = (tail ?? Promise.resolve()).then(() => cb({ name })), quiet = run.then(() => {}, () => {})
      queues.set(name, quiet); quiet.then(() => { if (queues.get(name) === quiet) queues.delete(name) })
      return run
    },
  }
}
/** 台架里能动的时间。hour 用来测提醒。 */
export function makeHost(b, o = {}) {
  const h = {
    b, data: null, files: new Map(), fileTimes: new Map(), vault: new Map(), vaultLog: [], root: '/vault', locale: 'zh', notes: [], opened: [], dialogs: [], ls: new Map(), locks: makeLocks(), wins: new Set(), saves: 0, now: null, confirm: true,
    doc: () => JSON.parse(h.data), show: (id) => h.doc().shows[id], list: (p) => p.ctx.sources.list.items().filter((r) => /^\d+$/.test(r.key)), ...o,
  }
  const vaults = new Map([[h.root, h.vault]])
  Object.defineProperty(h, 'vault', { get() {
    if (!vaults.has(h.root)) vaults.set(h.root, new Map())
    return vaults.get(h.root)
  } })
  h.boot = ({ search = '' } = {}) => {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', querySelectorAll: () => [] }), win = new EventTarget(); let dead = false
    const ctx = {
      getLocale: () => h.locale, subscribeLocale: () => () => {}, addStyle() {}, notify: (m, x) => h.notes.push({ m, ...x }), commands: {}, sources: {}, views: {},
      openView: (v) => h.opened.push(v), registerCommand: (c) => { ctx.commands[c.id] = c }, registerView: (v) => { ctx.views[v.id] = v }, registerListSource: (s) => { ctx.sources[s.id] = s }, registerSettingsPage: (p) => { ctx.settings = p },
      loadData: async () => { await sleep(1); h.loads = (h.loads || 0) + 1; if (h.unreadable) throw Object.assign(new Error('x'), { code: 'plugin-data-unreadable', reason: 'invalid-json' }); if (h.loadFails || (h.rereadFails && h.loads > 2)) throw new Error('bridge'); return h.data === null ? null : JSON.parse(h.data) },
      saveData: async (v) => { await sleep(2); if (h.saveFails) throw new Error('disk full'); h.data = JSON.stringify(v); h.saves++ },
      ui: { confirm: async () => h.confirm, contextMenu: (_, rows) => { h.menu = rows }, openDialog: (d) => { h.dialogs.push(d); const mk = () => ({ value: '', textContent: '', disabled: false, classList: { toggle() {} }, addEventListener() {}, focus() {} }), parts = { input: mk(), p: mk() }; d.input = parts.input; d.note = parts.p; d.mount?.({ set innerHTML(_) {}, querySelector: (s) => parts[s] }); return { update: (x) => Object.assign(d, x), close() {}, dispose() {} } } },
      storage: {
        readText: async (p) => { if (h.cacheFails) throw new Error('EIO'); const v = h.files.get(p); return v instanceof Uint8Array ? null : v ?? null },
        readBytes: async (p) => { h.vaultLog.push(`read:${p}`); const v = h.files.get(p); return v instanceof Uint8Array ? new Uint8Array(v) : v instanceof ArrayBuffer ? new Uint8Array(v) : null },
        write: async (p, v) => { if (dead) throw new Error('plugin-disposed'); if (h.shareFails && p.startsWith('agent/')) throw new Error('EIO'); h.files.set(p, typeof v === 'string' ? v : new Uint8Array(v)); h.fileTimes.set(p, Date.now()) },
        list: async (d) => { if (h.listFails) throw new Error('EIO'); return [...h.files.keys()].filter((k) => k.startsWith(`${d}/`) && !k.slice(d.length + 1).includes('/')).map((k) => ({ name: k.slice(d.length + 1), kind: 'file', mtime: h.fileTimes.get(k) ?? Date.now() })) },
        stat: async (p) => h.files.has(p) ? { kind: 'file', size: h.files.get(p)?.byteLength || String(h.files.get(p)).length, mtime: h.fileTimes.get(p) ?? Date.now() } : null,
        remove: async (p) => { h.files.delete(p); h.fileTimes.delete(p) }, url: (p) => `asset:${p}`,
      },
      app: {
        vaultRoot: () => h.root, vaultKind: 'local', workFolder: () => `Plugins/${APP.id}`, openFile: (p) => h.opened.push(p), openNote: (p) => h.opened.push(p), openSettings() {},
        stat: async (p) => {
          h.vaultLog.push(`stat:${p}`)
          if (h.statFails) throw new Error('EIO')
          const result = h.vault.has(p) ? { kind: 'file' } : [...h.vault.keys()].some((x) => x.startsWith(`${p}/`)) ? { kind: 'folder' } : null
          h.afterStat?.(p)
          return result
        }, readFile: async (p) => h.vault.get(p) ?? null,
        writeFile: async (p, t) => { h.vaultLog.push(`writeFile:${p}`); h.vault.set(p, t) }, writeBytes: async (p, bytes) => { h.vaultLog.push(`writeBytes:${p}`); h.vault.set(p, new Uint8Array(bytes)); h.afterImage?.(p) },
        trash: async (p) => { h.vaultLog.push(`trash:${p}`); if (h.trashFails) throw new Error('trash'); h.vault.delete(p) },
        writeFileScoped: async (p, t, root, { create } = {}) => { if (root !== h.root) throw new Error('stale'); h.beforeCreate?.(p); if (create && h.vault.has(p)) return false; h.vaultLog.push(`writeFileScoped:${p}`); h.vault.set(p, t); return true },
      },
    }
    h.tweak?.(ctx)
    const tell = (key) => { for (const w of h.wins) if (w !== win) real(() => w.dispatchEvent(Object.assign(new Event('storage'), { key })), 0) }
    const localStorage = { getItem: (k) => h.ls.get(k) ?? null, setItem: (k, v) => { h.ls.set(k, String(v)); tell(k) } }
    h.wins.add(win)
    // 插件里的等待按 1/100 走，每半分钟那一眼由测试自己调
    const st = (f, ms = 0) => { h.onTimer?.(ms); return real(f, ms / 100) }
    const D = class extends Date { constructor(...a) { a.length ? super(...a) : super(h.now ?? Date.now()) } static now() { return h.now ?? Date.now() } }
    const src = SRC.replace(/\nreturn \(\) => \{\s*off\.abort/, '\nctx.probe = { detailPage, state, change, edit, load, mark, removeShow, toVault, refreshMine, refreshShow, refreshCal, importDialog, openShow, infoOf, remind, tick, boot, titleOf, scope, cleanShots, notesPage, noteAct, noteInput, addNote, drafts, edits, encodeDest, idle: () => chain, trail, goBack, findShows, reviseCatalog, sidebar, act, remember, publish, mountPage, page: () => pageKey, scroll: (top) => { scrollToRestore = top } }$&')
    const dispose = new Function('ctx', 'setTimeout', 'setInterval', 'clearInterval', 'localStorage', 'navigator', 'document', 'window', 'location', 'fetch', 'Date', src)(ctx, st, () => 0, () => {}, localStorage, { locks: h.locks }, doc, win, { search }, (...a) => b.fetch(...a), D)
    return { ctx, win, doc, ...ctx.probe, stop: () => { dead = true; h.wins.delete(win); dispose() } }
  }
  /** 开一个窗口，等它把数据读完、资料取完。 */
  h.open = async (x) => { const p = h.boot(x); await p.boot; await p.idle(); p.ctx.sources.list.subscribe(() => {}); await h.idle(p); return p }
  h.idle = async (p) => { for (let calm = 0; calm < 5;) { await sleep(4); calm = p.state.busy.size || p.state.calBusy || b.flying ? 0 : calm + 1 } }
  return h
}

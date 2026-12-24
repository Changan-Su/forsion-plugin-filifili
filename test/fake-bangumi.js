// 假的 Bangumi：字段形状照 2026-12-24 的真实返回，番名、用户、数字都是编的。界面台架里也用它，所以不写 import。
function makeBangumi(today) {
  const pad = (n) => String(n).padStart(2, '0')
  const add = (day, n) => { const [y, m, d] = day.split('-').map(Number), x = new Date(y, m - 1, d + n, 12); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}` }
  const wd = (day) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 12).getDay() || 7 }
  const b = { shows: new Map(), eps: new Map(), users: new Map(), calls: [], flying: 0, peak: 0, offline: false, status: 0, failAt: null, gate: null }
  const img = (id, http) => { const u = (s) => `${http ? 'http' : 'https'}://lain.bgm.tv/pic/cover/${s}/00/00/${id}_test.jpg`; return { large: u('l'), common: u('c'), medium: u('m'), small: u('s'), grid: u('g') } }
  /** back = 最后一集离今天几天（负数 = 过去），last = 已播到第几集 */
  b.add = (id, cn, name, { eps = 12, last = 10, offset = 0, dated = true, score = 7.5, listed = eps, date, sum = '' } = {}) => {
    const start = date ?? add(today, offset - (last - 1) * 7)
    b.shows.set(id, { id, type: 2, name, name_cn: cn, date: start, platform: 'TV', images: img(id), summary: sum, eps, total_episodes: listed, rating: { rank: id, total: 1200, score, count: {} }, collection: { doing: 100000 - id }, tags: [], infobox: [], nsfw: false })
    b.eps.set(id, Array.from({ length: listed }, (_, i) => ({ id: id * 1000 + i, type: 0, sort: i + 1, ep: i + 1, airdate: dated ? add(start, i * 7) : '', name: `話 ${i + 1}`, name_cn: `第 ${i + 1} 话的标题`, desc: '', duration: '00:23:40' })))
    return b
  }
  const json = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) })
  const miss = () => json(404, { title: 'Not Found', description: "resource can't be found in the database or has been removed" })
  b.fetch = async (url, init = {}) => {
    const u = new URL(url)
    b.calls.push({ path: u.pathname + u.search, method: init.method || 'GET', body: init.body, credentials: init.credentials, headers: init.headers })
    b.flying++; b.peak = Math.max(b.peak, b.flying)
    try {
      await new Promise((r) => setTimeout(r, 2)); if (b.gate) await b.gate
      if (init.signal?.aborted) throw new DOMException('', 'AbortError')
      if (b.offline || b.failAt?.(u)) throw new TypeError('Failed to fetch')
      if (u.hostname === 'lain.bgm.tv') return { ok: true, status: 200, headers: { get: () => 'image/jpeg' }, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer }
      if (b.status) return json(b.status, { title: 'x' })
      if (b.garbage) return json(200, b.garbage)
      const p = u.pathname, q = u.searchParams
      if (p === '/calendar') return json(200, [1, 2, 3, 4, 5, 6, 7].map((id) => ({ weekday: { id, en: '', cn: '', ja: '' }, items: [...b.shows.values()].filter((s) => s.date && wd(s.date) === id && !s.off).map(({ date, eps, total_episodes, platform, tags, infobox, nsfw, ...s }) => ({ ...s, images: s.images && img(s.id, true), summary: '', air_date: date, air_weekday: id })) })))
      let m = /^\/v0\/subjects\/(\d+)$/.exec(p); if (m) { const s = b.shows.get(Number(m[1])); return s ? json(200, s) : miss() }
      if (p === '/v0/episodes') {
        const all = b.eps.get(Number(q.get('subject_id'))), o = Number(q.get('offset')), n = Number(q.get('limit')); if (!all) return miss()
        if (o && o >= all.length) return json(400, { title: 'Bad Request' })
        return json(200, { data: all.slice(o, o + n), total: all.length, limit: n, offset: o })
      }
      if (p === '/v0/search/subjects') {
        const f = JSON.parse(init.body), o = Number(q.get('offset')), r = f.filter.air_date, k = f.keyword.toLowerCase()
        const hit = [...b.shows.values()].filter((s) => (!k || `${s.name}${s.name_cn}`.toLowerCase().includes(k)) && (!r || (s.date >= r[0].slice(2) && s.date < r[1].slice(1))))
        return json(200, { data: hit.slice(o, o + 20), total: hit.length, limit: 20, offset: o })
      }
      m = /^\/v0\/users\/([^/]+)\/collections$/.exec(p)
      if (m) {
        const all = b.users.get(decodeURIComponent(m[1])), o = Number(q.get('offset')), n = Number(q.get('limit')); if (!all) return miss()
        if (o && o >= all.length) return json(400, { title: 'Bad Request' })
        return json(200, { data: all.slice(o, o + n), total: all.length, limit: n, offset: o })
      }
      return miss()
    } finally { b.flying-- }
  }
  b.collect = (user, list) => b.users.set(user, list.map(([id, type, ep_status = 0, rate = 0]) => {
    const s = b.shows.get(id) || { id, name: `作品 ${id}`, name_cn: `测试番 ${id}`, date: '2020-01-05', eps: 12, images: img(id), rating: { score: 7 } }
    return { updated_at: '2026-12-01T08:00:00+08:00', comment: '不该读进来的短评', tags: ['x'], subject: { id: s.id, type: 2, name: s.name, name_cn: s.name_cn, date: s.date, eps: s.eps, volumes: 0, images: s.images, score: s.rating.score, rank: 1, collection_total: 1, short_summary: '', tags: [] }, subject_id: id, vol_status: 0, ep_status, subject_type: 2, type, rate, private: false }
  }))
  return b
}

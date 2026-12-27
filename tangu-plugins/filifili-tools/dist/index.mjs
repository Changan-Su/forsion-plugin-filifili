// The engine half: one read-only tool. It never sees ctx.loadData (that file belongs to the UI half), so the UI half
// writes a snapshot to its data folder after every load and save, and this tool reads that file.
// A snapshot that is missing, broken, from a newer version or marked as failed is an error, never an empty list.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

const APP = { id: 'filifili', name: 'Filifili' }
export const TOOL = `${APP.id.replace(/-/g, '_')}_list`
const STATUS = ['doing', 'wish', 'done', 'hold', 'drop']
const MAX = 60, NOTE_CHARS = 6000

const error = (code, message) => JSON.stringify({ ok: false, error: code, message })
const day = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export async function load(dir) {
  if (!dir) return { error: error('NO_DATA_FOLDER', `This Forsion is too old for ${APP.name} to share its data with you. Tell the user to update Forsion.`) }
  let text
  try { text = await readFile(join(dir, 'agent', 'list.json'), 'utf8') } catch (e) {
    return { error: e?.code === 'ENOENT'
      ? error('NOT_READY', `${APP.name} has not shared its list yet. Ask the user to open it in Forsion once, then try again. This does not mean the list is empty.`)
      : error('UNREADABLE', `The shared list could not be read (${e?.code || 'unknown'}). This does not mean the list is empty.`) }
  }
  let snap
  try { snap = JSON.parse(text) } catch { return { error: error('DAMAGED', 'The shared list is damaged. Ask the user to restart Forsion. This does not mean the list is empty.') } }
  if (snap?.error) return { error: error('PLUGIN_CANNOT_READ', `${APP.name} itself cannot read the user's saved list right now (${snap.error}, as of ${snap.writtenAt}). Tell the user to open it, which explains what to do. This does not mean the list is empty.`) }
  const fits = (list, test) => Array.isArray(list) && list.every((x) => x && typeof x === 'object' && test(x))
  if (snap?.schema !== 1 || !fits(snap.shows, (s) => typeof s.title === 'string' && STATUS.includes(s.status) && Number.isInteger(s.watched)) || !fits(snap.notes, (x) => typeof x.text === 'string' && (x.hasScreenshot === undefined || typeof x.hasScreenshot === 'boolean'))) return { error: error('UNKNOWN_FORMAT', 'The shared list is in a format this tool does not know. Ask the user to restart Forsion. This does not mean the list is empty.') }
  return { snap }
}

/** Same rule as the UI: with dates, everything up to the last aired one; without any, only a clearly finished run counts. */
export function aired(show, today) {
  const dates = show.airDates
  if (Array.isArray(dates)) return dates.reduce((n, d, i) => (d && d <= today ? i + 1 : n), 0)
  if (show.firstAired && show.firstAired > today) return 0
  if (show.firstAired && show.totalEpisodes && (Date.parse(today) - Date.parse(show.firstAired)) / 86400000 > show.totalEpisodes * 7) return show.totalEpisodes
  return null
}

export function answer(snap, args = {}, now = new Date()) {
  const today = day(now)
  if (args.status !== undefined && args.status !== null && !STATUS.includes(args.status)) return error('BAD_ARGUMENT', `status: must be one of ${STATUS.join(', ')}`)
  const q = String(args.query ?? '').trim().toLowerCase(), offset = Math.max(0, Math.trunc(Number(args.offset)) || 0)
  const hit = snap.shows.filter((s) => (!args.status || s.status === args.status) && (!q || `${s.title}\n${s.originalTitle}`.toLowerCase().includes(q)))
  const view = hit.map((s) => {
    const { airDates, updatedAt, reminder, ...rest } = s, n = aired(s, today)
    return { ...rest, airedEpisodes: n, unwatchedAired: n === null ? null : Math.max(0, n - s.watched), nextAirDate: airDates?.find((d) => d > today) ?? null, lastChanged: updatedAt }
  }).sort((a, b) => STATUS.indexOf(a.status) - STATUS.indexOf(b.status) || (b.unwatchedAired ?? -1) - (a.unwatchedAired ?? -1))
  const page = view.slice(offset, offset + MAX), ids = new Set(page.map((s) => s.id)), all = snap.notes.filter((x) => ids.has(x.showId))
  let room = NOTE_CHARS; const notes = []
  for (const x of all) { room -= x.text.length + 60; if (room < 0 && notes.length) break; notes.push({ ...x, hasScreenshot: x.hasScreenshot === true }) }
  return JSON.stringify({
    ok: true, today, dataAsOf: snap.writtenAt, totalOnList: snap.shows.length, matched: hit.length, returned: page.length, remaining: Math.max(0, hit.length - offset - page.length),
    shows: page, notes, ...(notes.length < all.length ? { notesLeftOut: all.length - notes.length, notesHint: 'Narrow the query to one show to get the rest.' } : {}),
  })
}

const DESCRIPTION = `Read the user's anime watch list from the ${APP.name} plugin: what they are watching, plan to watch or have finished, how far they got, how many episodes have aired, their own ratings and their watch notes. Use it whenever the user asks about the anime they follow, their progress, what they have fallen behind on, or their watch notes. Read-only: it cannot change progress or ratings; if the user wants that, tell them to do it in ${APP.name}. Results: "watched" is the last episode the user finished (they have seen 1 to that number). "airedEpisodes" and "unwatchedAired" are null when unknown: say so instead of guessing. "rating" is the user's own score out of 10, "bangumiScore" is the public one. Notes are the user's own words. A note with "hasScreenshot": true includes a screenshot, but this tool cannot see the image content. "ok": false means the list could not be read: report the message, never say the list is empty. When "remaining" is above 0, call again with a larger offset before you summarise.`

export default {
  activate(ctx) {
    const id = 'filifili-tools', store = ctx.sdk.pluginStore, dir = ctx.paths.bundleDataDir
    ctx.registerPlugin({
      id, name: `${APP.name} 工具`, nameEn: `${APP.name} tools`,
      description: '一个只读工具：查在追的番、进度、评分和观看笔记。', descriptionEn: 'One read-only tool: the shows you follow, progress, ratings and watch notes.',
      scopes: ['global'], defaultEnabled: true,
      toolProvider: {
        id: `plugin:${id}`,
        tools: () => [{
          name: TOOL, mode: 'both', isEnabledFor: () => store.isPluginEnabledSync(id), capabilities: { sideEffect: 'none', parallel: true },
          definition: { type: 'function', function: { name: TOOL, description: DESCRIPTION, parameters: { type: 'object', properties: {
            status: { type: 'string', enum: STATUS, description: 'Only shows with this status: doing = watching, wish = plan to watch, done = finished, hold = on hold, drop = dropped. Leave out for all.' },
            query: { type: 'string', description: 'Only shows whose Chinese or original title contains this text.' },
            offset: { type: 'integer', minimum: 0, description: `Skip this many shows. At most ${MAX} are returned per call.` },
          } } } },
          execute: async (args) => { const r = await load(dir); return r.error ?? answer(r.snap, args || {}) },
        }],
      },
    })
  },
  deactivate() {},
}

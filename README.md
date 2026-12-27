# Filifili

在 Forsion 里管你在追的番：看这周哪天更新、记看到第几集、打分、到点提醒、写观看笔记。资料来自 [Bangumi 番组计划](https://bgm.tv) 的公开接口，不用登录，只读不写。

这是第三方插件，和 Bangumi 没有隶属关系。它不含片源，自己也不播放视频；片源和播放由另一个拓展负责。

## 怎么用

需要 Forsion 2.14.3 以上。装好后列表是空的，时间表先显示这一周全部在播的番。

1. 点左侧栏的「Filifili」，再点「目录」。按季度、类型和排序挑，或者搜番名。
2. 打开一部番，点「加入在看」或「想看」。左侧列表按「在看、想看、搁置、看过、抛弃」分组，在看的后面写着还差几集。
3. 点某一集前面的圈，表示看到了这一集，前面的都算看过。再点一次最后那个圈退回一集。点错了可以在提示里撤销。
4. 「时间表」按星期排好这周的更新，「我追的」只看列表里的，「全部」看当季所有在播的。加了第一部番之后缺省看「我追的」；你自己切过以后就一直按你选的。
5. 番的「更多」菜单里打开「观看笔记」，写在右栏。可以填第几集和时间，右上角的「整理成一篇笔记」会在智库里生成一篇。

**从 Bangumi 导入**：设置 → 插件设置 → Filifili，填用户名，点「读取」。只读公开的动画收藏，写入前先告诉你会加几部。不读短评和标签。

**提醒**：缺省每天 20:00，今天有更新的几部合成一条。Bangumi 只给播出日期，不给几点。Forsion 没开着时不提醒；过了时间才打开，当天补一条。每部番可以在详情页单独关掉。

英文界面缺省显示原名，因为 Bangumi 没有英文译名。设置里可以换。

## 数据的规矩

- 记录读不出来时停下来提示，不当成空列表，也不写回去。这时要重启 Forsion 才能继续改。
- 导入只补列表里没有的番。已经在列表里的，状态、进度、评分都不动，并告诉你有几部。
- 导入翻页中途失败，一部都不写，提示取到了哪里。
- Bangumi 取不到、条目没了、集数变少，都不删你的记录。断网时照样能看列表、改进度。
- 整理笔记时遇到同名文件先问你，可以另存一篇，不覆盖。非本机智库没有「文件不存在才创建」的接口，只能先查再写，中间别处恰好建了同名文件时挡不住。
- 每次改动都先重新读一遍存着的那份，再在上面改。几个窗口同时开着也按顺序写。

运行中别的地方改了数据不会主动推过来。Forsion 的窗口之间会互相通知；其余情况在回到前台时重读一次。

## 数据放在哪

| 内容 | 位置 |
|---|---|
| 状态、进度、评分、笔记、设置 | 插件记录 `plugins-data/filifili.json`，上限 500 KB，超出时不保存并提示 |
| 番剧资料、时间表、列表里的封面 | 插件数据文件夹的 `cache/`，删了会重新取 |
| 给 Tangu 看的列表快照 | 插件数据文件夹的 `agent/list.json` |
| 整理出来的笔记 | 智库的插件工作文件夹，缺省 `Plugins/filifili/` |

除了整理成笔记，别的功能不需要智库。

**现在不跨设备同步。** 插件声明了 `syncData`，但 Forsion 停用了插件数据的账号同步，所以电脑和手机上各是一份。

## 联网

只连 `api.bgm.tv`（资料）和 `lain.bgm.tv`（封面）。请求里不带你的账号信息；Bangumi 用户名只在你点「读取」时用一次，不保存。同一时刻最多发 2 个请求，被限流后先停一分钟，或停到 Bangumi 说的时间；时间表没取到，隔几分钟再试。没打开过 Filifili 且没有要提醒的番时不联网。

## 问 Tangu

桌面端带一个只读工具 `filifili_list`，Tangu 可以查你在追的番、看到第几集、已播几集、评分和笔记。它改不了你的列表。记录读不到时它会报错，不会说成空的。

## 给拓展的约定

拓展（比如「片源」）和 Filifili 只在同一个窗口里用事件说话，事件都发在 `window` 上，名字以 `filifili:` 开头，内容在 `detail` 里。对方当场把回答填进 `detail`，所以发完就能读。Filifili 的数据只由它自己写。

| 事件 | 谁发 | `detail` |
|---|---|---|
| `filifili:changed` | Filifili | 画面或记录变了 |
| `filifili:ask` | 拓展 | 发 `{ show }`，`null` 表示正开着的那部；回填 `answer`：番名、看到第几集、下一集、每集的集号、标题和播没播。`title` 是中文名，搜索用；`name` 是界面上显示的名字。没有就是 `null` |
| `filifili:watched` | 拓展 | `{ show, episode }`，这一集看完了。只往前记，记过的和标成「看过」的不动，能撤销。超出这部番总集数的不记。记下就回填 `heard: true` |
| `filifili:player` | Filifili | `{ show }`；能播放这部番的拓展填 `play(n)`，还可以填 `has(n)`。填了，每一集后面会多一个播放键 |
| `filifili:refresh` | 拓展 | 请 Filifili 重画 |
| `filifili:open` | 拓展 | `{ show }`，打开这部番的详情页 |

`show` 是 Bangumi 的条目 ID，`episode` 和 `n` 是从 1 数起的第几集；显示用的集号可能不同（续作接着上一季数）。

详情页里 `.ffl-src` 这一块留给拓展放自己的界面，没人用时不占地方。上面写着 `data-show-id`、`data-next-episode`、`data-next-episode-label`、`data-title`、`data-original-title`。

## 手机

没有在手机上测试过，下表按 Forsion 手机端提供的插件接口写。

| 功能 | 手机上 |
|---|---|
| 时间表、目录、详情、进度、评分、导入 | 接口都有；左侧列表变成整屏列表 |
| 封面离线查看 | 可能没有，联网时照常显示 |
| 提醒 | 只在 Forsion 开着且在前台时 |
| Tangu 的只读工具 | 没有，手机不加载插件的引擎部分 |

## English

Filifili keeps track of the anime you watch: a weekly schedule, a seasonal catalog, episode progress, ratings, reminders and watch notes. Data comes from the public [Bangumi](https://bgm.tv) API without signing in, and nothing is written back. It is a third-party plugin, not affiliated with Bangumi. It has no video sources and does not play anything itself; a separate add-on does that.

- Requires Forsion 2.14.3 or later. The list starts empty, and the schedule shows everything airing this week until you add a show. Open **Filifili** in the left rail, go to **Catalog**, open a show and choose **Start watching**.
- Choose the circle in front of an episode to say you have watched up to it. You can undo that.
- To bring in your public Bangumi collection, go to Settings → Plugin settings → Filifili, enter your username and choose **Read**. Shows already on your list are never changed. If a page fails, nothing is imported.
- Reminders appear once a day (20:00 by default) while Forsion is open. Bangumi only gives the air date, not the hour.
- Your records are never deleted because Bangumi is unreachable or a show disappears. If your list can't be read, the plugin stops instead of treating it as empty.
- Titles are shown in the original language in the English interface, because Bangumi has no English titles.
- **Your list does not sync between devices at the moment.** The plugin declares `syncData`, but Forsion has turned off account sync for plugin data.
- It connects only to `api.bgm.tv` and `lain.bgm.tv`. Your username is used only when you choose **Read** and is not stored.
- On desktop, Tangu gets one read-only tool, `filifili_list`. It is not available on phones. The phone version has not been tested on a device.

### For add-on authors

Add-ons talk to Filifili through events on `window`. The other side fills its answer into `detail` before `dispatchEvent` returns. Only Filifili writes its own data.

| Event | Sent by | `detail` |
|---|---|---|
| `filifili:changed` | Filifili | The page or the records changed |
| `filifili:ask` | Add-on | Send `{ show }`, or `null` for the show that is open. `answer` gets the titles, progress, next episode and the episode list, or `null` |
| `filifili:watched` | Add-on | `{ show, episode }`: finished. Recorded forward only, with undo. `heard: true` means it was taken |
| `filifili:player` | Filifili | `{ show }`. An add-on that can play it fills in `play(n)` and optionally `has(n)`, and each episode gets a play button |
| `filifili:refresh` | Add-on | Asks Filifili to redraw |
| `filifili:open` | Add-on | `{ show }`: opens its page |

`show` is the Bangumi subject ID; `episode` and `n` count from 1. The `.ffl-src` block on a show's page is free for add-ons and carries `data-show-id`, `data-next-episode`, `data-next-episode-label`, `data-title` and `data-original-title`.

## 开发

`main.js` 直接运行，不用构建：前半是纯函数，`/* @@HOST */` 之后接宿主。名字和 ID 用 `node rename.mjs <新 ID> <新名字>` 改；上架后不能换 ID。

```bash
node check.mjs                       # 规则和数据的测试，几秒
sh install.sh dev                    # 装进 ~/.forsion-dev
```

`test/ui.cjs` 在隔离的 Forsion 里点一遍并截图，`test/live.mjs` 用真模型试只读工具，用法写在文件开头。`test/fake-bangumi.js` 里的番名和用户都是编的。

许可证：Apache-2.0。

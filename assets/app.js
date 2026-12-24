"use strict";
/* ============================================================
   設定（差し替えはここだけ）
   データ取得の優先順: 1) リポジトリ内 data/events.json（正）
                       2) Googleスプレッドシート gviz（フォールバック）
                       3) サンプルデータ（上記2つとも失敗した時だけ）
   data/events.json は tools/export_data.py で
   ローカルの hasu_events.json から生成して push する。
   シートはリンク共有できていないため gviz は現状401になる。
   そのためシートを先に読むと実データ表示にならない。順序を変えないこと。
   ============================================================ */
const DATA_URL = "data/events.json";
const ICS_URL = "https://nyanpre.github.io/hasu-infoboard/calendar.ics";
const SHEET_ID = "1EVjLpgw4OW1QHKTEQdKVcthcvMuYw7SxHooW5TbgFGk";
const SHEET_NAME = "イベント一覧";

const CATEGORIES = [
  "ライブ/イベント",
  "配信・生放送",
  "CD/Blu-ray発売",
  "グッズ予約",
  "グッズ発売",
  "コラボ",
  "ゲーム内イベント",
  "その他",
];

/* まとめの行の右端に出す種別の短縮名（3文字まで）。
   そのまま3文字切ると「配信・」「CD/」になるため、読みやすい短縮名を持つ。
   グッズ予約はグッズ発売（グッズ）と区別できるよう「予約」にする。 */
const CATEGORY_SHORT = {
  "ライブ/イベント": "ライブ",
  "配信・生放送": "配信",
  "CD/Blu-ray発売": "円盤",
  "グッズ予約": "予約",
  "グッズ発売": "グッズ",
  "コラボ": "コラボ",
  "ゲーム内イベント": "ゲーム",
  "その他": "その他",
};
function categoryShort(category) {
  if (CATEGORY_SHORT[category]) return CATEGORY_SHORT[category];
  return Array.from(String(category || "")).slice(0, 3).join("").replace(/[・/]$/, "");
}

/* ------------------------------------------------------------
   カテゴリ判定（判定ロジックはここに集約）
   優先順: カテゴリ列 > 区分列 > イベント名・備考のキーワード
   ------------------------------------------------------------ */
function normalizeCategory(text) {
  const t = String(text || "").trim();
  if (!t) return "";
  if (CATEGORIES.includes(t)) return t;
  if (/配信・生放送|生放送|生配信|配信番組|With×MEETS|Fes×LIVE/i.test(t)) return "配信・生放送";
  if (/ゲーム内|リンクラ|Link！Like|Link!Like|スクフェス/i.test(t)) return "ゲーム内イベント";
  if (/CD|Blu-?ray|ブルーレイ|シングル|アルバム|円盤/i.test(t)) return "CD/Blu-ray発売";
  if (/グッズ/.test(t) && /予約/.test(t)) return "グッズ予約";
  if (/グッズ/.test(t)) return "グッズ発売";
  if (/コラボ/.test(t)) return "コラボ";
  if (/ライブ|イベント|公演|フェス|舞台|展示|物販/.test(t)) return "ライブ/イベント";
  return "";
}

function detectCategory(item) {
  const fromColumn = normalizeCategory(item.category);
  if (fromColumn) return fromColumn;
  const fromType = normalizeCategory(item.type);
  if (fromType) return fromType;
  const hay = [item.name, item.note, item.venue].join(" ");
  // 名前・備考からの推定は誤判定を避けるため、はっきりした語だけ使う
  if (/ゲーム内|リンクラ|Link！Like|Link!Like/i.test(hay)) return "ゲーム内イベント";
  if (/生放送|生配信/.test(hay)) return "配信・生放送";
  if (/(CD|Blu-?ray|ブルーレイ|シングル|アルバム).{0,12}(発売|リリース)/i.test(hay)) return "CD/Blu-ray発売";
  if (/グッズ/.test(hay) && /予約/.test(hay)) return "グッズ予約";
  if (/グッズ/.test(hay) && /(発売|販売)/.test(hay)) return "グッズ発売";
  if (/コラボ/.test(hay)) return "コラボ";
  if (/ライブ|公演|フェス|イベント/.test(hay)) return "ライブ/イベント";
  return "その他";
}

/* ---------------- 日付ユーティリティ ---------------- */
const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
function todayStart() {
  const t = new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
}
function daysUntil(d) {
  return Math.round((d.getTime() - todayStart().getTime()) / 86400000);
}
function fmtDate(d) {
  if (!d) return "";
  return d.getFullYear() + "/" + (d.getMonth() + 1) + "/" + d.getDate() + "（" + WEEK[d.getDay()] + "）";
}
function parseDateStr(s) {
  if (!s) return null;
  const m = String(s).match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3]);
}

/* ---------------- gviz 読み込み ---------------- */
function cellVal(row, i) {
  const cell = (row.c || [])[i];
  if (!cell) return "";
  if (cell.f != null) return String(cell.f);
  if (cell.v != null) return String(cell.v);
  return "";
}
function cellDate(cell) {
  if (!cell) return null;
  const v = cell.v;
  if (typeof v === "string") {
    const m = v.match(/^Date\((\d+),(\d+),(\d+)/);
    if (m) return new Date(+m[1], +m[2], +m[3]);
  }
  const s = cell.f != null ? String(cell.f) : typeof v === "string" ? v : "";
  return parseDateStr(s);
}
function extractUrl(s) {
  const m = String(s || "").match(/https?:\/\/[^\s"'<>）)]+/);
  return m ? m[0] : "";
}

/* 列の対応付け: ヘッダー名があれば名前で、なければ位置（A〜K）で読む。
   想定列: Aイベント名 B区分 C開催日 D時間 E会場 F申込開始日
           G申込締切日 H申込状況 I元投稿URL J備考 Kカテゴリ(任意) */
const FIELD_HEADERS = {
  name: ["イベント名", "名称", "タイトル", "名前"],
  type: ["区分", "種別", "フェーズ"],
  date: ["開催日", "発売日", "日付", "実施日"],
  time: ["時間", "時刻"],
  venue: ["会場", "場所"],
  start: ["申込開始日", "予約開始日", "受付開始日", "開始日"],
  deadline: ["申込締切日", "予約締切日", "受付締切日", "締切日", "締切"],
  status: ["申込状況", "状況", "ステータス"],
  url: ["元投稿URL", "URL", "リンク", "元リンク"],
  note: ["備考", "メモ", "詳細"],
  category: ["カテゴリ", "カテゴリー", "分類"],
};
const FIELD_ORDER = ["name", "type", "date", "time", "venue", "start", "deadline", "status", "url", "note", "category"];

function mapColumns(headerTexts) {
  const map = {};
  headerTexts.forEach((h, i) => {
    const t = String(h || "").trim();
    for (const field of Object.keys(FIELD_HEADERS)) {
      if (map[field] === undefined && FIELD_HEADERS[field].includes(t)) map[field] = i;
    }
  });
  // 名前列が取れなければ位置ベースにフォールバック
  if (map.name === undefined) {
    FIELD_ORDER.forEach((f, i) => { map[f] = i; });
  }
  return map;
}
function looksLikeHeader(texts) {
  const joined = texts.join(" ");
  return /イベント名|開催日|申込締切|区分/.test(joined);
}

function rowsToItems(table) {
  const rows = (table && table.rows) || [];
  const colLabels = ((table && table.cols) || []).map((c) => (c && c.label) || "");
  let map;
  let dataRows = rows;
  if (looksLikeHeader(colLabels)) {
    map = mapColumns(colLabels);
  } else if (rows.length && looksLikeHeader((rows[0].c || []).map((_, i) => cellVal(rows[0], i)))) {
    map = mapColumns((rows[0].c || []).map((_, i) => cellVal(rows[0], i)));
    dataRows = rows.slice(1);
  } else {
    map = mapColumns([]);
  }
  const items = [];
  let lastName = "";
  for (const r of dataRows) {
    const c = r.c || [];
    const get = (f) => (map[f] === undefined ? "" : cellVal(r, map[f]).trim());
    const getDate = (f) => (map[f] === undefined ? null : cellDate(c[map[f]]));
    let name = get("name");
    if (name) lastName = name;
    else name = lastName; // 同名イベントの続き行（区分違い）を許容
    if (!name) continue;
    const item = {
      name: name,
      type: get("type"),
      date: getDate("date"),
      dateText: get("date"),
      time: get("time"),
      venue: get("venue"),
      start: getDate("start"),
      deadline: getDate("deadline"),
      status: get("status"),
      url: extractUrl(get("url")),
      note: get("note"),
      category: get("category"),
    };
    item.category = detectCategory(item);
    items.push(item);
  }
  return items;
}

function loadSheetOnce(sheetName) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), 10000);
    window.google = window.google || {};
    window.google.visualization = window.google.visualization || {};
    window.google.visualization.Query = window.google.visualization.Query || {};
    window.google.visualization.Query.setResponse = (resp) => {
      clearTimeout(timer);
      if (resp && resp.table) resolve(resp.table);
      else reject(new Error("no table"));
    };
    const sc = document.createElement("script");
    let src = "https://docs.google.com/spreadsheets/d/" + SHEET_ID + "/gviz/tq?tqx=out:json";
    if (sheetName) src += "&sheet=" + encodeURIComponent(sheetName);
    sc.src = src;
    sc.onerror = () => { clearTimeout(timer); reject(new Error("load error")); };
    document.head.appendChild(sc);
  });
}

async function loadFromSheet() {
  try {
    return rowsToItems(await loadSheetOnce(SHEET_NAME));
  } catch (e) {
    // シート名が違う場合は先頭シートを試す
    return rowsToItems(await loadSheetOnce(""));
  }
}

/* ---------------- data/events.json 読み込み（正のデータ源） ---------------- */
function jsonToItems(data) {
  const list = Array.isArray(data) ? data : (data && data.events) || [];
  return list
    .filter((e) => e && e.name)
    .map((e) => {
      const item = {
        name: String(e.name),
        type: "",
        date: parseDateStr(e.event_date),
        dateText: e.event_date || "",
        endDate: parseDateStr(e.event_end),
        time: e.time || "",
        venue: e.venue || "",
        start: parseDateStr(e.apply_start),
        deadline: parseDateStr(e.apply_deadline),
        phases: (e.phases || []).map((ph) => ({
          label: ph.label || "",
          kind: ph.kind || "",
          start: parseDateStr(ph.apply_start),
          deadline: parseDateStr(ph.apply_deadline),
        })),
        status: e.status || "",
        url: extractUrl(e.url || ""),
        note: e.body || e.note || "",
        category: e.category || "",
      };
      item.category = detectCategory(item);
      return item;
    });
}

async function loadFromJson() {
  const res = await fetch(DATA_URL, { cache: "no-cache" });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const items = jsonToItems(await res.json());
  if (!items.length) throw new Error("empty");
  return items;
}

/* ---------------- サンプルデータ（シート未設定/取得失敗時） ---------------- */
function offsetDate(days) {
  const d = todayStart();
  d.setDate(d.getDate() + days);
  return d;
}
function sampleItems() {
  const raw = [
    { name: "【サンプル】蓮ノ空 ライブ公演 Day.1", type: "先行抽選", date: offsetDate(30), time: "17:00開演", venue: "サンプル会場", start: offsetDate(-5), deadline: offsetDate(2), status: "受付中", url: "https://www.lovelive-anime.jp/hasunosora/", note: "表示確認用のサンプルです。", category: "ライブ/イベント" },
    { name: "【サンプル】With×MEETS 生放送", type: "", date: offsetDate(3), time: "21:00〜", venue: "アプリ内", start: null, deadline: null, status: "", url: "", note: "", category: "配信・生放送" },
    { name: "【サンプル】新シングルCD発売", type: "", date: offsetDate(14), time: "", venue: "", start: offsetDate(-10), deadline: offsetDate(6), status: "予約受付中", url: "", note: "店舗特典あり（サンプル）", category: "CD/Blu-ray発売" },
    { name: "【サンプル】ライブグッズ事前予約", type: "", date: offsetDate(25), time: "", venue: "通販", start: offsetDate(-2), deadline: offsetDate(9), status: "受付中", url: "", note: "", category: "グッズ予約" },
    { name: "【サンプル】新グッズ発売", type: "", date: offsetDate(7), time: "", venue: "店舗・通販", start: null, deadline: null, status: "", url: "", note: "", category: "グッズ発売" },
    { name: "【サンプル】コラボカフェ開催", type: "", date: offsetDate(10), time: "", venue: "サンプルカフェ", start: offsetDate(1), deadline: offsetDate(20), status: "申込前", url: "", note: "", category: "コラボ" },
    { name: "【サンプル】ゲーム内イベント開催", type: "", date: offsetDate(1), time: "12:00〜", venue: "アプリ内", start: null, deadline: offsetDate(8), status: "開催中", url: "", note: "", category: "ゲーム内イベント" },
    { name: "【サンプル】終了したイベント", type: "", date: offsetDate(-7), time: "", venue: "", start: null, deadline: offsetDate(-14), status: "開催終了", url: "", note: "「終了分も表示」で見えます。", category: "ライブ/イベント" },
  ];
  return raw.map((it) => Object.assign({ dateText: "" }, it));
}

/* ---------------- 表示 ----------------
   タブ: まとめ（ベントー）/ リスト / カレンダー / お気に入り。ボトムバーで切替。
   初期表示は常にまとめ（タブの選択は保持しない）。
   一覧の既定の並びは「締切が近い順」:
     1) 未来の締切（本体・各フェーズのうち直近）があるものを締切日の昇順
     2) 未来の締切がないものはその後ろに開催日・発売日の昇順
   同日の場合は開催日・発売日、次に名前で並べる。
   カレンダーは絞り込み（カテゴリ・検索）と連動し、まとめは常に全体を見る。 */
function startOfWeek(d) {
  const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  s.setDate(s.getDate() - s.getDay());
  return s;
}

const state = {
  items: [],
  tab: "bento",
  preset: null,
  filter: "すべて",
  query: "",
  sort: "deadline",
  showPast: false,
  cols: 1,
  filterOpen: false,
  calMode: "month",
  calYear: todayStart().getFullYear(),
  calMonth: todayStart().getMonth(),
  selected: todayStart(),
  weekStart: startOfWeek(todayStart()),
  weekScrollPending: false,
  favorites: new Set(),
};

function setItems(items) {
  state.items = items;
  state.items.forEach((it, i) => { it._idx = i; });
}

/* ---------------- お気に入り ----------------
   星マークで登録/解除し、localStorage に保持する。
   キーは「名前|開催日(yyyy-mm-dd)」で、Day.1/Day.2・第◯話などの
   分割項目も区別できる。日付が無い項目は名前のみで持つ。 */
const FAV_STORAGE_KEY = "hasu-favorites-v1";
let modalItem = null;
function favKey(item) {
  let d = "";
  if (item.date) {
    d = item.date.getFullYear() + "-" +
      String(item.date.getMonth() + 1).padStart(2, "0") + "-" +
      String(item.date.getDate()).padStart(2, "0");
  } else if (item.dateText) {
    d = String(item.dateText);
  }
  return item.name + "|" + d;
}
function isFavorite(item) {
  return state.favorites.has(favKey(item));
}
function favButtonHtml(item) {
  const fav = isFavorite(item);
  return '<button type="button" class="fav-btn' + (fav ? " active" : "") + '"' +
    ' data-fav-key="' + esc(favKey(item)) + '"' +
    ' aria-pressed="' + fav + '"' +
    ' aria-label="' + (fav ? "お気に入りを解除" : "お気に入りに登録") + '"' +
    ' title="' + (fav ? "お気に入りを解除" : "お気に入りに登録") + '">' +
    (fav ? "★" : "☆") + "</button>";
}
function favMarkHtml(item) {
  return isFavorite(item)
    ? '<span class="fav-mark" title="お気に入り" aria-label="お気に入り">★</span> '
    : "";
}
function saveFavorites() {
  try {
    localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(Array.from(state.favorites)));
  } catch (e) { /* 保存できなくても表示は続ける */ }
}
function favoriteItems() {
  const far = new Date(8640000000000000);
  return state.items.filter(isFavorite).sort((a, b) => {
    const pa = isPast(a), pb = isPast(b);
    if (pa !== pb) return pa ? 1 : -1; /* 終了分は後ろ */
    const ta = (a.date || far).getTime(), tb = (b.date || far).getTime();
    if (ta !== tb) return pa ? tb - ta : ta - tb;
    return a.name.localeCompare(b.name, "ja");
  });
}
function renderFavorites() {
  const items = favoriteItems();
  document.getElementById("fav-list").innerHTML =
    items.map((i) => cardHtml(i)).join("");
  document.getElementById("fav-empty").hidden = items.length > 0;
}
function updateModalFav() {
  const btn = document.getElementById("modal-fav");
  if (!btn) return;
  const fav = !!modalItem && isFavorite(modalItem);
  btn.classList.toggle("active", fav);
  btn.textContent = fav ? "★" : "☆";
  btn.setAttribute("aria-pressed", String(fav));
  btn.setAttribute("aria-label", fav ? "お気に入りを解除" : "お気に入りに登録");
  btn.title = fav ? "お気に入りを解除" : "お気に入りに登録";
}
function toggleFavorite(item) {
  if (!item) return;
  const key = favKey(item);
  if (state.favorites.has(key)) state.favorites.delete(key);
  else state.favorites.add(key);
  saveFavorites();
  /* リスト側の星はその場で更新し、カードの開閉状態を保つ */
  document.querySelectorAll(".fav-btn").forEach((b) => {
    if (b.dataset.favKey !== key) return;
    const fav = state.favorites.has(key);
    b.classList.toggle("active", fav);
    b.textContent = fav ? "★" : "☆";
    b.setAttribute("aria-pressed", String(fav));
    b.setAttribute("aria-label", fav ? "お気に入りを解除" : "お気に入りに登録");
    b.title = fav ? "お気に入りを解除" : "お気に入りに登録";
    const card = b.closest(".card");
    if (card) card.classList.toggle("fav", fav);
  });
  renderFavorites();
  renderCalendar();
  renderBento();
  updateModalFav();
  updateSummary(visibleItems().length);
}

function isPast(item) {
  const t = todayStart();
  const end = item.endDate || item.date;
  const hasFutureDeadline =
    (item.deadline && item.deadline >= t) ||
    (item.phases || []).some((ph) => ph.deadline && ph.deadline >= t);
  if (end) return end < t && !hasFutureDeadline;
  if (item.deadline) return item.deadline < t && !hasFutureDeadline;
  return false;
}

/* 締切の候補（本体の申込締切＋各フェーズ締切）。ラベル付きで持つ */
function deadlineCandidates(item) {
  const list = [];
  for (const ph of item.phases || []) {
    if (ph.deadline) list.push({ date: ph.deadline, label: ph.label || "" });
  }
  if (item.deadline) list.push({ date: item.deadline, label: "" });
  return list;
}
/* カードの「締切日」項目に出すもの: 直近の未来の締切。無ければ直近の過去の締切 */
function displayDeadline(item) {
  const list = deadlineCandidates(item);
  if (!list.length) return null;
  const future = list.filter((c) => daysUntil(c.date) >= 0).sort((a, b) => a.date - b.date);
  if (future.length) return future[0];
  return list.slice().sort((a, b) => b.date - a.date)[0];
}
function nearestDeadline(item) {
  const c = displayDeadline(item);
  return c ? c.date : null;
}
/* 未来の締切だけ（並び順・まとめ用）。無ければ null */
function futureDeadline(item) {
  const c = displayDeadline(item);
  return c && daysUntil(c.date) >= 0 ? c : null;
}
function deadlineClass(item) {
  const dl = nearestDeadline(item);
  if (!dl) return "";
  const d = daysUntil(dl);
  if (d < 0) return "";
  if (d <= 3) return "urgent";
  if (d <= 7) return "soon";
  return "";
}
function deadlineBadge(item) {
  const dl = nearestDeadline(item);
  if (!dl) return "";
  const d = daysUntil(dl);
  if (d < 0) return "";
  if (d === 0) return "本日締切";
  if (d <= 7) return "締切まであと" + d + "日";
  return "";
}
function effectiveStatus(item) {
  if (item.status && item.status !== "不明") return item.status;
  const t = todayStart();
  if (item.date && item.date < t) return "終了";
  if (item.start && item.start > t) return "申込前";
  if (item.deadline && item.deadline < t) return "受付終了";
  if (item.start || item.deadline) return "受付中";
  return "";
}
function esc(s) {
  return String(s || "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}
function fmtShort(d) {
  return (d.getMonth() + 1) + "/" + d.getDate() + "（" + WEEK[d.getDay()] + "）";
}
function countdownText(d) {
  const n = daysUntil(d);
  if (n === 0) return "本日";
  if (n > 0) return "あと" + n + "日";
  return "";
}

/* ---------------- 絞り込み ---------------- */
function renderFilters() {
  const counts = { "すべて": state.items.length };
  for (const cat of CATEGORIES) counts[cat] = state.items.filter((i) => i.category === cat).length;
  const el = document.getElementById("filters");
  el.innerHTML = "";
  for (const cat of ["すべて"].concat(CATEGORIES)) {
    if (cat !== "すべて" && counts[cat] === 0) continue;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip" + (state.filter === cat ? " active" : "");
    btn.innerHTML = esc(cat) + '<span class="count">' + counts[cat] + "</span>";
    btn.addEventListener("click", () => { state.filter = cat; state.preset = null; render(); });
    el.appendChild(btn);
  }
  updateFilterSummary();
}

/* 閉じていても適用中が分かるよう、要約とバッジを出す */
function activeFilterParts() {
  const parts = [];
  if (state.preset) parts.push(state.preset.label);
  if (state.filter !== "すべて") parts.push(state.filter);
  if (state.query) parts.push("「" + state.query + "」");
  if (state.sort !== "deadline") parts.push("開催日・発売日順");
  if (state.showPast) parts.push("終了分も表示");
  return parts;
}
function updateFilterSummary() {
  const parts = activeFilterParts();
  document.getElementById("filter-summary").textContent =
    parts.length ? parts.join(" ／ ") : "すべて表示中・締切が近い順";
  const badge = document.getElementById("filter-badge");
  badge.hidden = parts.length === 0;
  badge.textContent = parts.length ? "適用中 " + parts.length : "";
}
function applyFilterOpen() {
  document.getElementById("filter-body").hidden = !state.filterOpen;
  document.getElementById("filter-toggle").setAttribute("aria-expanded", String(state.filterOpen));
}

/* カテゴリ・検索の絞り込み（一覧とカレンダーで共通） */
function filteredItems() {
  let items = state.items.slice();
  if (state.filter !== "すべて") items = items.filter((i) => i.category === state.filter);
  if (state.query) {
    const q = state.query.toLowerCase();
    items = items.filter((i) =>
      [i.name, i.type, i.venue, i.note, i.category]
        .concat((i.phases || []).map((ph) => ph.label))
        .join(" ").toLowerCase().includes(q));
  }
  return items;
}

/* まとめタイルから来た時の条件（件数がタイルと一致するよう項目単位で数える） */
function hasDateInRange(item, from, to) {
  const inRange = (d) => d && d >= from && d <= to;
  if (item.date && item.date <= to && (item.endDate || item.date) >= from) return true;
  if (inRange(item.start) || inRange(item.deadline)) return true;
  return (item.phases || []).some((ph) => inRange(ph.start) || inRange(ph.deadline));
}
function presetMatch(item) {
  if (!state.preset) return true;
  const type = state.preset.type;
  if (type === "future") return !isPast(item);
  if (type === "deadline3" || type === "deadline7") {
    const fd = futureDeadline(item);
    return !!fd && daysUntil(fd.date) <= (type === "deadline3" ? 3 : 7);
  }
  if (type === "deadlines") return !!futureDeadline(item);
  if (type === "week7") {
    const from = todayStart();
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 6);
    return !isPast(item) && hasDateInRange(item, from, to);
  }
  if (type === "upcoming") {
    return !isPast(item) && !!item.date && (item.endDate || item.date) >= todayStart();
  }
  return true;
}
/* まとめのタイルから、条件を付けたリストへ移動する */
function goToPresetList(type, label, sort) {
  state.preset = { type: type, label: label };
  state.filter = "すべて";
  state.query = "";
  state.showPast = false;
  state.sort = sort === "date" ? "date" : "deadline";
  document.getElementById("search").value = "";
  document.getElementById("sort").value = state.sort;
  document.getElementById("show-past").checked = false;
  setTab("list", true);
}

function visibleItems() {
  let items = filteredItems();
  if (state.preset) items = items.filter(presetMatch);
  else if (!state.showPast) items = items.filter((i) => !isPast(i));
  const far = new Date(8640000000000000);
  const eventTime = (i) => (i.date || i.deadline || far).getTime();
  items.sort((a, b) => {
    if (state.sort === "deadline") {
      const fa = futureDeadline(a);
      const fb = futureDeadline(b);
      if (fa && fb && fa.date.getTime() !== fb.date.getTime()) return fa.date - fb.date;
      if (fa && !fb) return -1;
      if (!fa && fb) return 1;
    }
    if (eventTime(a) !== eventTime(b)) return eventTime(a) - eventTime(b);
    return a.name.localeCompare(b.name, "ja");
  });
  return items;
}

/* ---------------- Googleカレンダーに追加（項目ごと） ---------------- */
function pad2(n) { return String(n).padStart(2, "0"); }
function basicDate(d) {
  return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
}
function basicDateTime(d) {
  return basicDate(d) + "T" + pad2(d.getHours()) + pad2(d.getMinutes()) + "00";
}
/* time文字列から開始時刻。開演表記があれば開演を優先（ICS生成側と同仕様） */
function parseStartTime(text) {
  const t = String(text || "");
  let m = t.match(/(\d{1,2}):(\d{2})\s*開演/);
  const curtain = !!m;
  if (!m) m = t.match(/(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const hour = Number(m[1]), minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  return { hour, minute, curtain };
}
function googleCalUrl(text, dates, details, location) {
  const params = new URLSearchParams({ action: "TEMPLATE", text, dates });
  if (details) params.set("details", details);
  if (location) params.set("location", location);
  params.set("ctz", "Asia/Tokyo");
  return "https://calendar.google.com/calendar/render?" + params.toString();
}
function itemDetailsText(item) {
  const lines = [];
  if (item.category) lines.push("カテゴリ: " + item.category);
  if (item.venue) lines.push("会場: " + item.venue);
  if (item.time) lines.push("時間: " + item.time);
  if (item.note) lines.push(item.note);
  if (item.url) lines.push("元リンク: " + item.url);
  lines.push("蓮ノ空まとめ: https://nyanpre.github.io/hasu-infoboard/");
  return lines.join("\n");
}
/* 詳細アコーディオン内の「Googleカレンダーに追加」リンク群 */
function googleCalLinksHtml(item) {
  const links = [];
  if (item.date) {
    const st = parseStartTime(item.time);
    let dates;
    if (st) {
      const start = new Date(item.date);
      start.setHours(st.hour, st.minute, 0, 0);
      const end = new Date(start.getTime() + (st.curtain ? 2 : 1) * 60 * 60 * 1000);
      dates = basicDateTime(start) + "/" + basicDateTime(end);
    } else {
      const endDay = item.endDate && item.endDate > item.date ? item.endDate : item.date;
      const end = new Date(endDay);
      end.setDate(end.getDate() + 1);
      dates = basicDate(item.date) + "/" + basicDate(end);
    }
    links.push('<a href="' + esc(googleCalUrl(item.name, dates, itemDetailsText(item), item.venue)) +
      '" target="_blank" rel="noopener">Googleカレンダーに追加 ↗</a>');
  }
  const dl = displayDeadline(item);
  if (dl) {
    const end = new Date(dl.date);
    end.setDate(end.getDate() + 1);
    const word = /予約/.test(item.category) ? "予約締切" : "申込締切";
    const text = "〆" + word + (dl.label ? "（" + dl.label + "）" : "") + " " + item.name;
    links.push('<a href="' + esc(googleCalUrl(text, basicDate(dl.date) + "/" + basicDate(end),
      itemDetailsText(item), item.venue)) +
      '" target="_blank" rel="noopener">締切をGoogleカレンダーに追加 ↗</a>');
  }
  return links.length ? '<p class="source gcal-links">' + links.join("") + "</p>" : "";
}

/* ---------------- カード ---------------- */
function cardHtml(item, opts) {
  const dc = deadlineClass(item);
  const badge = deadlineBadge(item);
  const status = effectiveStatus(item);
  const statusClass = dc === "urgent" ? "status urgent" : /受付中|開催中|予約/.test(status) ? "status open" : "status";
  const isRelease = /発売/.test(item.category);
  const dateLabel = isRelease ? "発売日" : "開催日";
  const periodLabel = item.category === "グッズ予約" || /予約/.test(status) ? "予約期間" : "申込期間";

  /* 常時表示: 開催/発売日と締切日（独立した項目として） */
  let key = "";
  let dateText = item.date ? fmtDate(item.date) : item.dateText;
  if (item.date && item.endDate && item.endDate.getTime() !== item.date.getTime()) {
    dateText += " 〜 " + fmtDate(item.endDate);
  }
  if (dateText) key += "<dt>" + dateLabel + "</dt><dd>" + esc(dateText) + (item.time ? " " + esc(item.time) : "") + "</dd>";
  else if (item.time) key += "<dt>時間</dt><dd>" + esc(item.time) + "</dd>";

  const dl = displayDeadline(item);
  if (dl) {
    const d = daysUntil(dl.date);
    const sub = [];
    if (dl.label) sub.push(dl.label);
    if (d === 0) sub.push("本日");
    else if (d > 0) sub.push("あと" + d + "日");
    key +=
      "<dt>締切日</dt>" +
      '<dd class="deadline ' + dc + '">' + esc(fmtDate(dl.date)) +
      (sub.length ? ' <span class="sub">（' + esc(sub.join("・")) + "）</span>" : "") +
      "</dd>";
  }

  /* アコーディオン内: 会場・申込期間・フェーズ・備考・元リンク */
  let meta = "";
  if (item.venue) meta += "<dt>会場</dt><dd>" + esc(item.venue) + "</dd>";
  if (item.start || item.deadline) {
    const period = (item.start ? fmtDate(item.start) : "") + " 〜 " + (item.deadline ? fmtDate(item.deadline) : "");
    meta += "<dt>" + periodLabel + "</dt><dd>" + esc(period) + "</dd>";
  }
  if (item.type) meta += "<dt>区分</dt><dd>" + esc(item.type) + "</dd>";

  let phasesHtml = "";
  if (item.phases && item.phases.length) {
    phasesHtml =
      '<ul class="phases">' +
      item.phases.map((ph) => {
        const d = ph.deadline ? daysUntil(ph.deadline) : null;
        const cls = d === null || d < 0 ? "" : d <= 3 ? "urgent" : d <= 7 ? "soon" : "";
        const period = (ph.start ? fmtDate(ph.start) + " 〜 " : "") +
          (ph.deadline ? "締切日 " + fmtDate(ph.deadline) : "");
        const phBadge = d === 0 ? "（本日締切）" : d !== null && d > 0 && d <= 7 ? "（締切まであと" + d + "日）" : "";
        return (
          '<li class="' + cls + '"><span class="phase-label">' +
          esc(ph.label) + (ph.kind ? "（" + esc(ph.kind) + "）" : "") +
          "</span> " + esc(period) + esc(phBadge) + "</li>"
        );
      }).join("") +
      "</ul>";
  }

  const detailInner =
    (meta ? '<dl class="meta">' + meta + "</dl>" : "") +
    phasesHtml +
    (item.note ? '<p class="note">' + esc(item.note) + "</p>" : "") +
    (item.url ? '<p class="source"><a href="' + esc(item.url) + '" target="_blank" rel="noopener">元リンクを開く ↗</a></p>' : "") +
    googleCalLinksHtml(item);

  return (
    '<article class="card ' + dc + (isPast(item) ? " past" : "") +
    (isFavorite(item) ? " fav" : "") + '">' +
    '<div class="card-head">' +
    '<span class="cat" data-cat="' + esc(item.category) + '">' + esc(item.category) + "</span>" +
    (opts && opts.contextLabel
      ? '<span class="kind kind-' + esc(opts.contextKind || "") + '">' + esc(opts.contextLabel) + "</span>" +
        (opts.contextSub ? '<span class="status">（' + esc(opts.contextSub) + "）</span>" : "")
      : "") +
    (status ? '<span class="' + statusClass + '">' + esc(status) + "</span>" : "") +
    (badge ? '<span class="deadline-badge ' + dc + '">' + esc(badge) + "</span>" : "") +
    (opts && opts.hideFav ? "" : favButtonHtml(item)) +
    "</div>" +
    "<h2>" + esc(item.name) + "</h2>" +
    (key ? '<dl class="keyrows">' + key + "</dl>" : "") +
    (detailInner
      ? '<details class="detail"><summary>詳細</summary><div class="detail-body">' + detailInner + "</div></details>"
      : "") +
    "</article>"
  );
}

/* ---------------- 詳細モーダル ---------------- */
let modalReturnFocus = null;
function openModal(item, context) {
  if (!item) return;
  modalReturnFocus = document.activeElement;
  const ctx = document.getElementById("modal-context");
  ctx.textContent = context || "";
  ctx.hidden = !context;
  modalItem = item;
  document.getElementById("modal-body").innerHTML = cardHtml(item, { hideFav: true });
  updateModalFav();
  document.getElementById("modal").hidden = false;
  document.body.classList.add("modal-open");
  document.getElementById("modal-close").focus();
}
function closeModal() {
  modalItem = null;
  document.getElementById("modal").hidden = true;
  document.body.classList.remove("modal-open");
  if (modalReturnFocus && modalReturnFocus.focus) modalReturnFocus.focus();
  modalReturnFocus = null;
}
function openModalByIdx(idx, context) {
  const item = state.items[Number(idx)];
  if (item) openModal(item, context);
}

/* ---------------- カレンダー ----------------
   月表示と週表示。絞り込み（カテゴリ・検索）と連動する
   （終了分の表示切替とは連動しない。過去日もそのまま見えるようにするため） */
const KIND_LABEL = { event: "開催", release: "発売", start: "申込開始", deadline: "申込締切" };
const KIND_SHORT = { event: "開催", release: "発売", start: "開始", deadline: "締切" };
const KIND_ORDER = { deadline: 0, start: 1, event: 2, release: 2 };

/* 予定チップの色はカテゴリで分ける（スペース側仕様）。締切は赤で統一 */
function chipClass(e) {
  if (e.kind === "deadline") return "chip-deadline";
  const c = e.category || "";
  if (/ライブ|イベント/.test(c) && !/ゲーム/.test(c)) return "chip-live";
  if (/配信|生放送/.test(c)) return "chip-stream";
  if (/CD|Blu-ray/.test(c)) return "chip-disc";
  if (/グッズ予約/.test(c)) return "chip-goods-reserve";
  if (/グッズ発売/.test(c)) return "chip-goods";
  if (/コラボ/.test(c)) return "chip-collab";
  if (/ゲーム/.test(c)) return "chip-game";
  return "chip-disc";
}

/* チップ表示名: シリーズ接頭辞を除いて識別部分を先に（スペース側 shortName と同じ） */
function shortName(name) {
  return String(name || "")
    .replace(/ラブライブ！蓮ノ空女学院スクールアイドルクラブ/g, "")
    .replace(/蓮ノ空女学院スクールアイドルクラブ/g, "")
    .replace(/Link Live Dream/g, "")
    .replace(/LoveLive! Series 15th Anniversary/g, "")
    .replace(/^\s*～/, "")
    .trim();
}

function dateKey(d) {
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}

/* 日付キー -> [{kind, name, sub, idx, date}]。本体とフェーズで同じ日・同じ種類が
   重なる場合はフェーズ名のある方を残して1件にする */
function calendarEntries(items) {
  const map = new Map();
  const add = (date, kind, item, sub) => {
    if (!date) return;
    const key = dateKey(date);
    if (!map.has(key)) map.set(key, []);
    const list = map.get(key);
    const dup = list.find((e) => e.kind === kind && e.idx === item._idx);
    if (dup) {
      if (!dup.sub && sub) dup.sub = sub;
      return;
    }
    list.push({ kind: kind, name: item.name, sub: sub || "", idx: item._idx, date: date, fav: isFavorite(item), category: item.category || "" });
  };
  for (const item of items || filteredItems()) {
    const isRelease = /発売/.test(item.category);
    if (item.date) {
      const end = item.endDate && item.endDate > item.date ? item.endDate : item.date;
      const cur = new Date(item.date);
      let guard = 0;
      while (cur <= end && guard < 62) {
        add(new Date(cur), isRelease ? "release" : "event", item, "");
        cur.setDate(cur.getDate() + 1);
        guard++;
      }
    }
    /* スペース側仕様: カレンダーに出すのは開催・発売日と締切日だけ（申込開始は出さない） */
    for (const ph of item.phases || []) {
      add(ph.deadline, "deadline", item, ph.label);
    }
    add(item.deadline, "deadline", item, "");
  }
  for (const list of map.values()) {
    list.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  }
  return map;
}

function selectDate(d) {
  state.selected = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  state.calYear = state.selected.getFullYear();
  state.calMonth = state.selected.getMonth();
  state.weekStart = startOfWeek(state.selected);
}

function weekTitle() {
  const s = state.weekStart;
  const e = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 6);
  return (s.getMonth() + 1) + "/" + s.getDate() + " 〜 " + (e.getMonth() + 1) + "/" + e.getDate();
}

function renderCalendar() {
  const isWeek = state.calMode === "week";
  document.getElementById("cal-month").hidden = isWeek;
  document.getElementById("cal-week-wrap").hidden = !isWeek;
  document.querySelectorAll(".cal-mode-btn").forEach((b) => {
    const active = b.dataset.mode === state.calMode;
    b.classList.toggle("active", active);
    b.setAttribute("aria-pressed", String(active));
  });
  document.getElementById("cal-prev").setAttribute("aria-label", isWeek ? "前の週" : "前の月");
  document.getElementById("cal-next").setAttribute("aria-label", isWeek ? "次の週" : "次の月");
  document.getElementById("cal-title").textContent =
    isWeek ? weekTitle() : state.calYear + "年" + (state.calMonth + 1) + "月";

  const entries = calendarEntries();
  const today = todayStart();
  if (isWeek) renderWeek(entries, today);
  else renderMonth(entries, today);
  renderDayPanel(entries);
}

function renderMonth(entries, today) {
  const first = new Date(state.calYear, state.calMonth, 1);
  const startCell = new Date(state.calYear, state.calMonth, 1 - first.getDay());
  const grid = document.getElementById("cal-grid");
  grid.innerHTML = "";

  for (let i = 0; i < 42; i++) {
    const d = new Date(startCell.getFullYear(), startCell.getMonth(), startCell.getDate() + i);
    const list = entries.get(dateKey(d)) || [];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cal-day-cell";
    if (d.getMonth() !== state.calMonth) btn.classList.add("other");
    if (d.getTime() === today.getTime()) btn.classList.add("today");
    if (d.getTime() === state.selected.getTime()) btn.classList.add("selected");
    if (d.getDay() === 0) btn.classList.add("sun");
    if (d.getDay() === 6) btn.classList.add("sat");
    if (list.length) btn.classList.add("has-entries");
    btn.setAttribute("aria-pressed", String(d.getTime() === state.selected.getTime()));
    const hasFav = list.some((e) => e.fav);
    if (hasFav) btn.classList.add("has-fav");
    btn.dataset.date = dateKey(d);
    btn.setAttribute("aria-label", fmtDate(d) + (list.length ? "、" + list.length + "件" : "") +
      (hasFav ? "、お気に入りあり" : ""));
    /* マスの中に予定名の横書きチップ（Googleカレンダー風）。色で種類を示し、
       名前は省略して何文字か見えるようにする。多い日は +N でまとめる */
    const MAX_CHIPS = 3;
    const chips = list.slice(0, MAX_CHIPS).map((e) =>
      '<span class="cal-chip ' + chipClass(e) + '" title="' +
      esc(KIND_LABEL[e.kind] + (e.sub ? "（" + e.sub + "）" : "") + " " + e.name) + '">' +
      (e.kind === "deadline" ? '<span class="chip-mark" aria-hidden="true">〆</span>' : "") +
      '<span class="cal-chip-name">' + esc(shortName(e.name)) + "</span></span>"
    ).join("");
    const more = list.length > MAX_CHIPS
      ? '<span class="cal-more">他' + (list.length - MAX_CHIPS) + "件</span>" : "";
    btn.innerHTML =
      '<span class="cal-num">' + d.getDate() + "</span>" +
      (hasFav ? '<span class="cal-fav-star" aria-hidden="true">★</span>' : "") +
      (list.length ? '<span class="cal-chips">' + chips + more + "</span>" : "");
    btn.addEventListener("click", () => {
      selectDate(d);
      renderCalendar();
      const again = grid.querySelector('[data-date="' + dateKey(d) + '"]');
      if (again) again.focus();
    });
    grid.appendChild(btn);
  }
}

function renderWeek(entries, today) {
  const grid = document.getElementById("cal-week-grid");
  grid.innerHTML = "";
  for (let i = 0; i < 7; i++) {
    const d = new Date(state.weekStart.getFullYear(), state.weekStart.getMonth(), state.weekStart.getDate() + i);
    const list = entries.get(dateKey(d)) || [];
    const col = document.createElement("div");
    col.className = "week-day";
    if (d.getTime() === today.getTime()) col.classList.add("today");
    if (d.getTime() === state.selected.getTime()) col.classList.add("selected");
    if (d.getDay() === 0) col.classList.add("sun");
    if (d.getDay() === 6) col.classList.add("sat");
    if (list.length) col.classList.add("has-entries");
    col.dataset.date = dateKey(d);
    const hasFav = list.some((e) => e.fav);
    if (hasFav) col.classList.add("has-fav");

    const head = document.createElement("button");
    head.type = "button";
    head.className = "week-day-head";
    head.setAttribute("aria-label", fmtDate(d) + (list.length ? "、" + list.length + "件" : "") +
      (hasFav ? "、お気に入りあり" : ""));
    head.innerHTML =
      '<span class="week-dow">' + WEEK[d.getDay()] + "</span>" +
      '<span class="week-num">' + d.getDate() + "</span>" +
      (hasFav ? '<span class="week-fav-star" aria-hidden="true">★</span>' : "");
    head.addEventListener("click", () => { selectDate(d); renderCalendar(); });
    col.appendChild(head);

    const ul = document.createElement("ul");
    ul.className = "week-items";
    if (!list.length) {
      ul.innerHTML = '<li class="week-none">—</li>';
    } else {
      ul.innerHTML = list.map((e) =>
        "<li>" +
        '<button type="button" class="week-item ' + chipClass(e) + '" data-idx="' + e.idx + '"' +
        ' title="' + esc(KIND_LABEL[e.kind] + (e.sub ? "（" + e.sub + "）" : "") + " " + e.name) + '"' +
        ' aria-label="' + esc(KIND_LABEL[e.kind] + (e.sub ? "（" + e.sub + "）" : "") + " " + e.name) + '"' +
        ' data-context="' + esc(fmtDate(d) + " " + KIND_LABEL[e.kind] + (e.sub ? "（" + e.sub + "）" : "")) + '">' +
        (e.kind === "deadline" ? '<span class="chip-mark" aria-hidden="true">〆</span>' : "") +
        (e.fav ? '<span class="fav-mark" aria-hidden="true">★</span>' : "") +
        '<span class="week-name">' + esc(shortName(e.name)) + "</span>" +
        "</button></li>"
      ).join("");
    }
    col.appendChild(ul);
    grid.appendChild(col);
  }
  if (state.weekScrollPending) {
    state.weekScrollPending = false;
    const wrap = document.getElementById("cal-week-wrap");
    const sel = grid.querySelector(".week-day.selected");
    if (sel && wrap.scrollWidth > wrap.clientWidth) {
      const left = sel.getBoundingClientRect().left - wrap.getBoundingClientRect().left + wrap.scrollLeft;
      wrap.scrollLeft = Math.max(0, left - (wrap.clientWidth - sel.clientWidth) / 2);
    }
  }
}

/* 選択日の項目はリストと同じカードで出す（長い名前でも折り返して収まる）。
   その日の種類（開催/発売/申込開始/申込締切）はカード頭のチップで示す。 */
function renderDayPanel(entries) {
  const sel = state.selected;
  document.getElementById("cal-day-title").textContent =
    sel.getFullYear() + "/" + (sel.getMonth() + 1) + "/" + sel.getDate() + "(" + WEEK[sel.getDay()] + ")";
  const dayList = entries.get(dateKey(sel)) || [];
  const listEl = document.getElementById("cal-day-list");
  /* 同じ日の再描画（お気に入り切替など）では開いている詳細を保つ。
     日付タップで日が変われば展開は閉じる（スペース仕様） */
  const sameDay = listEl.dataset.dayKey === dateKey(sel);
  const openIdx = new Set();
  if (sameDay) {
    listEl.querySelectorAll(".card").forEach((card, i) => {
      const det = card.querySelector("details.detail");
      if (det && det.open) openIdx.add(i);
    });
  }
  listEl.dataset.dayKey = dateKey(sel);
  listEl.innerHTML = dayList.length
    ? dayList.map((e) => {
        const item = state.items[e.idx];
        return item
          ? cardHtml(item, { contextKind: e.kind, contextLabel: KIND_LABEL[e.kind], contextSub: e.sub })
          : "";
      }).join("")
    : '<p class="cal-day-none">この日の予定はありません。</p>';
  if (openIdx.size) {
    listEl.querySelectorAll(".card").forEach((card, i) => {
      if (!openIdx.has(i)) return;
      const det = card.querySelector("details.detail");
      if (det) det.open = true;
    });
  }
}

function moveCalendar(delta) {
  if (state.calMode === "week") {
    state.weekStart = new Date(state.weekStart.getFullYear(), state.weekStart.getMonth(), state.weekStart.getDate() + delta * 7);
  } else {
    const d = new Date(state.calYear, state.calMonth + delta, 1);
    state.calYear = d.getFullYear();
    state.calMonth = d.getMonth();
  }
  renderCalendar();
}

/* ---------------- まとめ（ベントー） ----------------
   一覧には置かず、ここにだけ置く。絞り込みには連動せず全体を見る。 */
function renderBento() {
  const grid = document.getElementById("bento-grid");
  if (!state.items.length) return;
  const future = state.items.filter((i) => !isPast(i));
  const today = todayStart();

  const deadlineList = future
    .map((item) => ({ item: item, dl: futureDeadline(item) }))
    .filter((x) => x.dl)
    .sort((a, b) => a.dl.date - b.dl.date || (a.item.date || a.dl.date) - (b.item.date || b.dl.date) || a.item.name.localeCompare(b.item.name, "ja"));
  const upcomingList = future
    .filter((i) => i.date && (i.endDate || i.date) >= today)
    .map((item) => ({ item: item, when: item.date >= today ? item.date : today }))
    .sort((a, b) => a.when - b.when || a.item.name.localeCompare(b.item.name, "ja"));

  const urgent3 = deadlineList.filter((x) => daysUntil(x.dl.date) <= 3).length;
  const soon7 = deadlineList.filter((x) => daysUntil(x.dl.date) <= 7).length;
  const weekTo = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 6);
  const weekCount = future.filter((i) => hasDateInRange(i, today, weekTo)).length;

  let html = "";

  /* 大タイル: いちばん近い締切 */
  if (deadlineList.length) {
    const top = deadlineList[0];
    const n = daysUntil(top.dl.date);
    html +=
      '<button type="button" class="tile tile-hero tile-hero-deadline" data-idx="' + top.item._idx + '"' +
      ' data-context="' + esc("締切日 " + fmtDate(top.dl.date) + (top.dl.label ? "（" + top.dl.label + "）" : "")) + '">' +
      '<span class="tile-heading">いちばん近い締切</span>' +
      '<span class="tile-countdown"><span class="num">' + (n === 0 ? "本日" : n) + "</span>" +
      (n === 0 ? "" : '<span class="unit">日後が締切</span>') + "</span>" +
      '<span class="tile-name" title="' + esc(top.item.name) + '">' + favMarkHtml(top.item) + esc(top.item.name) + "</span>" +
      '<span class="tile-sub">締切日 ' + esc(fmtDate(top.dl.date)) +
      (top.dl.label ? "（" + esc(top.dl.label) + "）" : "") +
      " ／ " + esc(top.item.category) + "</span>" +
      "</button>";
  } else {
    html += '<section class="tile tile-hero tile-hero-deadline"><h2>いちばん近い締切</h2>' +
      '<p class="tile-empty">今後の締切はありません。</p></section>';
  }

  const statTile = (preset, label, num, numCls, labelHtml) =>
    '<button type="button" class="tile tile-stat tile-link" data-preset="' + preset + '"' +
    ' data-preset-label="' + esc(label) + '" aria-label="' + esc(label) + 'をリストで見る">' +
    '<span class="num' + numCls + '">' + num + '<span class="unit">件</span></span>' +
    '<span class="label">' + labelHtml + "</span>" +
    '<span class="tile-go">リストで見る ›</span></button>';
  html +=
    statTile("deadline3", "締切まで3日以内", urgent3, urgent3 ? " danger" : "", "締切まで3日以内") +
    statTile("week7", "今日から7日間の予定", weekCount, "", "今日から7日間の予定");

  /* 次の開催・発売 */
  if (upcomingList.length) {
    const nx = upcomingList[0];
    const n = daysUntil(nx.when);
    const isRelease = /発売/.test(nx.item.category);
    html +=
      '<button type="button" class="tile tile-span2 tile-hero-next" data-idx="' + nx.item._idx + '"' +
      ' data-context="' + esc((isRelease ? "発売日 " : "開催日 ") + fmtDate(nx.item.date)) + '">' +
      '<span class="tile-heading">次の' + (isRelease ? "発売" : "開催") + "</span>" +
      '<span class="tile-countdown"><span class="num">' + (n === 0 ? "本日" : n) + "</span>" +
      (n === 0 ? "" : '<span class="unit">日後・' + esc(fmtShort(nx.item.date)) + "</span>") + "</span>" +
      '<span class="tile-name" title="' + esc(nx.item.name) + '">' + favMarkHtml(nx.item) + esc(nx.item.name) + "</span>" +
      '<span class="tile-sub">' + esc(fmtDate(nx.item.date)) +
      (nx.item.time ? " " + esc(nx.item.time) : "") +
      (nx.item.venue ? " ／ " + esc(nx.item.venue) : "") + "</span>" +
      "</button>";
  } else {
    html += '<section class="tile tile-span2"><h2>次の開催・発売</h2>' +
      '<p class="tile-empty">今後の開催・発売はありません。</p></section>';
  }

  /* 締切が近い順（上位5件） */
  html += '<section class="tile tile-span2"><div class="tile-head-row"><h2>締切が近い順</h2>' +
    (deadlineList.length
      ? '<button type="button" class="tile-more" data-preset="deadlines" data-preset-label="締切があるもの">すべて見る ›</button>'
      : "") +
    "</div>";
  if (deadlineList.length) {
    html += '<ul class="tile-rows">' + deadlineList.slice(0, 5).map((x) => {
      const n = daysUntil(x.dl.date);
      const cls = n <= 3 ? "urgent" : n <= 7 ? "soon" : "";
      return "<li>" +
        '<button type="button" class="tile-row" data-idx="' + x.item._idx + '"' +
        ' data-context="' + esc("締切日 " + fmtDate(x.dl.date) + (x.dl.label ? "（" + x.dl.label + "）" : "")) + '">' +
        '<span class="row-date ' + cls + '">' + esc(fmtShort(x.dl.date)) + "</span>" +
        '<span class="row-name" title="' + esc(x.item.name) + '">' + favMarkHtml(x.item) + esc(x.item.name) + "</span>" +
        (countdownText(x.dl.date)
          ? '<span class="row-count ' + cls + '">' + esc(countdownText(x.dl.date)) + "</span>"
          : "") +
        '<span class="row-sub" title="' + esc(x.item.category) + '">' + esc(categoryShort(x.item.category)) + "</span>" +
        "</button></li>";
    }).join("") + "</ul>";
  } else {
    html += '<p class="tile-empty">今後の締切はありません。</p>';
  }
  html += "</section>";

  /* 直近の開催・発売（上位5件） */
  html += '<section class="tile tile-span2"><div class="tile-head-row"><h2>直近の開催・発売</h2>' +
    (upcomingList.length
      ? '<button type="button" class="tile-more" data-preset="upcoming" data-preset-label="直近の開催・発売" data-preset-sort="date">すべて見る ›</button>'
      : "") +
    "</div>";
  if (upcomingList.length) {
    html += '<ul class="tile-rows">' + upcomingList.slice(0, 5).map((x) =>
      "<li>" +
      '<button type="button" class="tile-row" data-idx="' + x.item._idx + '"' +
      ' data-context="' + esc((/発売/.test(x.item.category) ? "発売日 " : "開催日 ") + fmtDate(x.item.date)) + '">' +
      '<span class="row-date">' + esc(fmtShort(x.item.date)) + "</span>" +
      '<span class="row-name" title="' + esc(x.item.name) + '">' + favMarkHtml(x.item) + esc(x.item.name) + "</span>" +
      '<span class="row-sub" title="' + esc(x.item.category) + '">' + esc(categoryShort(x.item.category)) + "</span>" +
      "</button></li>"
    ).join("") + "</ul>";
  } else {
    html += '<p class="tile-empty">今後の開催・発売はありません。</p>';
  }
  html += "</section>";

  /* カテゴリ別件数（今後の分）。押すとそのカテゴリでリストへ */
  const catCounts = CATEGORIES
    .map((cat) => ({ cat: cat, n: future.filter((i) => i.category === cat).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n);
  const maxCat = catCounts.length ? catCounts[0].n : 1;
  html += '<section class="tile tile-span2"><h2>カテゴリ別（今後の分）</h2>';
  if (catCounts.length) {
    html += '<ul class="cat-rows">' + catCounts.map((x) =>
      "<li>" +
      '<button type="button" class="cat-row" data-cat-filter="' + esc(x.cat) + '">' +
      '<span title="' + esc(x.cat) + '">' + esc(x.cat) + "</span>" +
      '<span class="cat-bar"><i style="width:' + Math.round((x.n / maxCat) * 100) + '%"></i></span>' +
      '<span class="cat-count">' + x.n + "件</span>" +
      "</button></li>"
    ).join("") + "</ul>";
  } else {
    html += '<p class="tile-empty">今後の情報はありません。</p>';
  }
  html += "</section>";

  html +=
    statTile("future", "今後の情報", future.length, "", "今後の情報（全" + state.items.length + "件中）") +
    statTile("deadline7", "締切まで7日以内", soon7, soon7 ? " warn" : "", "締切まで7日以内");

  grid.innerHTML = html;
}

/* ---------------- タブ・列数（列数とカレンダーの月/週だけ保持） ---------------- */
function applyCols() {
  for (const id of ["list", "fav-list"]) {
    const list = document.getElementById(id);
    list.classList.toggle("cols-2", state.cols === 2);
    list.classList.toggle("cols-1", state.cols !== 2);
  }
  document.querySelectorAll("[data-cols]").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.cols) === state.cols);
    b.setAttribute("aria-pressed", String(Number(b.dataset.cols) === state.cols));
  });
}
function setTab(tab, scrollTop) {
  if (!["list", "calendar", "bento", "favorites"].includes(tab)) tab = "bento";
  state.tab = tab;
  for (const name of ["list", "calendar", "bento", "favorites"]) {
    document.getElementById("view-" + name).hidden = name !== tab;
  }
  document.getElementById("ics-copy").addEventListener("click", async () => {
    const msg = document.getElementById("ics-copy-msg");
    try {
      await navigator.clipboard.writeText(ICS_URL);
      msg.textContent = "コピーしました";
    } catch (err) {
      msg.textContent = ICS_URL;
    }
    setTimeout(() => { msg.textContent = ""; }, 3000);
  });
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle("active", active);
    if (active) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  if (tab === "calendar" && state.calMode === "week") state.weekScrollPending = true;
  render();
  if (scrollTop) window.scrollTo(0, 0);
}
function loadPrefs() {
  try {
    const cols = Number(localStorage.getItem("hasu-cols"));
    if (cols === 1 || cols === 2) state.cols = cols;
    const mode = localStorage.getItem("hasu-cal-mode");
    if (mode === "month" || mode === "week") state.calMode = mode;
    const favs = JSON.parse(localStorage.getItem(FAV_STORAGE_KEY) || "[]");
    if (Array.isArray(favs)) {
      state.favorites = new Set(favs.filter((k) => typeof k === "string"));
    }
  } catch (e) { /* localStorageが使えない環境では既定値のまま */ }
}
function savePref(key, value) {
  try { localStorage.setItem(key, value); } catch (e) { /* 保存できなくても表示は続ける */ }
}

function render() {
  const presetBar = document.getElementById("preset-bar");
  presetBar.hidden = !state.preset;
  if (state.preset) {
    document.getElementById("preset-label").textContent = state.preset.label + " を表示中";
  }
  renderFilters();
  renderCalendar();
  renderBento();
  renderFavorites();
  const items = visibleItems();
  updateSummary(items.length);
  document.getElementById("list").innerHTML = items.map((i) => cardHtml(i)).join("");
  document.getElementById("empty").hidden = items.length > 0;
}

function updateSummary(listCount) {
  const urgentCount = state.items.filter((i) => deadlineClass(i) === "urgent").length;
  const urgentText = urgentCount ? " ／ <strong>締切3日以内が" + urgentCount + "件</strong>" : "";
  let summary;
  if (state.tab === "calendar") {
    summary = (activeFilterParts().length ? "絞り込み連動中" : "全" + state.items.length + "件の予定") + urgentText;
  } else if (state.tab === "bento") {
    summary = "今後" + state.items.filter((i) => !isPast(i)).length + "件" + urgentText;
  } else if (state.tab === "favorites") {
    summary = "お気に入り" + favoriteItems().length + "件" + urgentText;
  } else {
    summary = listCount + "件を表示中" + urgentText;
  }
  document.getElementById("summary").innerHTML = summary;
}

function showNotice(text) {
  const el = document.getElementById("notice");
  el.textContent = text;
  el.hidden = !text;
}

async function init() {
  loadPrefs();
  applyCols();
  applyFilterOpen();
  document.getElementById("sort").value = state.sort;

  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.addEventListener("click", () => setTab(b.dataset.tab, true));
  });
  document.getElementById("filter-toggle").addEventListener("click", () => {
    state.filterOpen = !state.filterOpen;
    applyFilterOpen();
  });
  document.getElementById("filter-reset").addEventListener("click", () => {
    state.preset = null;
    state.filter = "すべて";
    state.query = "";
    state.sort = "deadline";
    state.showPast = false;
    document.getElementById("search").value = "";
    document.getElementById("sort").value = "deadline";
    document.getElementById("show-past").checked = false;
    render();
  });
  document.getElementById("preset-clear").addEventListener("click", () => { state.preset = null; render(); });
  document.getElementById("search").addEventListener("input", (e) => { state.query = e.target.value.trim(); state.preset = null; render(); });
  document.getElementById("sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
  document.getElementById("show-past").addEventListener("change", (e) => { state.showPast = e.target.checked; state.preset = null; render(); });
  document.querySelectorAll("[data-cols]").forEach((b) => {
    b.addEventListener("click", () => {
      state.cols = Number(b.dataset.cols) === 2 ? 2 : 1;
      savePref("hasu-cols", String(state.cols));
      applyCols();
    });
  });
  document.getElementById("cal-prev").addEventListener("click", () => moveCalendar(-1));
  document.getElementById("cal-next").addEventListener("click", () => moveCalendar(1));
  document.getElementById("cal-today").addEventListener("click", () => {
    selectDate(todayStart());
    state.weekScrollPending = true;
    renderCalendar();
  });
  document.querySelectorAll(".cal-mode-btn").forEach((b) => {
    b.addEventListener("click", () => {
      state.calMode = b.dataset.mode === "week" ? "week" : "month";
      savePref("hasu-cal-mode", state.calMode);
      if (state.calMode === "week") state.weekScrollPending = true;
      renderCalendar();
    });
  });

  /* 詳細モーダル: まとめのタイル / 週表示の項目 / 選択日の項目から開く */
  const onItemClick = (e) => {
    const presetBtn = e.target.closest("[data-preset]");
    if (presetBtn) {
      goToPresetList(presetBtn.dataset.preset, presetBtn.dataset.presetLabel || "", presetBtn.dataset.presetSort);
      return;
    }
    const catBtn = e.target.closest("[data-cat-filter]");
    if (catBtn) {
      state.preset = null;
      state.filter = catBtn.dataset.catFilter;
      setTab("list", true);
      return;
    }
    const btn = e.target.closest("[data-idx]");
    if (btn) openModalByIdx(btn.dataset.idx, btn.dataset.context || "");
  };
  document.getElementById("bento-grid").addEventListener("click", onItemClick);

  /* カード全体タップで詳細を開閉する。リンク・ボタン・summary等の
     内側要素は本来の動作を優先し、二重発火させない。キーボードでは
     従来通り summary（詳細）にフォーカスして開閉できる。 */
  const onCardClick = (e) => {
    if (e.target.closest("a,button,input,select,textarea,label,summary")) return;
    const sel = window.getSelection && window.getSelection();
    if (sel && String(sel).trim()) return; /* テキスト選択中は開閉しない */
    const card = e.target.closest(".card");
    const det = card && card.querySelector("details.detail");
    if (det) det.open = !det.open;
  };
  document.getElementById("list").addEventListener("click", onCardClick);
  document.getElementById("fav-list").addEventListener("click", onCardClick);
  document.getElementById("modal-body").addEventListener("click", onCardClick);
  /* 星マーク: カード開閉に伝播させず、お気に入りだけ切り替える */
  const onFavClick = (e) => {
    const btn = e.target.closest(".fav-btn");
    if (!btn) return;
    e.stopPropagation();
    const key = btn.dataset.favKey;
    const container = e.currentTarget;
    let keyboardFocus = false;
    try { keyboardFocus = btn.matches(":focus-visible"); } catch (err) { /* 古い環境では無視 */ }
    const item = state.items.find((i) => favKey(i) === key);
    toggleFavorite(item);
    /* カレンダー・お気に入りは再描画されるため、星ボタンへフォーカスを戻す */
    if (keyboardFocus && document.activeElement === document.body) {
      container.querySelectorAll(".fav-btn").forEach((b) => {
        if (b.dataset.favKey === key) b.focus({ preventScroll: true });
      });
    }
  };
  document.getElementById("list").addEventListener("click", onFavClick);
  document.getElementById("fav-list").addEventListener("click", onFavClick);
  document.getElementById("modal-fav").addEventListener("click", () => toggleFavorite(modalItem));
  /* 別タブでお気に入りが変わったら追随する */
  window.addEventListener("storage", (e) => {
    if (e.key !== FAV_STORAGE_KEY) return;
    try {
      const favs = JSON.parse(e.newValue || "[]");
      state.favorites = new Set(
        (Array.isArray(favs) ? favs : []).filter((k) => typeof k === "string"));
    } catch (err) { state.favorites = new Set(); }
    render();
    updateModalFav();
  });
  document.getElementById("cal-week-grid").addEventListener("click", onItemClick);
  document.getElementById("cal-day-list").addEventListener("click", onCardClick);
  document.getElementById("cal-day-list").addEventListener("click", onFavClick);
  document.getElementById("modal-close").addEventListener("click", closeModal);
  document.getElementById("modal-backdrop").addEventListener("click", closeModal);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !document.getElementById("modal").hidden) closeModal();
  });

  setTab(state.tab, false);

  // 1) リポジトリ内JSON（正）。実データ表示時はサンプル注記を出さない。
  try {
    setItems(await loadFromJson());
    showNotice("");
    render();
    return;
  } catch (e) { /* フォールバックへ */ }
  // 2) シート gviz（現状401のため通常はここにも来ない想定）
  if (SHEET_ID && SHEET_ID !== "REPLACE_ME") {
    try {
      const items = await loadFromSheet();
      if (!items.length) throw new Error("empty");
      setItems(items);
      showNotice("");
      render();
      return;
    } catch (e) { /* サンプルへ */ }
  }
  // 3) どちらも失敗した時だけサンプル + 注記
  setItems(sampleItems());
  showNotice("データの取得に失敗したため、サンプルデータを表示しています。時間をおいて再読み込みしてください。");
  render();
}

document.addEventListener("DOMContentLoaded", init);

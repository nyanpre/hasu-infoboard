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
const SHEET_ID = "1EVjLpgw4OW1QHKTEQdKVcthcvMuYw7SxHooW5TbgFGk";
const SHEET_NAME = "イベント一覧";

const CATEGORIES = [
  "ライブ/イベント",
  "生放送",
  "CD/Blu-ray発売",
  "グッズ予約",
  "グッズ発売",
  "コラボ",
  "ゲーム内イベント",
  "その他",
];

/* ------------------------------------------------------------
   カテゴリ判定（判定ロジックはここに集約）
   優先順: カテゴリ列 > 区分列 > イベント名・備考のキーワード
   ------------------------------------------------------------ */
function normalizeCategory(text) {
  const t = String(text || "").trim();
  if (!t) return "";
  if (CATEGORIES.includes(t)) return t;
  if (/生放送|生配信|配信番組|With×MEETS|Fes×LIVE/i.test(t)) return "生放送";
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
  if (/生放送|生配信/.test(hay)) return "生放送";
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
    { name: "【サンプル】With×MEETS 生放送", type: "", date: offsetDate(3), time: "21:00〜", venue: "アプリ内", start: null, deadline: null, status: "", url: "", note: "", category: "生放送" },
    { name: "【サンプル】新シングルCD発売", type: "", date: offsetDate(14), time: "", venue: "", start: offsetDate(-10), deadline: offsetDate(6), status: "予約受付中", url: "", note: "店舗特典あり（サンプル）", category: "CD/Blu-ray発売" },
    { name: "【サンプル】ライブグッズ事前予約", type: "", date: offsetDate(25), time: "", venue: "通販", start: offsetDate(-2), deadline: offsetDate(9), status: "受付中", url: "", note: "", category: "グッズ予約" },
    { name: "【サンプル】新グッズ発売", type: "", date: offsetDate(7), time: "", venue: "店舗・通販", start: null, deadline: null, status: "", url: "", note: "", category: "グッズ発売" },
    { name: "【サンプル】コラボカフェ開催", type: "", date: offsetDate(10), time: "", venue: "サンプルカフェ", start: offsetDate(1), deadline: offsetDate(20), status: "申込前", url: "", note: "", category: "コラボ" },
    { name: "【サンプル】ゲーム内イベント開催", type: "", date: offsetDate(1), time: "12:00〜", venue: "アプリ内", start: null, deadline: offsetDate(8), status: "開催中", url: "", note: "", category: "ゲーム内イベント" },
    { name: "【サンプル】終了したイベント", type: "", date: offsetDate(-7), time: "", venue: "", start: null, deadline: offsetDate(-14), status: "開催終了", url: "", note: "「終了分も表示」で見えます。", category: "ライブ/イベント" },
  ];
  return raw.map((it) => Object.assign({ dateText: "" }, it));
}

/* ---------------- 表示 ---------------- */
const state = {
  items: [],
  filter: "すべて",
  query: "",
  sort: "date",
  showPast: false,
  cols: 1,
  calOpen: true,
  calYear: todayStart().getFullYear(),
  calMonth: todayStart().getMonth(),
  selected: todayStart(),
};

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
    btn.addEventListener("click", () => { state.filter = cat; render(); });
    el.appendChild(btn);
  }
}

/* カテゴリ・検索の絞り込み（カレンダーと一覧で共通） */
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

function visibleItems() {
  let items = filteredItems();
  if (!state.showPast) items = items.filter((i) => !isPast(i));
  const far = new Date(8640000000000000);
  items.sort((a, b) => {
    if (state.sort === "deadline") {
      const na = nearestDeadline(a);
      const nb = nearestDeadline(b);
      const da = na && daysUntil(na) >= 0 ? na : far;
      const db = nb && daysUntil(nb) >= 0 ? nb : far;
      if (da.getTime() !== db.getTime()) return da.getTime() - db.getTime();
    }
    const da = a.date || a.deadline || far;
    const db = b.date || b.deadline || far;
    return da.getTime() - db.getTime();
  });
  return items;
}

/* ---------------- カード ---------------- */
function cardHtml(item) {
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
    (item.url ? '<p class="source"><a href="' + esc(item.url) + '" target="_blank" rel="noopener">元リンクを開く ↗</a></p>' : "");

  return (
    '<article class="card ' + dc + (isPast(item) ? " past" : "") + '">' +
    '<div class="card-head">' +
    '<span class="cat" data-cat="' + esc(item.category) + '">' + esc(item.category) + "</span>" +
    (status ? '<span class="' + statusClass + '">' + esc(status) + "</span>" : "") +
    (badge ? '<span class="deadline-badge ' + dc + '">' + esc(badge) + "</span>" : "") +
    "</div>" +
    "<h2>" + esc(item.name) + "</h2>" +
    (key ? '<dl class="keyrows">' + key + "</dl>" : "") +
    (detailInner
      ? '<details class="detail"><summary>詳細</summary><div class="detail-body">' + detailInner + "</div></details>"
      : "") +
    "</article>"
  );
}

/* ---------------- カレンダー ----------------
   カテゴリ・検索の絞り込みと連動する（終了分の表示切替とは連動しない。
   月の中の過去日もそのまま見えるようにするため） */
const KIND_LABEL = { event: "開催", release: "発売", start: "申込開始", deadline: "申込締切" };
const KIND_ORDER = { deadline: 0, start: 1, event: 2, release: 2 };

function dateKey(d) {
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}

/* 日付キー -> [{kind, name, sub}] 。本体とフェーズで同じ日・同じ種類が
   重なる場合はフェーズ名のある方を残して1件にする */
function calendarEntries() {
  const map = new Map();
  const add = (date, kind, item, sub) => {
    if (!date) return;
    const key = dateKey(date);
    if (!map.has(key)) map.set(key, []);
    const list = map.get(key);
    const dup = list.find((e) => e.kind === kind && e.name === item.name);
    if (dup) {
      if (!dup.sub && sub) dup.sub = sub;
      return;
    }
    list.push({ kind: kind, name: item.name, sub: sub || "" });
  };
  for (const item of filteredItems()) {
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
    for (const ph of item.phases || []) {
      add(ph.start, "start", item, ph.label);
      add(ph.deadline, "deadline", item, ph.label);
    }
    add(item.start, "start", item, "");
    add(item.deadline, "deadline", item, "");
  }
  for (const list of map.values()) {
    list.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  }
  return map;
}

function renderCalendar() {
  const panel = document.getElementById("calendar");
  panel.hidden = !state.calOpen;
  document.getElementById("cal-toggle").setAttribute("aria-expanded", String(state.calOpen));
  if (!state.calOpen) return;

  document.getElementById("cal-title").textContent =
    state.calYear + "年" + (state.calMonth + 1) + "月";

  const entries = calendarEntries();
  const first = new Date(state.calYear, state.calMonth, 1);
  const startCell = new Date(state.calYear, state.calMonth, 1 - first.getDay());
  const today = todayStart();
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
    btn.dataset.date = dateKey(d);
    btn.setAttribute(
      "aria-label",
      fmtDate(d) + (list.length ? "、" + list.length + "件" : "")
    );
    const dots = list.slice(0, 6)
      .map((e) => '<span class="dot dot-' + e.kind + '"></span>').join("");
    const more = list.length > 6 ? '<span class="cal-more">+' + (list.length - 6) + "</span>" : "";
    btn.innerHTML =
      '<span class="cal-num">' + d.getDate() + "</span>" +
      (list.length ? '<span class="cal-dots">' + dots + more + "</span>" : "");
    btn.addEventListener("click", () => {
      state.selected = d;
      if (d.getMonth() !== state.calMonth || d.getFullYear() !== state.calYear) {
        state.calYear = d.getFullYear();
        state.calMonth = d.getMonth();
      }
      renderCalendar();
      const again = grid.querySelector('[data-date="' + dateKey(d) + '"]');
      if (again) again.focus();
    });
    grid.appendChild(btn);
  }

  const sel = state.selected;
  document.getElementById("cal-day-title").textContent = fmtDate(sel);
  const dayList = entries.get(dateKey(sel)) || [];
  document.getElementById("cal-day-list").innerHTML = dayList.length
    ? dayList.map((e) =>
        "<li>" +
        '<span class="kind kind-' + e.kind + '">' + KIND_LABEL[e.kind] + "</span>" +
        '<span class="cal-item-name">' + esc(e.name) +
        (e.sub ? ' <span class="cal-item-sub">（' + esc(e.sub) + "）</span>" : "") +
        "</span></li>"
      ).join("")
    : '<li class="none">この日の予定はありません。</li>';
}

function moveMonth(delta) {
  const d = new Date(state.calYear, state.calMonth + delta, 1);
  state.calYear = d.getFullYear();
  state.calMonth = d.getMonth();
  renderCalendar();
}

/* ---------------- 列数・カレンダー開閉（localStorageで保持） ---------------- */
function applyCols() {
  const list = document.getElementById("list");
  list.classList.toggle("cols-2", state.cols === 2);
  list.classList.toggle("cols-1", state.cols !== 2);
  document.querySelectorAll(".seg-btn").forEach((b) => {
    b.classList.toggle("active", Number(b.dataset.cols) === state.cols);
    b.setAttribute("aria-pressed", String(Number(b.dataset.cols) === state.cols));
  });
}
function loadPrefs() {
  try {
    const cols = Number(localStorage.getItem("hasu-cols"));
    if (cols === 1 || cols === 2) state.cols = cols;
    const cal = localStorage.getItem("hasu-calendar-open");
    if (cal === "0") state.calOpen = false;
    if (cal === "1") state.calOpen = true;
  } catch (e) { /* localStorageが使えない環境では既定値のまま */ }
}
function savePref(key, value) {
  try { localStorage.setItem(key, value); } catch (e) { /* 保存できなくても表示は続ける */ }
}

function render() {
  renderFilters();
  renderCalendar();
  const items = visibleItems();
  const urgentCount = state.items.filter((i) => deadlineClass(i) === "urgent").length;
  document.getElementById("summary").innerHTML =
    items.length + "件を表示中" +
    (urgentCount ? " ／ <strong>締切3日以内が" + urgentCount + "件</strong>" : "");
  document.getElementById("list").innerHTML = items.map(cardHtml).join("");
  document.getElementById("empty").hidden = items.length > 0;
}

function showNotice(text) {
  const el = document.getElementById("notice");
  el.textContent = text;
  el.hidden = !text;
}

async function init() {
  loadPrefs();
  applyCols();
  document.getElementById("search").addEventListener("input", (e) => { state.query = e.target.value.trim(); render(); });
  document.getElementById("sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
  document.getElementById("show-past").addEventListener("change", (e) => { state.showPast = e.target.checked; render(); });
  document.querySelectorAll(".seg-btn").forEach((b) => {
    b.addEventListener("click", () => {
      state.cols = Number(b.dataset.cols) === 2 ? 2 : 1;
      savePref("hasu-cols", String(state.cols));
      applyCols();
    });
  });
  document.getElementById("cal-toggle").addEventListener("click", () => {
    state.calOpen = !state.calOpen;
    savePref("hasu-calendar-open", state.calOpen ? "1" : "0");
    renderCalendar();
  });
  document.getElementById("cal-prev").addEventListener("click", () => moveMonth(-1));
  document.getElementById("cal-next").addEventListener("click", () => moveMonth(1));
  document.getElementById("cal-today").addEventListener("click", () => {
    const t = todayStart();
    state.selected = t;
    state.calYear = t.getFullYear();
    state.calMonth = t.getMonth();
    renderCalendar();
  });
  renderCalendar();

  // 1) リポジトリ内JSON（正）。実データ表示時はサンプル注記を出さない。
  try {
    state.items = await loadFromJson();
    showNotice("");
    render();
    return;
  } catch (e) { /* フォールバックへ */ }
  // 2) シート gviz（現状401のため通常はここにも来ない想定）
  if (SHEET_ID && SHEET_ID !== "REPLACE_ME") {
    try {
      const items = await loadFromSheet();
      if (!items.length) throw new Error("empty");
      state.items = items;
      showNotice("");
      render();
      return;
    } catch (e) { /* サンプルへ */ }
  }
  // 3) どちらも失敗した時だけサンプル + 注記
  state.items = sampleItems();
  showNotice("データの取得に失敗したため、サンプルデータを表示しています。時間をおいて再読み込みしてください。");
  render();
}

document.addEventListener("DOMContentLoaded", init);

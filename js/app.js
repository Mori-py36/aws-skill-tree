'use strict';

// =========================================================
// 設定
// =========================================================

// ブラウザのメモ帳（localStorage）に保存するときの名前（引き出しのラベル）
const STATUS_KEY = 'aws-skill-tree:status:v1';    // 覚えた度
const RECORD_KEY = 'aws-skill-tree:records:v1';   // ○✕の記録
const HISTORY_KEY = 'aws-skill-tree:question-history:v1';   // 練習問題1問ずつの記録
const UPDATED_KEY = 'aws-skill-tree:updated:v1';   // 記録を変えた日時（引き継ぎで新しい方を選ぶための消印）

// 覚えた度の3段階（0 → 1 → 2 → 0 … と切り替わる）
const STATUSES = ['まだ', 'なんとなく', '説明できる'];

// 試験分野のラベル
const TAGS = {
  security: { short: '安全', label: '安全な設計' },
  resilience: { short: '耐障害', label: '壊れにくい設計' },
  performance: { short: '性能', label: '速い設計' },
  cost: { short: 'コスト', label: '安くする設計' },
};

const RANKING_SIZE = 10;          // 苦手ランキングに出す件数
const SEARCH_RESULT_SIZE = 8;     // 検索結果に出す件数
const TOAST_SECONDS = 6;          // 通知を表示しておく秒数
const QUIZ_SIZE = 10;             // 「苦手から」「ランダム」で出す問題数
const STREAK_TO_LEVEL_UP = 2;     // 何回続けて正解したらランプが上がるか

// カテゴリの進み具合ごとの光の色（未着手・学習中・全部説明できる）
const STATE_COLORS = { none: '#a9cbff', part: '#f0bd4f', done: '#45d18f' };

// 細い画面（1列表示）に切り替わる幅。css/style.css の @media と合わせる
const SINGLE_COLUMN_QUERY = '(max-width: 860px)';

const SVG_NS = 'http://www.w3.org/2000/svg';

// =========================================================
// 状態
// =========================================================

let statusMap = {};               // { 項目のid: 0〜2 }
let records = {};                 // { 項目のid: { correct, wrong, streak, lastWrong, lastAnswered } }
let questionHistory = {};        // { 問題のid: { count, correct, wrong, lastAnswered, lastCorrect } }
let updatedAt = { s: {}, r: {}, h: {} };   // 変えた日時 { s: ランプ, r: ○✕, h: 練習問題 }（消した記録の日時も残す）
let lastSaved = null;             // 前回保存したときの中身（どこが変わったかを見つけるため）
let questions = [];               // 練習問題の一覧
const questionsByItem = new Map(); // 項目のid → その項目の問題
const itemViews = new Map();      // 項目のid → その項目の画面部品と操作
const progressUpdaters = [];      // 進み具合の表示を更新する関数
const categoryViews = [];         // 線を描くために、カテゴリの要素と左右を覚えておく

// =========================================================
// 保存と読み込み
// =========================================================

function load(key) {
  try {
    return JSON.parse(localStorage.getItem(key)) || {};
  } catch {
    return {};
  }
}

// 記録の中身を、比べやすいように1件ずつ文字にしておく
function snapshot() {
  const pick = (map) => Object.fromEntries(Object.entries(map).map(([id, value]) => [id, JSON.stringify(value)]));
  return { s: pick(statusMap), r: pick(records), h: pick(questionHistory) };
}

// 前回の保存から変わった記録に、今の日時（消印）を押す
function stampChanges() {
  const current = snapshot();
  if (lastSaved) {
    const now = nowStamp();
    ['s', 'r', 'h'].forEach((part) => {
      const ids = new Set([...Object.keys(current[part]), ...Object.keys(lastSaved[part])]);
      ids.forEach((id) => {
        if (current[part][id] !== lastSaved[part][id]) updatedAt[part][id] = now;
      });
    });
  }
  lastSaved = current;
}

function save() {
  stampChanges();
  localStorage.setItem(STATUS_KEY, JSON.stringify(statusMap));
  localStorage.setItem(RECORD_KEY, JSON.stringify(records));
  localStorage.setItem(HISTORY_KEY, JSON.stringify(questionHistory));
  localStorage.setItem(UPDATED_KEY, JSON.stringify(updatedAt));
}

function loadUpdatedAt() {
  const saved = load(UPDATED_KEY);
  return { s: saved.s ?? {}, r: saved.r ?? {}, h: saved.h ?? {} };
}

function getStatus(id) {
  return statusMap[id] ?? 0;
}

function getRecord(id) {
  return records[id] ?? { correct: 0, wrong: 0, streak: 0, lastWrong: null, lastAnswered: null };
}

async function fetchJSON(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// =========================================================
// 小さな道具
// =========================================================

// 要素を作る（textContent を使うので、データに記号が入っていても安全）
function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(className, text) {
  const element = el('button', className, text);
  element.type = 'button';
  return element;
}

function svgEl(tag, attrs) {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  return element;
}

// ある項目の下にぶら下がっている項目のidをすべて集める
function collectIds(node) {
  const ids = [];
  for (const child of node.children ?? []) {
    ids.push(child.id, ...collectIds(child));
  }
  return ids;
}

function countStatus(ids) {
  let green = 0;
  let yellow = 0;
  for (const id of ids) {
    const status = getStatus(id);
    if (status === 2) green += 1;
    if (status === 1) yellow += 1;
  }
  return { total: ids.length, green, yellow, red: ids.length - green - yellow };
}

// カテゴリの進み具合：none（未着手）・part（学習中）・done（全部説明できる）
function categoryState(ids) {
  const c = countStatus(ids);
  if (c.total > 0 && c.green === c.total) return 'done';
  if (c.green + c.yellow > 0) return 'part';
  return 'none';
}

function ratio(part, total) {
  return total ? part / total : 0;
}

function accuracy(record) {
  return ratio(record.correct, record.correct + record.wrong);
}

// 並び順をランダムにする（元の配列は変えない）
function shuffle(array) {
  const result = [...array];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

// 「IAM（Identity and Access Management）」を「IAM」と「Identity and …」に分ける
function splitName(name) {
  const match = name.match(/^(.+?)（(.+)）$/);
  return match ? [match[1], match[2]] : [name, null];
}

// 今日の日付を「2026-11-29」の形で返す（パソコンの時計の日付）
function today() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// 今の日時（例：2026-11-29T21:05:30）。日付だけの記録と並べて比べられるよう、この端末の時刻で作る
function nowStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${today()}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 「2026-11-29」を「11/29」に
function shortDate(iso) {
  if (!iso) return '';
  const [, month, day] = iso.split('-');
  return `${Number(month)}/${Number(day)}`;
}

function updateProgress() {
  progressUpdaters.forEach((update) => update());
}

// 1つの項目の表示（ランプの色・○✕の回数・ランキング・進み具合）を最新にする
function refreshItem(id) {
  const view = itemViews.get(id);
  view.paint();
  view.paintRecord();
  updateProgress();
  renderRanking();
}

// =========================================================
// 進み具合の表示
// =========================================================

// 全体：円形のメーター
function createGauge(ids) {
  const wrap = el('div', 'gauge');
  const radius = 54;
  const circumference = 2 * Math.PI * radius;

  const svg = svgEl('svg', { viewBox: '0 0 120 120', class: 'gauge-ring' });
  const circle = (className) => svgEl('circle', { cx: 60, cy: 60, r: radius, class: className });
  const yellowArc = circle('gauge-y');
  const greenArc = circle('gauge-g');
  svg.append(circle('gauge-track'), yellowArc, greenArc);

  const num = el('span', 'gauge-num chrome');
  const center = el('div', 'gauge-center');
  center.append(num, el('span', 'gauge-label', '説明できる'));

  const ringWrap = el('div', 'gauge-ring-wrap');
  ringWrap.append(svg, center);

  const stats = el('div', 'gauge-stats');
  wrap.append(ringWrap, stats);

  progressUpdaters.push(() => {
    const c = countStatus(ids);
    const greenLength = ratio(c.green, c.total) * circumference;
    const yellowLength = ratio(c.yellow, c.total) * circumference;

    greenArc.style.strokeDasharray = `${greenLength} ${circumference}`;
    yellowArc.style.strokeDasharray = `${yellowLength} ${circumference}`;
    yellowArc.style.strokeDashoffset = String(-greenLength);

    num.replaceChildren(
      document.createTextNode(String(Math.round(ratio(c.green, c.total) * 100))),
      el('span', 'gauge-unit', '%'),
    );

    const stat = (statusIndex, value) => {
      const item = el('span', 'stat');
      item.append(el('i', `led s${statusIndex}`), STATUSES[statusIndex], el('b', null, String(value)));
      return item;
    };
    stats.replaceChildren(stat(2, c.green), stat(1, c.yellow), stat(0, c.red));
  });
  return wrap;
}

// カテゴリ：細い棒グラフ
function createBar(ids) {
  const bar = el('div', 'bar');
  const green = el('i', 'bar-g');
  const yellow = el('i', 'bar-y');
  bar.append(green, yellow);

  progressUpdaters.push(() => {
    const c = countStatus(ids);
    green.style.width = `${ratio(c.green, c.total) * 100}%`;
    yellow.style.width = `${ratio(c.yellow, c.total) * 100}%`;
  });
  return bar;
}

// カテゴリ：「3 / 10」の件数
function createCount(ids) {
  const count = el('span', 'cat-count');
  progressUpdaters.push(() => {
    const c = countStatus(ids);
    count.textContent = `${c.green} / ${c.total}`;
  });
  return count;
}

// =========================================================
// ping-t の ○✕ の記録
// =========================================================

function recordAnswer(id, isCorrect) {
  const view = itemViews.get(id);

  // 取り消せるように、記録する前の状態を覚えておく
  const before = {
    record: records[id] ? { ...records[id] } : null,
    status: statusMap[id],
  };

  const record = { ...getRecord(id) };
  const date = today();
  record.lastAnswered = date;

  let dropped = false;
  if (isCorrect) {
    record.correct += 1;
  } else {
    record.wrong += 1;
    record.lastWrong = date;
    record.streak = 0;   // 間違えたら、練習問題の連続正解も0に戻す
    // 間違えたら、ランプを1段階下げる（赤のときはそのまま）
    const status = getStatus(id);
    if (status > 0) {
      statusMap[id] = status - 1;
      dropped = true;
    }
  }
  records[id] = record;
  save();
  refreshItem(id);
  view.pulse(isCorrect);

  const message = isCorrect
    ? `「${view.mainName}」に ○ 正解 を記録しました`
    : `「${view.mainName}」に ✕ 間違い を記録しました${dropped ? '（ランプを1段階下げました）' : ''}`;

  showToast(message, () => {
    if (before.record) records[id] = before.record;
    else delete records[id];
    if (before.status === undefined) delete statusMap[id];
    else statusMap[id] = before.status;
    save();
    refreshItem(id);
  });
}

// =========================================================
// 各項目（ランプ＋単語帳＋○✕）
// =========================================================

// 開いたときに出る説明（記録＋ひとこと＋SAAのポイント＋問題ボタン）
function createMemo(node, recordLine) {
  const memo = el('div', 'item-memo');
  const lead = el('p', 'memo-lead');
  lead.append(withTerms(node.memo ?? '（説明はまだありません）', { linkFrom: node.id }));
  memo.append(recordLine, lead);

  if (node.points?.length) {
    memo.append(el('p', 'memo-heading', 'SAAのポイント'));
    const list = el('ul', 'memo-points');
    node.points.forEach((point) => {
      const li = el('li');
      li.append(withTerms(point, { linkFrom: node.id }));
      list.append(li);
    });
    memo.append(list);
  }

  const count = questionsByItem.get(node.id)?.length ?? 0;
  if (count > 0) {
    const quizButton = button('btn-metal btn-quiz', `この項目の問題を解く（${count}問）`);
    quizButton.addEventListener('click', () => quizForItem(node.id));
    memo.append(quizButton);
  }
  return memo;
}

function createTags(node) {
  const wrap = el('span', 'item-tags');
  for (const key of node.tags ?? []) {
    const tag = el('span', 'tag', TAGS[key]?.short ?? key);
    tag.title = TAGS[key]?.label ?? key;
    wrap.append(tag);
  }
  const count = questionsByItem.get(node.id)?.length ?? 0;
  if (count > 0) {
    const badge = el('span', 'q-badge', `問題${count}`);
    badge.title = `練習問題 ${count}問`;
    wrap.append(badge);
  }
  return wrap;
}

function createRecordButton(kind, mark, label) {
  const recordButton = button(`rec rec-${kind}`);
  const count = el('span', 'rec-count');
  recordButton.append(el('span', 'rec-mark', mark), count);
  recordButton.title = label;
  return { button: recordButton, count };
}

function createItem(node, context) {
  const item = el('li', 'item');
  const row = el('div', 'item-row');
  const [mainName, subName] = splitName(node.name);

  // 左のランプ：クリックで覚えた度を切り替える
  const ledButton = button('led-btn');
  const led = el('span', 'led');
  ledButton.append(led);

  // タイトル：クリックで説明を開く
  const titleButton = button('item-title');
  titleButton.setAttribute('aria-expanded', 'false');
  const name = el('span', 'item-name');
  name.append(el('span', 'item-main', mainName));
  if (subName) name.append(el('span', 'item-sub', subName));
  titleButton.append(name, createTags(node), el('span', 'chevron'));

  // 右の○✕ボタン：ping-tの結果を記録する
  const wrong = createRecordButton('wrong', '✕', 'ping-tで間違えた（ランプが1段階下がります）');
  const correct = createRecordButton('correct', '○', 'ping-tで正解した');
  const recordGroup = el('div', 'record');
  recordGroup.append(wrong.button, correct.button);

  row.append(ledButton, titleButton, recordGroup);

  const recordLine = el('p', 'memo-record');
  const memo = createMemo(node, recordLine);
  memo.hidden = true;
  item.append(row, memo);

  // 下にぶら下がる項目があれば、一段下げて続ける
  if (node.children?.length) {
    item.append(createList(node.children, 'sublist', context));
  }

  // ----- 表示を最新にする関数 -----
  const paint = () => {
    const status = getStatus(node.id);
    led.className = `led s${status}`;
    const label = `覚えた度：${STATUSES[status]}（クリックで切り替え）`;
    ledButton.title = label;
    ledButton.setAttribute('aria-label', label);
  };

  const paintRecord = () => {
    const record = getRecord(node.id);
    wrong.count.textContent = String(record.wrong);
    correct.count.textContent = String(record.correct);
    wrong.button.classList.toggle('has-count', record.wrong > 0);
    correct.button.classList.toggle('has-count', record.correct > 0);
    wrong.button.setAttribute('aria-label', `間違えた（${record.wrong}回）`);
    correct.button.setAttribute('aria-label', `正解した（${record.correct}回）`);

    const total = record.correct + record.wrong;
    if (total === 0) {
      recordLine.textContent = '記録：まだありません';
      return;
    }
    recordLine.replaceChildren(
      '記録：正解率 ',
      el('b', null, `${Math.round(accuracy(record) * 100)}%`),
      `（${record.correct} / ${total}問）`,
      record.lastWrong ? `・最後に間違えた日 ${shortDate(record.lastWrong)}` : '',
    );
  };

  const setMemoOpen = (open) => {
    memo.hidden = !open;
    titleButton.setAttribute('aria-expanded', String(open));
  };

  const pulse = (isCorrect) => {
    const target = isCorrect ? correct.button : wrong.button;
    target.classList.remove('pulse');
    void target.offsetWidth;   // アニメーションを最初から再生し直すためのおまじない
    target.classList.add('pulse');
  };

  // ----- クリックしたときの動き -----
  ledButton.addEventListener('click', () => {
    statusMap[node.id] = (getStatus(node.id) + 1) % STATUSES.length;
    save();
    paint();
    updateProgress();
  });
  titleButton.addEventListener('click', () => setMemoOpen(memo.hidden));
  wrong.button.addEventListener('click', () => recordAnswer(node.id, false));
  correct.button.addEventListener('click', () => recordAnswer(node.id, true));

  itemViews.set(node.id, {
    node, mainName, item, category: context.category, details: context.details,
    paint, paintRecord, setMemoOpen, pulse,
  });
  paint();
  paintRecord();
  return item;
}

function createList(nodes, className, context) {
  const list = el('ul', className);
  nodes.forEach((node) => list.append(createItem(node, context)));
  return list;
}

// ランキングや検索から、その項目まで移動して説明を開く
function focusItem(id) {
  const view = itemViews.get(id);
  if (!view) return;
  view.details.open = true;
  view.setMemoOpen(true);
  view.item.scrollIntoView({ behavior: 'smooth', block: 'center' });
  view.item.classList.remove('flash');
  void view.item.offsetWidth;
  view.item.classList.add('flash');
}

// =========================================================
// カテゴリ（金属のパネル。開け閉めできる）
// =========================================================

function createCategory(category, index, side) {
  const ids = collectIds(category);
  const title = category.name.replace(/^\d+\.\s*/, '');
  const details = el('details', `category metal side-${side}`);
  const summary = el('summary', 'cat-summary');

  const head = el('div', 'cat-head');
  const titles = el('div', 'cat-titles');
  titles.append(el('span', 'cat-title', title), el('span', 'cat-memo', category.memo ?? ''));
  head.append(
    el('span', 'cat-index chrome', String(index + 1).padStart(2, '0')),
    titles,
    createCount(ids),
    el('span', 'chevron'),
  );
  summary.append(head, createBar(ids));

  const body = el('div', 'cat-body');
  body.append(createList(category.children ?? [], 'list', { category: title, details }));
  details.append(summary, body);

  // 進み具合に合わせて、カードの縁の光の色を変える
  progressUpdaters.push(() => {
    details.dataset.state = categoryState(ids);
  });

  categoryViews.push({ element: details, side, ids });
  return details;
}

function renderLegend() {
  const legend = document.getElementById('legend');
  for (const { short, label } of Object.values(TAGS)) {
    const item = el('span');
    item.append(el('span', 'tag', short), label);
    legend.append(item);
  }
}

// =========================================================
// 苦手ランキング
// =========================================================

function renderRanking() {
  const container = document.getElementById('ranking-list');

  const entries = [...itemViews.values()]
    .map((view) => ({ view, record: getRecord(view.node.id) }))
    .filter(({ record }) => record.wrong > 0)
    .sort((a, b) => accuracy(a.record) - accuracy(b.record) || b.record.wrong - a.record.wrong)
    .slice(0, RANKING_SIZE);

  if (entries.length === 0) {
    container.replaceChildren(el('p', 'ranking-empty',
      'まだ ✕ の記録がありません。ping-t や練習問題で間違えると、ここに苦手な順で表示されます。'));
    return;
  }

  const list = el('ol', 'ranking-list');
  entries.forEach(({ view, record }, index) => {
    const row = button('rank-row');

    const name = el('span', 'rank-name');
    name.append(el('span', 'rank-main', view.mainName), el('span', 'rank-cat', view.category));

    const percent = Math.round(accuracy(record) * 100);
    const bar = el('span', 'rank-bar');
    const fill = el('i');
    fill.style.width = `${percent}%`;
    bar.append(fill);
    const score = el('span', 'rank-score');
    score.append(`✕ ${record.wrong}・正解率 ${percent}%`, bar);

    row.append(el('span', 'rank-num chrome', String(index + 1)), name, score);
    row.addEventListener('click', () => focusItem(view.node.id));

    const li = el('li');
    li.append(row);
    list.append(li);
  });
  container.replaceChildren(list);
}

// =========================================================
// 練習問題
// =========================================================

// 出題中の状態 { title, list, index, results, pick, onEnter }
//   pick(番号)：選択肢を選んだときの動き　onEnter()：Enterキーを押したときの動き
let quiz = null;

// 選択肢を選ぶキー（1〜6 または A〜F）
const CHOICE_KEYS = ['1', '2', '3', '4', '5', '6'];
const CHOICE_LETTERS = ['a', 'b', 'c', 'd', 'e', 'f'];

function getHistory(questionId) {
  return questionHistory[questionId] ?? { count: 0, correct: 0, wrong: 0, lastAnswered: null, lastCorrect: null };
}

// 正解の数（2つ以上なら「〇つ選べ」の問題）
function answerCount(q) {
  return q.choices.filter((choice) => choice.correct).length;
}

function isUnseen(q) {
  return getHistory(q.id).count === 0;
}

// まだ解いていない問題の数
function unseenCount(list = questions) {
  return list.filter(isUnseen).length;
}

// 上部のバーに「未出題 ◯ / 全 ◯問」を出す
function updateQuizStock() {
  const unseen = unseenCount();
  const total = questions.length;
  const stock = document.getElementById('quiz-stock');
  if (stock) {
    stock.textContent = `未出題 ${unseen} / ${total}`;
    stock.title = 'まだ一度も解いていない問題の数 / 全部の問題の数';
  }

  // 見出しの下の「練習問題」パネル
  document.getElementById('practice-unseen').textContent = unseen;
  document.getElementById('practice-total').textContent = total;
  const solvedRate = total ? ((total - unseen) / total) * 100 : 0;
  document.getElementById('practice-progress').style.width = `${solvedRate}%`;
  const wrongCount = questions.filter((q) => getHistory(q.id).wrong > 0).length;
  document.getElementById('practice-review-note').textContent = wrongCount > 0
    ? `前に間違えた ${wrongCount}問から10問`
    : '間違えた問題はまだありません';
}

// 問題1問ずつの記録をつける
function recordQuestion(q, isCorrect) {
  const h = { ...getHistory(q.id) };
  h.count += 1;
  if (isCorrect) h.correct += 1;
  else h.wrong += 1;
  h.lastAnswered = today();
  h.lastCorrect = isCorrect;
  questionHistory[q.id] = h;
  save();
  updateQuizStock();
}

// 点数の小さい順に並べる。まだ解いていない問題ほど点数を小さくして、先に出す
function orderQuestions(list, extraScore = () => 0) {
  const score = (q) => {
    const h = getHistory(q.id);
    if (h.count === 0) return extraScore(q) + Math.random();
    // 解いたことがある問題：前回間違えた問題を先に、正解した問題は後ろに
    return 100 + (h.lastCorrect ? 20 : 0) + extraScore(q) + Math.random();
  };
  return list
    .map((q) => ({ q, s: score(q) }))
    .sort((a, b) => a.s - b.s)
    .map(({ q }) => q);
}

// 答えた結果を記録し、ランプを上げ下げする。画面に出すひとことを返す
function applyQuizResult(id, isCorrect) {
  const record = { ...getRecord(id) };
  const before = getStatus(id);
  const date = today();
  record.lastAnswered = date;
  record.streak = record.streak ?? 0;

  let message;
  if (isCorrect) {
    record.correct += 1;
    record.streak += 1;
    if (before === STATUSES.length - 1) {
      record.streak = 0;
      message = 'ランプはすでに「説明できる」です。この調子！';
    } else if (record.streak >= STREAK_TO_LEVEL_UP) {
      statusMap[id] = before + 1;
      record.streak = 0;
      message = `${STREAK_TO_LEVEL_UP}回続けて正解！ ランプが「${STATUSES[before]}」→「${STATUSES[before + 1]}」に上がりました`;
    } else {
      message = `あと${STREAK_TO_LEVEL_UP - record.streak}回続けて正解すると、ランプが上がります`;
    }
  } else {
    record.wrong += 1;
    record.lastWrong = date;
    record.streak = 0;
    if (before > 0) {
      statusMap[id] = before - 1;
      message = `ランプが「${STATUSES[before]}」→「${STATUSES[before - 1]}」に下がりました。解説を読んで復習しましょう`;
    } else {
      message = '解説を読んで、もう一度挑戦しましょう';
    }
  }

  records[id] = record;
  save();
  refreshItem(id);
  return message;
}

function startQuiz(list, title) {
  if (list.length === 0) {
    showToast('出題できる問題がありません');
    return;
  }
  quiz = {
    title,
    // 選択肢の並び順を毎回シャッフルする（位置で答えを覚えないように）
    list: list.map((q) => ({ ...q, choices: shuffle(q.choices) })),
    index: 0,
    results: [],
    pick: null,
    onEnter: null,
  };
  const dialog = document.getElementById('quiz');
  if (!dialog.open) dialog.showModal();
  renderQuestion();
}

function quizForItem(id) {
  startQuiz(orderQuestions(questionsByItem.get(id) ?? []), `${itemViews.get(id).mainName} の問題`);
}

// 全体から出す（まだ解いていない問題が優先）
function quizRandom() {
  startQuiz(orderQuestions(questions).slice(0, QUIZ_SIZE), 'ランダム出題');
}

// ランプが低い項目・正解率が低い項目の問題から順に出す（まだ解いていない問題も優先）
function quizWeak() {
  const weakness = (q) => {
    const record = getRecord(q.itemId);
    const answered = record.correct + record.wrong;
    const rate = answered ? accuracy(record) : 0.5;   // まだ解いていない項目は真ん中くらいの扱い
    const seen = isUnseen(q) ? 0 : 8;
    return getStatus(q.itemId) * 10 + rate * 5 + seen + Math.random() * 3;
  };
  const sorted = questions
    .map((q) => ({ q, score: weakness(q) }))
    .sort((a, b) => a.score - b.score)
    .map(({ q }) => q);
  startQuiz(sorted.slice(0, QUIZ_SIZE), '苦手から出題');
}

// 一度でも間違えたことがある問題だけを出す（前回も間違えた問題が先）
function quizReview() {
  const list = questions.filter((q) => getHistory(q.id).wrong > 0);
  if (list.length === 0) {
    showToast('間違えたことがある問題は、まだありません');
    return;
  }
  const sorted = orderQuestions(list, (q) => (getHistory(q.id).lastCorrect ? 10 : 0));
  startQuiz(sorted.slice(0, QUIZ_SIZE), '間違えたことがある問題');
}

function closeQuiz() {
  document.getElementById('quiz').close();
}

function createQuizTop(stepText, subText) {
  const top = el('div', 'quiz-top');
  const close = button('btn-metal quiz-close', '×');
  close.setAttribute('aria-label', '閉じる');
  close.addEventListener('click', closeQuiz);
  top.append(el('span', 'quiz-step', stepText), el('span', 'quiz-item', subText), close);
  return top;
}

// 問題の上に出す小さな札（「2つ選べ」「初めての問題」「前回 ✕」など）
function createQuestionMeta(q, need) {
  const meta = el('div', 'quiz-meta');
  if (need > 1) meta.append(el('span', 'meta-chip meta-multi', `${need}つ選べ`));
  const h = getHistory(q.id);
  if (h.count === 0) {
    meta.append(el('span', 'meta-chip meta-new', '初めての問題'));
  } else {
    meta.append(el('span', `meta-chip ${h.lastCorrect ? 'meta-ok' : 'meta-ng'}`,
      `前回 ${h.lastCorrect ? '○' : '✕'}（${shortDate(h.lastAnswered)}）・${h.count}回目の挑戦`));
  }
  return meta;
}

function renderQuestion() {
  const body = document.getElementById('quiz-body');
  const q = quiz.list[quiz.index];
  const view = itemViews.get(q.itemId);
  const isLast = quiz.index + 1 >= quiz.list.length;
  const need = answerCount(q);
  const isMulti = need > 1;

  const top = createQuizTop(
    `第${quiz.index + 1}問 / 全${quiz.list.length}問`,
    view ? `${view.category} ／ ${view.mainName}` : '',
  );

  const progress = el('div', 'bar quiz-progress');
  const fill = el('i', 'bar-g');
  fill.style.width = `${(quiz.index / quiz.list.length) * 100}%`;
  progress.append(fill);

  const feedback = el('div', 'quiz-feedback');
  feedback.hidden = true;

  const goNext = () => {
    if (isLast) {
      renderSummary();
    } else {
      quiz.index += 1;
      renderQuestion();
    }
  };
  const next = button('btn-primary', isLast ? '結果を見る' : '次の問題へ');
  next.addEventListener('click', goNext);
  next.hidden = true;

  // 「〇つ選べ」の問題だけ使う「答え合わせ」ボタン
  const check = button('btn-primary', `答え合わせ（0 / ${need}）`);
  check.disabled = true;
  check.hidden = !isMulti;

  const selected = new Set();
  const choiceList = el('ol', `choices${isMulti ? ' multi' : ''}`);
  const choiceViews = q.choices.map((choice, index) => {
    const choiceButton = button('choice');
    choiceButton.setAttribute('aria-pressed', 'false');
    const choiceBody = el('span', 'choice-body');
    choiceBody.append(el('span', 'choice-text', choice.text));
    choiceButton.append(el('span', 'choice-key', String.fromCharCode(65 + index)), choiceBody);
    choiceButton.addEventListener('click', () => quiz.pick?.(index));
    const li = el('li');
    li.append(choiceButton);
    choiceList.append(li);
    return { choiceButton, choiceBody };
  });

  // 答え合わせ：正解は緑、選んだ不正解は赤、選び忘れた正解は点線の緑で示し、すべての解説を出す
  const submit = () => {
    quiz.pick = null;
    const isCorrect = q.choices.every((choice, index) => Boolean(choice.correct) === selected.has(index));

    choiceViews.forEach(({ choiceButton, choiceBody }, index) => {
      const choice = q.choices[index];
      // 押せなくする代わりに「答え済み」の印を付ける（disabled にすると、中の解説の用語がタップできなくなるため）
      choiceButton.classList.add('answered');
      choiceButton.setAttribute('aria-disabled', 'true');
      choiceButton.classList.remove('selected');
      if (choice.correct) {
        choiceButton.classList.add('correct');
        if (!selected.has(index)) choiceButton.classList.add('missed');
      } else if (selected.has(index)) {
        choiceButton.classList.add('wrong');
      } else {
        choiceButton.classList.add('dim');
      }
      if (choice.explanation) {
        const explanation = el('span', 'choice-exp');
        explanation.append(withTerms(choice.explanation, { inQuiz: true }));
        choiceBody.append(explanation);
      }
    });

    recordQuestion(q, isCorrect);
    const message = applyQuizResult(q.itemId, isCorrect);
    quiz.results.push({ question: q, correct: isCorrect });

    const verdictText = isCorrect ? '正解' : '不正解';
    const parts = [el('span', `verdict ${isCorrect ? 'ok' : 'ng'}`, verdictText)];
    const text = el('span', 'feedback-text');
    if (isMulti && !isCorrect) {
      text.append(el('span', 'feedback-sub', `正解は ${need} つすべて選べたときだけです（点線の緑は選び忘れた正解）`));
    }
    text.append(el('span', 'feedback-msg', message));
    parts.push(text);
    feedback.replaceChildren(...parts);
    feedback.hidden = false;
    fill.style.width = `${((quiz.index + 1) / quiz.list.length) * 100}%`;

    check.hidden = true;
    next.hidden = false;
    next.focus();
    quiz.onEnter = goNext;
  };

  if (isMulti) {
    // 選択肢を押すたびに、選ぶ／外すを切り替える（選べるのは need 個まで）
    quiz.pick = (index) => {
      if (selected.has(index)) {
        selected.delete(index);
      } else {
        if (selected.size >= need) {
          showToast(`選べるのは ${need} つまでです。選んだものをもう一度押すと外せます`);
          return;
        }
        selected.add(index);
      }
      choiceViews.forEach(({ choiceButton }, i) => {
        choiceButton.classList.toggle('selected', selected.has(i));
        choiceButton.setAttribute('aria-pressed', String(selected.has(i)));
      });
      check.textContent = `答え合わせ（${selected.size} / ${need}）`;
      check.disabled = selected.size !== need;
      quiz.onEnter = check.disabled ? null : submit;
    };
    check.addEventListener('click', submit);
  } else {
    quiz.pick = (index) => {
      selected.add(index);
      submit();
    };
  }
  quiz.onEnter = null;

  const actions = el('div', 'quiz-actions');
  actions.append(check, next);
  const questionText = el('p', 'quiz-question');
  questionText.append(withTerms(q.question, { inQuiz: true }));
  body.replaceChildren(
    top, progress, createQuestionMeta(q, need),
    questionText, choiceList, feedback, actions,
  );
  document.getElementById('quiz').scrollTop = 0;
}

function renderSummary() {
  const body = document.getElementById('quiz-body');
  quiz.pick = null;
  quiz.onEnter = null;

  const total = quiz.results.length;
  const correctCount = quiz.results.filter((r) => r.correct).length;

  const score = el('div', 'quiz-score');
  score.append(el('span', 'score-num chrome', String(correctCount)), el('span', 'score-total', ` / ${total}`));
  const note = el('p', 'score-note', `正解率 ${Math.round(ratio(correctCount, total) * 100)}%`);

  // 問題ごとの結果と、今のランプの色
  const list = el('ul', 'summary-list');
  quiz.results.forEach(({ question, correct }) => {
    const view = itemViews.get(question.itemId);
    const row = el('li', `summary-row ${correct ? 'ok' : 'ng'}`);
    row.append(
      el('span', 'summary-mark', correct ? '○' : '✕'),
      el('span', 'summary-name', view ? view.mainName : question.itemId),
      el('span', 'summary-note', STATUSES[getStatus(question.itemId)]),
      el('i', `led s${getStatus(question.itemId)}`),
    );
    list.append(row);
  });

  // 問題の在庫（まだ解いていない問題の数）
  const left = unseenCount();
  const stock = el('p', `quiz-stock-note${left < QUIZ_SIZE ? ' low' : ''}`,
    left === 0
      ? 'まだ解いていない問題はなくなりました。Claude Code で「問題を追加して」と頼むと、新しい問題を追加できます'
      : left < QUIZ_SIZE
        ? `まだ解いていない問題は残り ${left} 問です。少なくなってきたら Claude Code で「問題を追加して」と頼んでください`
        : `まだ解いていない問題：${left} 問`);

  const actions = el('div', 'quiz-actions');
  const wrongQuestions = quiz.results.filter((r) => !r.correct).map((r) => r.question);
  if (wrongQuestions.length > 0) {
    const retry = button('btn-metal', '間違えた問題をもう一度');
    retry.addEventListener('click', () => startQuiz(wrongQuestions, '間違えた問題の復習'));
    actions.append(retry);
  }
  const close = button('btn-primary', '閉じる');
  close.addEventListener('click', closeQuiz);
  actions.append(close);

  body.replaceChildren(createQuizTop('RESULT', quiz.title), score, note, list, stock, actions);
  document.getElementById('quiz').scrollTop = 0;
  close.focus();
}

function setupQuiz() {
  // 上部バーと「練習問題」パネルの、同じ種類のボタンに同じ動きを付ける
  const starters = { weak: quizWeak, random: quizRandom, review: quizReview };
  document.querySelectorAll('[data-quiz]').forEach((starter) => {
    starter.addEventListener('click', starters[starter.dataset.quiz]);
  });
  updateQuizStock();

  const dialog = document.getElementById('quiz');
  dialog.addEventListener('close', () => {
    quiz = null;
  });

  // キーボード：1〜6 または A〜F で選択肢を選ぶ。Enter で答え合わせ・次の問題へ
  dialog.addEventListener('keydown', (event) => {
    if (!quiz) return;
    const key = event.key.toLowerCase();
    if (key === 'enter') {
      // 選択肢以外のボタンにカーソルがあるときは、そのボタンの動きに任せる
      const onButton = event.target instanceof HTMLButtonElement && !event.target.classList.contains('choice');
      if (onButton) return;
      event.preventDefault();   // 選択肢の上で Enter を押しても、選ぶ／外すが切り替わらないように
      if (quiz.onEnter) {
        quiz.onEnter();
      }
      return;
    }
    if (!quiz.pick) return;
    const index = Math.max(CHOICE_KEYS.indexOf(key), CHOICE_LETTERS.indexOf(key));
    const count = quiz.list[quiz.index]?.choices.length ?? 0;
    if (index >= 0 && index < count) quiz.pick(index);
  });
}

// =========================================================
// 検索
// =========================================================

function setupSearch() {
  const input = document.getElementById('search');
  const results = document.getElementById('search-results');
  let matches = [];

  const close = () => {
    results.hidden = true;
    results.replaceChildren();
  };

  const choose = (id) => {
    input.value = '';
    close();
    input.blur();
    focusItem(id);
  };

  const render = () => {
    const query = input.value.trim().toLowerCase();
    if (!query) {
      close();
      return;
    }

    // 名前で一致したものを先に、説明文で一致したものを後に並べる
    const views = [...itemViews.values()];
    const byName = views.filter((v) => v.node.name.toLowerCase().includes(query));
    const byMemo = views.filter((v) => !byName.includes(v)
      && (v.node.memo ?? '').toLowerCase().includes(query));
    matches = [...byName, ...byMemo].slice(0, SEARCH_RESULT_SIZE);

    if (matches.length === 0) {
      results.replaceChildren(el('li', 'search-empty', '見つかりませんでした'));
    } else {
      results.replaceChildren(...matches.map((view, index) => {
        const resultButton = button(index === 0 ? 'active' : '');
        resultButton.append(el('span', 'result-name', view.mainName), el('span', 'result-cat', view.category));
        // mousedown にすると、入力欄からフォーカスが外れて一覧が閉じる前に選べる
        resultButton.addEventListener('mousedown', (event) => {
          event.preventDefault();
          choose(view.node.id);
        });
        const li = el('li');
        li.append(resultButton);
        return li;
      }));
    }
    results.hidden = false;
  };

  input.addEventListener('input', render);
  input.addEventListener('focus', render);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && matches.length > 0) choose(matches[0].node.id);
    if (event.key === 'Escape') {
      input.value = '';
      close();
    }
  });
}

// =========================================================
// 通知（取り消しボタン付き）
// =========================================================

let toastTimer = null;
let toastUndo = null;

function showToast(message, onUndo = null) {
  const toast = document.getElementById('toast');
  document.getElementById('toast-message').textContent = message;
  document.getElementById('toast-undo').hidden = !onUndo;
  toastUndo = onUndo;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, TOAST_SECONDS * 1000);
}

function hideToast() {
  document.getElementById('toast').classList.remove('show');
  toastUndo = null;
}

function setupToast() {
  document.getElementById('toast-undo').addEventListener('click', () => {
    if (toastUndo) toastUndo();
    hideToast();
  });
}

// =========================================================
// ツリーの線を描く（光をまとった中央の線から、回路のような線で各カードへ）
// =========================================================

function hexPoints(cx, cy, r) {
  return Array.from({ length: 6 }, (_, k) => {
    const angle = (Math.PI / 3) * k + Math.PI / 6;
    return `${(cx + r * Math.cos(angle)).toFixed(2)},${(cy + r * Math.sin(angle)).toFixed(2)}`;
  }).join(' ');
}

function drawBranches() {
  const treeElement = document.getElementById('tree');
  const svg = document.getElementById('branches');
  const treeRect = treeElement.getBoundingClientRect();
  const width = treeElement.clientWidth;
  const height = treeElement.clientHeight;
  const single = window.matchMedia(SINGLE_COLUMN_QUERY).matches;
  const spineX = single ? 24 : width / 2;

  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.replaceChildren();

  // ----- 色のグラデーションと、光らせる効果 -----
  const defs = svgEl('defs', {});
  svg.append(defs);
  const linear = (id, x1, y1, x2, y2, stops) => {
    const g = svgEl('linearGradient', { id, gradientUnits: 'userSpaceOnUse', x1, y1, x2, y2 });
    stops.forEach(([offset, color, opacity = 1]) => {
      g.append(svgEl('stop', { offset, 'stop-color': color, 'stop-opacity': opacity }));
    });
    defs.append(g);
  };
  // 中央の線のまわりの虹色の光（青 → 紫 → ミント）
  linear('spine-iri', 0, 0, 0, height,
    [[0, '#a9cbff', 0.95], [0.35, '#c4a8ff', 0.85], [0.7, '#8ff0d6', 0.75], [1, '#a9cbff', 0.25]]);
  // 中央の線の芯（円柱のように、真ん中が明るい銀色）
  linear('spine-chrome', spineX - 2, 0, spineX + 2, 0,
    [[0, '#5f656e'], [0.5, '#ffffff'], [1, '#5f656e']]);

  const glow = svgEl('filter', {
    id: 'glow', filterUnits: 'userSpaceOnUse', x: -40, y: -40, width: width + 80, height: height + 80,
  });
  const merge = svgEl('feMerge', {});
  merge.append(svgEl('feMergeNode', { in: 'blur' }), svgEl('feMergeNode', { in: 'SourceGraphic' }));
  glow.append(svgEl('feGaussianBlur', { stdDeviation: 2.5, result: 'blur' }), merge);
  defs.append(glow);

  // ----- 中央の線 -----
  const spinePath = `M ${spineX} 0 L ${spineX} ${height}`;
  svg.append(
    svgEl('path', { d: spinePath, class: 'spine-aura', stroke: 'url(#spine-iri)' }),
    svgEl('path', { d: spinePath, class: 'spine-core', stroke: 'url(#spine-chrome)' }),
    svgEl('path', { d: spinePath, class: 'spine-flow', pathLength: 100, filter: 'url(#glow)' }),
  );

  // ----- 各カードへつなぐ線 -----
  categoryViews.forEach(({ element, side, ids }, index) => {
    const rect = element.getBoundingClientRect();
    const dir = !single && side === 'left' ? -1 : 1;   // 左へ伸ばすなら -1
    const endX = (dir < 0 ? rect.right : rect.left) - treeRect.left;
    const y1 = rect.top - treeRect.top + 38;            // カードの見出しの高さ

    // 中央から少し横へ → 斜め45度に上がる → カードまでまっすぐ（回路の配線の形）
    const available = Math.abs(endX - spineX);
    const diagonal = Math.min(30, available * 0.5);
    const straight = Math.min(14, (available - diagonal) / 2);
    const y0 = y1 + diagonal;
    const xa = spineX + dir * straight;
    const xb = xa + dir * diagonal;
    const d = `M ${spineX} ${y0} H ${xa} L ${xb} ${y1} H ${endX}`;

    const state = categoryState(ids);
    const color = STATE_COLORS[state];
    const gradientId = `conn-${index}`;
    linear(gradientId, spineX, 0, endX, 0, [[0, '#ffffff', 0.95], [0.5, '#c3c8cf', 0.8], [1, color, 0.95]]);

    const flow = svgEl('path', { d, class: 'conn-flow', stroke: color, pathLength: 100, filter: 'url(#glow)' });
    flow.style.animationDelay = `${(index * 0.35).toFixed(2)}s`;

    const group = svgEl('g', {});
    group.append(
      svgEl('path', { d, class: 'conn-aura', stroke: color }),
      svgEl('path', { d, class: 'conn-core', stroke: `url(#${gradientId})` }),
      flow,
      // 付け根：回る点線の輪 → 六角形の金属パーツ → 光る芯
      svgEl('circle', { cx: spineX, cy: y0, r: 11.5, class: 'hex-ring', stroke: color }),
      svgEl('polygon', { points: hexPoints(spineX, y0, 7), class: 'hex' }),
      svgEl('circle', { cx: spineX, cy: y0, r: 2.8, fill: color, filter: 'url(#glow)' }),
      // カード側の端：光るひし形
      svgEl('rect', {
        x: endX - 3, y: y1 - 3, width: 6, height: 6, fill: color,
        transform: `rotate(45 ${endX} ${y1})`, filter: 'url(#glow)',
      }),
    );
    svg.append(group);
  });
}

function setupBranches() {
  let scheduled = false;
  let lastStates = '';
  const redraw = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      drawBranches();
    });
  };

  // カードが開いて大きさが変わったり、画面の幅が変わったりしたら描き直す
  const observer = new ResizeObserver(redraw);
  observer.observe(document.getElementById('tree'));
  categoryViews.forEach(({ element }) => observer.observe(element));

  // カテゴリの色が変わったときだけ描き直す（光が流れるアニメーションを途中で止めないため）
  progressUpdaters.push(() => {
    const states = categoryViews.map(({ ids }) => categoryState(ids)).join(',');
    if (states !== lastStates) {
      lastStates = states;
      redraw();
    }
  });
}

// =========================================================
// 上部のボタン
// =========================================================

function setupToolbar() {
  const setAllCategoriesOpen = (open) => {
    categoryViews.forEach(({ element }) => {
      element.open = open;
    });
  };
  const setAllMemosOpen = (open) => {
    itemViews.forEach((view) => view.setMemoOpen(open));
  };

  document.getElementById('expand-all').addEventListener('click', () => setAllCategoriesOpen(true));
  document.getElementById('collapse-all').addEventListener('click', () => setAllCategoriesOpen(false));
  document.getElementById('show-all-memos').addEventListener('click', () => setAllMemosOpen(true));
  document.getElementById('hide-all-memos').addEventListener('click', () => setAllMemosOpen(false));

  document.getElementById('reset').addEventListener('click', () => {
    if (!confirm('覚えた度と、ping-t・練習問題の記録をすべて消します。よろしいですか？')) return;
    statusMap = {};
    records = {};
    questionHistory = {};
    save();   // 消した日時も残るので、引き継ぎで合体しても古い記録は戻らない
    hideToast();
    refreshAll();
  });
}

// 記録がまとめて変わったあと、画面を全部描き直す
function refreshAll() {
  updateQuizStock();
  itemViews.forEach((view) => {
    view.paint();
    view.paintRecord();
  });
  updateProgress();
  renderRanking();
}

// =========================================================
// 記録の引き継ぎ（PC ⇄ スマホ）
// 記録をまとめて「記録コード」かファイルにし、もう一方の端末で読み込んで合体する。
// どこにも送らず、運ぶのは本人（LINE・メールなど）
// =========================================================

const SYNC_APP = 'saa-skill-tree';
const CODE_PREFIX = 'SAA1.';         // 圧縮した記録コード
const CODE_PREFIX_PLAIN = 'SAA0.';   // 圧縮できないブラウザで作った記録コード

function buildExport() {
  return {
    app: SYNC_APP,
    version: 1,
    exportedAt: nowStamp(),
    status: statusMap,
    records,
    history: questionHistory,
    updatedAt,
  };
}

// 文字の並び ⇄ 英数字（URLにも使える Base64）
function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(text) {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '==='.slice((base64.length + 3) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

// 記録を圧縮して短い文字列にする（ブラウザに最初からある CompressionStream を使う）
async function encodeRecordCode() {
  const json = JSON.stringify(buildExport());
  if (typeof CompressionStream === 'undefined') {
    return CODE_PREFIX_PLAIN + bytesToBase64Url(new TextEncoder().encode(json));
  }
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  return CODE_PREFIX + bytesToBase64Url(bytes);
}

// 記録コード・ファイルの中身を読み取る
async function parseIncoming(text) {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('記録コードが空です。');

  let data;
  if (trimmed.startsWith('{')) {
    data = JSON.parse(trimmed);
  } else {
    const code = trimmed.replace(/\s+/g, '');   // 送るときに入った改行や空白は取り除く
    const plain = code.startsWith(CODE_PREFIX_PLAIN);
    if (!plain && !code.startsWith(CODE_PREFIX)) throw new Error('このアプリの記録コードではないようです。');
    let json;
    try {
      const bytes = base64UrlToBytes(code.slice(CODE_PREFIX.length));
      if (plain) {
        json = new TextDecoder().decode(bytes);
      } else {
        if (typeof DecompressionStream === 'undefined') throw new Error('unsupported');
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        json = await new Response(stream).text();
      }
    } catch (error) {
      throw new Error(error.message === 'unsupported'
        ? 'このブラウザは記録コードの展開に対応していません。ファイルで運んでください。'
        : '記録コードが途中で切れているか、形が崩れています。');
    }
    data = JSON.parse(json);
  }
  if (!data || data.app !== SYNC_APP) throw new Error('このアプリの記録ではないようです。');
  return normalizeIncoming(data);
}

// 形のおかしな記録は取り込まない
function normalizeIncoming(data) {
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const entries = (map) => Object.entries(isObject(map) ? map : {});
  const objectsOnly = (map) => Object.fromEntries(entries(map).filter(([, value]) => isObject(value)));
  const stringsOnly = (map) => Object.fromEntries(entries(map).filter(([, value]) => typeof value === 'string'));
  const status = Object.fromEntries(entries(data.status)
    .filter(([, value]) => Number.isInteger(value) && value >= 0 && value < STATUSES.length));
  const times = isObject(data.updatedAt) ? data.updatedAt : {};
  return {
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '',
    s: status,
    r: objectsOnly(data.records),
    h: objectsOnly(data.history),
    t: { s: stringsOnly(times.s), r: stringsOnly(times.r), h: stringsOnly(times.h) },
  };
}

function describeRecords(s, r, h) {
  const lamps = Object.values(s).filter((value) => value > 0).length;
  const answered = Object.values(r).filter((rec) => (rec.correct ?? 0) + (rec.wrong ?? 0) > 0).length;
  const solved = Object.values(h).filter((rec) => (rec.count ?? 0) > 0).length;
  return `ランプ ${lamps}項目・○✕ ${answered}項目・練習問題 ${solved}問`;
}

// 日時がないときに比べる「どれだけ進んだか」
function progressScore(part, value) {
  if (value === undefined) return -1;
  if (part === 's') return value;
  if (part === 'h') return value.count ?? 0;
  return (value.correct ?? 0) + (value.wrong ?? 0);
}

// 合体：項目・問題ごとに、最後に記録した方を残す（日時がなければ進んでいる方）
function mergeIncoming(incoming) {
  const local = { s: statusMap, r: records, h: questionHistory };
  const merged = { s: {}, r: {}, h: {} };
  const times = { s: {}, r: {}, h: {} };
  let changed = 0;

  ['s', 'r', 'h'].forEach((part) => {
    const ids = new Set([
      ...Object.keys(local[part]), ...Object.keys(updatedAt[part]),
      ...Object.keys(incoming[part]), ...Object.keys(incoming.t[part]),
    ]);
    ids.forEach((id) => {
      const mine = local[part][id];
      const theirs = incoming[part][id];
      const myTime = updatedAt[part][id] ?? '';
      const theirTime = incoming.t[part][id] ?? '';
      const takeTheirs = myTime !== theirTime
        ? theirTime > myTime
        : progressScore(part, theirs) > progressScore(part, mine);
      const value = takeTheirs ? theirs : mine;
      const time = takeTheirs ? theirTime : myTime;
      if (value !== undefined) merged[part][id] = value;
      if (time) times[part][id] = time;
      if (takeTheirs && JSON.stringify(theirs) !== JSON.stringify(mine)) changed += 1;
    });
  });

  statusMap = merged.s;
  records = merged.r;
  questionHistory = merged.h;
  updatedAt = times;
  lastSaved = snapshot();   // 読み込んだ記録に「今」の消印を押さないように
  save();
  return changed;
}

// 「2026-11-29T21:05:30」を「11/29 21:05」に
function shortStamp(stamp) {
  if (!stamp) return '不明';
  const [date, time = ''] = stamp.split('T');
  return `${shortDate(date)} ${time.slice(0, 5)}`.trim();
}

function setupSync() {
  const dialog = document.getElementById('sync');
  const summary = document.getElementById('sync-summary');
  const output = document.getElementById('sync-output');
  const outputWrap = document.getElementById('sync-output-wrap');
  const exportMessage = document.getElementById('sync-export-message');
  const input = document.getElementById('sync-input');
  const fileInput = document.getElementById('sync-file');
  const importMessage = document.getElementById('sync-import-message');
  const shareButton = document.getElementById('sync-share');

  const setMessage = (element, text, kind = '') => {
    element.textContent = text;
    element.className = `sync-message ${kind}`;
  };
  const updateSummary = () => {
    summary.textContent = `この端末の記録：${describeRecords(statusMap, records, questionHistory)}`;
  };

  shareButton.hidden = typeof navigator.share !== 'function';

  document.getElementById('sync-open').addEventListener('click', () => {
    updateSummary();
    outputWrap.hidden = true;
    output.value = '';
    input.value = '';
    setMessage(exportMessage, '');
    setMessage(importMessage, '');
    dialog.showModal();
  });
  document.getElementById('sync-close').addEventListener('click', () => dialog.close());
  // 画面の外側（暗いところ）を押したら閉じる
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  const showCode = async () => {
    const code = await encodeRecordCode();
    output.value = code;
    outputWrap.hidden = false;
    return code;
  };

  document.getElementById('sync-copy').addEventListener('click', async () => {
    const code = await showCode();
    try {
      await navigator.clipboard.writeText(code);
      setMessage(exportMessage, `記録コード（${code.length.toLocaleString()}文字）をコピーしました。LINEやメールで自分に送り、もう一方の端末の②に貼り付けてください。`, 'ok');
    } catch {
      output.focus();
      output.select();
      setMessage(exportMessage, '自動でコピーできませんでした。下の文字列を全部選んでコピーしてください。', 'ng');
    }
  });

  shareButton.addEventListener('click', async () => {
    const code = await showCode();
    try {
      await navigator.share({ title: 'SAA Skill Tree の記録', text: code });
    } catch (error) {
      if (error.name !== 'AbortError') setMessage(exportMessage, '共有できませんでした。「記録コードをコピー」を使ってください。', 'ng');
    }
  });

  document.getElementById('sync-download').addEventListener('click', async () => {
    const stamp = nowStamp().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
    const name = `saa-skill-tree-record-${stamp}.json`;
    const file = new File([JSON.stringify(buildExport(), null, 1)], name, { type: 'application/json' });

    // スマホでは「共有」から保存先（ファイル・ドライブなど）を選べる方が確実
    const isTouch = matchMedia('(pointer: coarse)').matches;
    if (isTouch && navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'SAA Skill Tree の記録' });
        setMessage(exportMessage, `記録ファイル（${name}）を送りました。`, 'ok');
      } catch (error) {
        if (error.name !== 'AbortError') setMessage(exportMessage, 'ファイルを共有できませんでした。「記録コードをコピー」を使ってください。', 'ng');
      }
      return;
    }
    const url = URL.createObjectURL(file);
    const link = el('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setMessage(exportMessage, `記録ファイル（${name}）を保存しました。もう一方の端末に移し、②の「ファイルを選ぶ」で読み込んでください。`, 'ok');
  });

  const importText = async (text) => {
    let incoming;
    try {
      incoming = await parseIncoming(text);
    } catch (error) {
      const reason = error instanceof SyntaxError ? '記録が途中で切れているか、形が崩れています。' : error.message;
      setMessage(importMessage, `読み込めませんでした：${reason}`, 'ng');
      return;
    }
    const ok = confirm(
      '記録を読み込んで、この端末の記録と合体します。\n\n' +
      `書き出した日時：${shortStamp(incoming.exportedAt)}\n` +
      `読み込む記録：${describeRecords(incoming.s, incoming.r, incoming.h)}\n` +
      `この端末の記録：${describeRecords(statusMap, records, questionHistory)}\n\n` +
      '項目・問題ごとに、最後に記録した方が残ります。よろしいですか？',
    );
    if (!ok) return;
    const changed = mergeIncoming(incoming);
    refreshAll();
    updateSummary();
    input.value = '';
    setMessage(importMessage, changed > 0
      ? `読み込みました。${changed}件の記録を新しくしました。`
      : '読み込みました。この端末の記録の方が新しかったので、変わったところはありません。', 'ok');
  };

  document.getElementById('sync-import').addEventListener('click', () => importText(input.value));
  document.getElementById('sync-pick').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const [file] = fileInput.files;
    fileInput.value = '';
    if (file) importText(await file.text());
  });
}

// =========================================================
// 用語集（文章の中の用語に下線を付け、タップで意味を出す）
// =========================================================

const glossaryByKey = new Map();   // 書き方（見出し・別の書き方）→ 用語
let glossaryPattern = null;        // 文章から用語を見つけるための検索パターン
let termPopTarget = null;          // 今、吹き出しを出している用語

// 用語集を読み込み、長い書き方から順に探すパターンを作る
//（「S3 Glacier Deep Archive」を「S3」より先に見つけるため）
function buildGlossary(terms) {
  terms.forEach((entry) => {
    [entry.term, ...(entry.aliases ?? [])].forEach((key) => glossaryByKey.set(key, entry));
  });
  if (glossaryByKey.size === 0) return;
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 英数字で始まる・終わる用語は、前後が英数字でないときだけ見つける（「AZ」を「AZURE」の中で拾わない）
  const toPattern = (key) => {
    let pattern = escape(key);
    if (/^[A-Za-z0-9]/.test(key)) pattern = `(?<![A-Za-z0-9])${pattern}`;
    if (/[A-Za-z0-9]$/.test(key)) pattern = `${pattern}(?![A-Za-z0-9])`;
    return pattern;
  };
  const keys = [...glossaryByKey.keys()].sort((a, b) => b.length - a.length);
  glossaryPattern = new RegExp(keys.map(toPattern).join('|'), 'g');
}

// 文章を、用語に下線を付けた部品にして返す。同じ用語は、その文章の中で最初の1回だけ下線を付ける
// linkFrom：この項目の説明の中なら、その項目自身への「ツリーで見る」は出さない
// inQuiz：練習問題の中では「ツリーで見る」を出さない（問題の画面が閉じてしまうため）
function withTerms(text, { linkFrom = null, inQuiz = false } = {}) {
  const fragment = document.createDocumentFragment();
  if (!glossaryPattern || !text) {
    fragment.append(text ?? '');
    return fragment;
  }
  const used = new Set();
  let last = 0;
  for (const match of text.matchAll(glossaryPattern)) {
    const entry = glossaryByKey.get(match[0]);
    if (!entry || used.has(entry)) continue;
    used.add(entry);
    fragment.append(text.slice(last, match.index));
    fragment.append(createTerm(match[0], entry, { linkFrom, inQuiz }));
    last = match.index + match[0].length;
  }
  fragment.append(text.slice(last));
  return fragment;
}

// 下線付きの用語。選択肢ボタンの中にも置けるよう、ボタン要素ではなく「ボタンの役をする文字」にする
function createTerm(text, entry, { linkFrom, inQuiz }) {
  const term = el('span', 'term', text);
  term.tabIndex = 0;
  term.setAttribute('role', 'button');
  term.setAttribute('aria-haspopup', 'dialog');
  const open = (event) => {
    event.preventDefault();
    event.stopPropagation();   // 選択肢や項目の見出しまで押したことにならないように
    if (termPopTarget === term) {
      closeTermPop();
      return;
    }
    const showLink = !inQuiz && entry.item && entry.item !== linkFrom && itemViews.has(entry.item);
    openTermPop(term, entry, showLink);
  };
  term.addEventListener('click', open);
  term.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') open(event);
  });
  return term;
}

function openTermPop(term, entry, showLink) {
  closeTermPop();
  const pop = el('div', 'term-pop metal');
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', `${entry.term} の意味`);

  const head = el('p', 'term-pop-head');
  head.append(el('b', 'term-pop-title', entry.term));
  if (entry.full) head.append(el('span', 'term-pop-full', entry.full));
  pop.append(head, el('p', 'term-pop-text', entry.meaning));

  if (showLink) {
    const link = button('btn-metal term-pop-link', 'ツリーで見る ▶');
    link.addEventListener('click', () => {
      closeTermPop();
      focusItem(entry.item);
    });
    pop.append(link);
  }

  // 練習問題の画面の中では、その画面の上に出す（外に置くと画面の裏に隠れるため）
  (term.closest('dialog') ?? document.body).append(pop);
  termPopTarget = term;
  term.classList.add('open');
  placeTermPop(pop, term);
}

// 用語のすぐ下に出す。下に入りきらないときは上に出し、左右は画面からはみ出さないようにする
function placeTermPop(pop, term) {
  const margin = 8;
  const rect = term.getBoundingClientRect();
  const width = Math.min(320, window.innerWidth - margin * 2);
  pop.style.width = `${width}px`;
  const height = pop.offsetHeight;
  const left = Math.min(Math.max(margin, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - margin);
  const below = rect.bottom + 8;
  const top = below + height > window.innerHeight - margin && rect.top - 8 - height > margin
    ? rect.top - 8 - height
    : below;
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function closeTermPop() {
  document.querySelectorAll('.term-pop').forEach((pop) => pop.remove());
  termPopTarget?.classList.remove('open');
  termPopTarget = null;
}

function setupGlossary() {
  // 吹き出しの外を押したら閉じる
  document.addEventListener('click', (event) => {
    if (termPopTarget && !event.target.closest('.term-pop')) closeTermPop();
  });
  // Esc で閉じる（練習問題の画面ごと閉じてしまわないよう、吹き出しだけを閉じる）
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && termPopTarget) {
      event.preventDefault();
      event.stopPropagation();
      closeTermPop();
    }
  }, true);
  document.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('cancel', (event) => {
      if (termPopTarget) {
        event.preventDefault();
        closeTermPop();
      }
    });
    dialog.addEventListener('close', closeTermPop);
  });
  // 画面が動いたら、吹き出しが用語から離れてしまうので閉じる
  window.addEventListener('scroll', closeTermPop, true);
  window.addEventListener('resize', closeTermPop);
}

// =========================================================
// 起動
// =========================================================

async function main() {
  const treeElement = document.getElementById('tree');

  let data;
  try {
    data = await fetchJSON('data/saa-tree.json');
  } catch (error) {
    treeElement.append(el('p', 'error',
      `ツリーデータを読み込めませんでした（${error.message}）。` +
      '作業フォルダで「python -m http.server 8000」を実行し、http://localhost:8000 を開いてください。'));
    return;
  }

  // 練習問題は、読み込めなくてもアプリ自体は使えるようにする
  try {
    questions = (await fetchJSON('data/questions.json')).questions ?? [];
  } catch (error) {
    console.warn('練習問題を読み込めませんでした', error);
    questions = [];
  }

  // 用語集も、読み込めなくてもアプリ自体は使えるようにする（下線が付かないだけ）
  try {
    buildGlossary((await fetchJSON('data/glossary.json')).terms ?? []);
  } catch (error) {
    console.warn('用語集を読み込めませんでした', error);
  }

  statusMap = load(STATUS_KEY);
  records = load(RECORD_KEY);
  questionHistory = load(HISTORY_KEY);
  updatedAt = loadUpdatedAt();
  lastSaved = snapshot();

  // 問題を項目ごとに分けておく（ツリーにない項目の問題は使わない）
  const categories = data.children ?? [];
  const allIds = new Set(categories.flatMap(collectIds));
  questions = questions.filter((q) => allIds.has(q.itemId));
  questions.forEach((q) => {
    if (!questionsByItem.has(q.itemId)) questionsByItem.set(q.itemId, []);
    questionsByItem.get(q.itemId).push(q);
  });

  document.getElementById('overall').append(createGauge([...allIds]));
  renderLegend();

  // カテゴリを左右交互に振り分ける（1番目は左、2番目は右…）
  const leftColumn = document.getElementById('col-left');
  const rightColumn = document.getElementById('col-right');
  categories.forEach((category, index) => {
    const side = index % 2 === 0 ? 'left' : 'right';
    const element = createCategory(category, index, side);
    element.style.order = index;   // 細い画面で1列にしたとき、番号順に並べるため
    (side === 'left' ? leftColumn : rightColumn).append(element);
  });

  setupToolbar();
  setupSearch();
  setupToast();
  setupQuiz();
  setupSync();
  setupGlossary();
  setupBranches();
  updateProgress();
  renderRanking();
}

// 公開したサイト（https）では、圏外でも開けるようにサービスワーカー（sw.js）を登録する。
// パソコンでの開発中（localhost）は、古いファイルが表示されて紛らわしいので使わない
function registerServiceWorker() {
  const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
  if (!('serviceWorker' in navigator) || isLocal || location.protocol !== 'https:') return;
  navigator.serviceWorker.register('sw.js').catch((error) => {
    console.warn('サービスワーカーを登録できませんでした', error);
  });
}

main();
registerServiceWorker();

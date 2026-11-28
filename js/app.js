'use strict';

// =========================================================
// 設定
// =========================================================

// ブラウザのメモ帳（localStorage）に保存するときの名前
const STORAGE_KEY = 'aws-skill-tree:status:v1';

// 覚えた度の3段階（0 → 1 → 2 → 0 … と切り替わる）
const STATUSES = ['まだ', 'なんとなく', '説明できる'];

// 試験分野のラベル
const TAGS = {
  security: { short: '安全', label: '安全な設計' },
  resilience: { short: '耐障害', label: '壊れにくい設計' },
  performance: { short: '性能', label: '速い設計' },
  cost: { short: 'コスト', label: '安くする設計' },
};

// 細い画面（1列表示）に切り替わる幅。css/style.css の @media と合わせる
const SINGLE_COLUMN_QUERY = '(max-width: 860px)';

const SVG_NS = 'http://www.w3.org/2000/svg';

// =========================================================
// 状態
// =========================================================

let statusMap = {};            // { 項目のid: 0〜2 } の形で覚えた度を持つ
const progressUpdaters = [];   // 進み具合の表示を更新する関数
const repainters = [];         // 葉っぱの色を塗り直す関数（リセット時に使う）
const memoTogglers = [];       // 説明を開け閉めする関数（一括表示に使う）
const categoryViews = [];      // 枝を描くために、カテゴリの要素と左右を覚えておく

// =========================================================
// 保存と読み込み
// =========================================================

function loadStatus() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
  } catch {
    return {};
  }
}

function saveStatus() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(statusMap));
}

function getStatus(id) {
  return statusMap[id] ?? 0;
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

function ratio(part, total) {
  return total ? part / total : 0;
}

// 「IAM（Identity and Access Management）」を「IAM」と「Identity and …」に分ける
function splitName(name) {
  const match = name.match(/^(.+?)（(.+)）$/);
  return match ? [match[1], match[2]] : [name, null];
}

function updateProgress() {
  progressUpdaters.forEach((update) => update());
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

  const num = el('span', 'gauge-num');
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
      item.append(el('i', `leaf s${statusIndex}`), STATUSES[statusIndex], el('b', null, String(value)));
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
// 各項目（葉っぱ＋単語帳）
// =========================================================

// 開いたときに出る説明（ひとこと＋SAAのポイント）
function createMemo(node) {
  const memo = el('div', 'item-memo');
  memo.append(el('p', 'memo-lead', node.memo ?? '（説明はまだありません）'));

  if (node.points?.length) {
    memo.append(el('p', 'memo-heading', 'SAAのポイント'));
    const list = el('ul', 'memo-points');
    node.points.forEach((point) => list.append(el('li', null, point)));
    memo.append(list);
  }
  return memo;
}

function createTags(tags) {
  const wrap = el('span', 'item-tags');
  for (const key of tags ?? []) {
    const tag = el('span', 'tag', TAGS[key]?.short ?? key);
    tag.title = TAGS[key]?.label ?? key;
    wrap.append(tag);
  }
  return wrap;
}

function createItem(node) {
  const item = el('li', 'item');
  const row = el('div', 'item-row');

  // 左の葉っぱ：クリックで覚えた度を切り替える
  const leafButton = el('button', 'leaf-btn');
  leafButton.type = 'button';
  const leaf = el('span', 'leaf');
  leafButton.append(leaf);

  // タイトル：クリックで説明を開く
  const titleButton = el('button', 'item-title');
  titleButton.type = 'button';
  titleButton.setAttribute('aria-expanded', 'false');

  const [mainName, subName] = splitName(node.name);
  const name = el('span', 'item-name');
  name.append(el('span', 'item-main', mainName));
  if (subName) name.append(el('span', 'item-sub', subName));
  titleButton.append(name, createTags(node.tags), el('span', 'chevron'));

  row.append(leafButton, titleButton);

  const memo = createMemo(node);
  memo.hidden = true;
  item.append(row, memo);

  // 下にぶら下がる項目があれば、一段下げて続ける
  if (node.children?.length) {
    item.append(createList(node.children, 'sublist'));
  }

  const paint = () => {
    const status = getStatus(node.id);
    leaf.className = `leaf s${status}`;
    const label = `覚えた度：${STATUSES[status]}（クリックで切り替え）`;
    leafButton.title = label;
    leafButton.setAttribute('aria-label', label);
  };

  const setMemoOpen = (open) => {
    memo.hidden = !open;
    titleButton.setAttribute('aria-expanded', String(open));
  };

  leafButton.addEventListener('click', () => {
    statusMap[node.id] = (getStatus(node.id) + 1) % STATUSES.length;
    saveStatus();
    paint();
    updateProgress();
  });
  titleButton.addEventListener('click', () => setMemoOpen(memo.hidden));

  paint();
  repainters.push(paint);
  memoTogglers.push(setMemoOpen);
  return item;
}

function createList(nodes, className = 'list') {
  const list = el('ul', className);
  nodes.forEach((node) => list.append(createItem(node)));
  return list;
}

// =========================================================
// カテゴリ（枝の先のカード。開け閉めできる）
// =========================================================

function createCategory(category, index, side) {
  const ids = collectIds(category);
  const details = el('details', `category side-${side}`);
  const summary = el('summary', 'cat-summary');

  const head = el('div', 'cat-head');
  const titles = el('div', 'cat-titles');
  titles.append(
    el('span', 'cat-title', category.name.replace(/^\d+\.\s*/, '')),
    el('span', 'cat-memo', category.memo ?? ''),
  );
  head.append(
    el('span', 'cat-index', String(index + 1).padStart(2, '0')),
    titles,
    createCount(ids),
    el('span', 'chevron'),
  );
  summary.append(head, createBar(ids));

  const body = el('div', 'cat-body');
  body.append(createList(category.children ?? []));
  details.append(summary, body);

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
// 幹と枝を描く（カードの位置を測って、曲線でつなぐ）
// =========================================================

function drawBranches() {
  const treeElement = document.getElementById('tree');
  const svg = document.getElementById('branches');
  const treeRect = treeElement.getBoundingClientRect();
  const width = treeElement.clientWidth;
  const height = treeElement.clientHeight;
  const single = window.matchMedia(SINGLE_COLUMN_QUERY).matches;
  const trunkX = single ? 24 : width / 2;

  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.replaceChildren();

  // 色のグラデーション（幹は上ほど明るく、枝は幹に近いほど明るく）
  const defs = svgEl('defs', {});
  const gradient = (id, attrs, stops) => {
    const g = svgEl('linearGradient', { id, ...attrs });
    stops.forEach(([offset, opacity]) => {
      g.append(svgEl('stop', { offset, 'stop-color': '#d6b77a', 'stop-opacity': opacity }));
    });
    defs.append(g);
  };
  gradient('trunk-grad', { x1: 0, y1: 0, x2: 0, y2: 1 }, [[0, 0.9], [0.7, 0.45], [1, 0.15]]);
  gradient('branch-left', { x1: 1, y1: 0, x2: 0, y2: 0 }, [[0, 0.75], [1, 0.2]]);
  gradient('branch-right', { x1: 0, y1: 0, x2: 1, y2: 0 }, [[0, 0.75], [1, 0.2]]);
  svg.append(defs);

  // 幹
  const trunkPath = `M ${trunkX} 0 L ${trunkX} ${height}`;
  svg.append(
    svgEl('path', { d: trunkPath, class: 'trunk-glow' }),
    svgEl('path', { d: trunkPath, class: 'trunk' }),
  );

  // 枝：幹の少し下から、外側へ向かって上がりながらカードの縁へつなぐ
  for (const { element, side, ids } of categoryViews) {
    const rect = element.getBoundingClientRect();
    const toLeft = !single && side === 'left';
    const endX = (toLeft ? rect.right : rect.left) - treeRect.left;
    const endY = rect.top - treeRect.top + 40;
    const startY = endY + 46;
    const dx = endX - trunkX;

    const d = `M ${trunkX} ${startY} C ${trunkX + dx * 0.55} ${startY}, ${trunkX + dx * 0.4} ${endY}, ${endX} ${endY}`;
    svg.append(svgEl('path', { d, class: 'branch', stroke: `url(#branch-${toLeft ? 'left' : 'right'})` }));

    const c = countStatus(ids);
    const done = c.total > 0 && c.green === c.total;
    svg.append(
      svgEl('circle', { cx: trunkX, cy: startY, r: 4, class: done ? 'joint done' : 'joint' }),
      svgEl('circle', { cx: endX, cy: endY, r: 2.2, class: 'tip' }),
    );
  }
}

function setupBranches() {
  let scheduled = false;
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

  // カテゴリが全部「説明できる」になったら、付け根の丸を緑にする
  progressUpdaters.push(redraw);
  redraw();
}

// =========================================================
// ボタン
// =========================================================

function setupToolbar() {
  const setAllCategoriesOpen = (open) => {
    categoryViews.forEach(({ element }) => {
      element.open = open;
    });
  };

  document.getElementById('expand-all').addEventListener('click', () => setAllCategoriesOpen(true));
  document.getElementById('collapse-all').addEventListener('click', () => setAllCategoriesOpen(false));
  document.getElementById('show-all-memos').addEventListener('click', () => memoTogglers.forEach((f) => f(true)));
  document.getElementById('hide-all-memos').addEventListener('click', () => memoTogglers.forEach((f) => f(false)));

  document.getElementById('reset').addEventListener('click', () => {
    if (!confirm('すべての項目を「まだ」に戻します。よろしいですか？')) return;
    statusMap = {};
    saveStatus();
    repainters.forEach((paint) => paint());
    updateProgress();
  });
}

// =========================================================
// 起動
// =========================================================

async function main() {
  const treeElement = document.getElementById('tree');

  let data;
  try {
    const response = await fetch('data/saa-tree.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
  } catch (error) {
    treeElement.append(el('p', 'error',
      `ツリーデータを読み込めませんでした（${error.message}）。` +
      '作業フォルダで「python -m http.server 8000」を実行し、http://localhost:8000 を開いてください。'));
    return;
  }

  statusMap = loadStatus();

  const categories = data.children ?? [];
  document.getElementById('overall').append(createGauge(categories.flatMap(collectIds)));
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
  updateProgress();
  setupBranches();
}

main();

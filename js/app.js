'use strict';

// ===== 設定 =====

// ブラウザのメモ帳（localStorage）に保存するときの名前
const STORAGE_KEY = 'aws-skill-tree:status:v1';

// 覚えた度の3段階（0 → 1 → 2 → 0 … と切り替わる）
const STATUSES = [
  { label: 'まだ', className: 'status-0' },
  { label: 'なんとなく', className: 'status-1' },
  { label: '説明できる', className: 'status-2' },
];

// 試験分野ラベルの絵文字
const TAG_ICONS = {
  security: '🔒',
  resilience: '🛡️',
  performance: '⚡',
  cost: '💰',
};

// ===== 状態 =====

let statusMap = {};          // { 項目のid: 0〜2 } の形で覚えた度を持つ
const progressViews = [];    // 進み具合の棒グラフ（後でまとめて更新する）
const repainters = [];       // 各項目の色を塗り直す関数（リセット時に使う）
const memoTogglers = [];     // 各項目の説明を開け閉めする関数（一括表示に使う）

// ===== 保存と読み込み =====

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

// ===== 小さな道具 =====

// 要素を作る（textContent を使うので、データに記号が入っていても安全）
function el(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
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

// ===== 進み具合の棒グラフ =====

function createProgress(ids) {
  const wrap = el('div', 'progress');
  const bar = el('div', 'progress-bar');
  const green = el('div', 'progress-green');
  const yellow = el('div', 'progress-yellow');
  const text = el('span', 'progress-text');

  bar.append(green, yellow);
  wrap.append(bar, text);
  progressViews.push({ ids, green, yellow, text });
  return wrap;
}

function updateProgress() {
  for (const view of progressViews) {
    const total = view.ids.length;
    const greenCount = view.ids.filter((id) => getStatus(id) === 2).length;
    const yellowCount = view.ids.filter((id) => getStatus(id) === 1).length;
    const percent = total ? Math.round((greenCount / total) * 100) : 0;

    view.green.style.width = total ? `${(greenCount / total) * 100}%` : '0%';
    view.yellow.style.width = total ? `${(yellowCount / total) * 100}%` : '0%';
    view.text.textContent = `説明できる ${greenCount}／${total}（${percent}%）　なんとなく ${yellowCount}`;
  }
}

// ===== 各項目（葉っぱ＋単語帳カード） =====

// 開いたときに出る説明（ひとこと＋SAAのポイント）
function createMemo(node) {
  const memo = el('div', 'card-memo');
  memo.append(el('p', 'memo-lead', node.memo ?? '（説明はまだありません）'));

  if (node.points?.length) {
    memo.append(el('p', 'memo-heading', 'SAAのポイント'));
    const list = el('ul', 'memo-points');
    node.points.forEach((point) => list.append(el('li', null, point)));
    memo.append(list);
  }
  return memo;
}

function createNodeItem(node) {
  const item = el('li', 'node-item');
  const row = el('div', 'node-row');

  // --- 左の葉っぱ：クリックで覚えた度を切り替える ---
  const leafButton = el('button', 'leaf-toggle');
  leafButton.type = 'button';
  leafButton.append(el('span', 'leaf'));

  // --- 右のカード：タイトルをクリックすると説明が開く ---
  const card = el('div', 'card');
  const titleButton = el('button', 'card-title');
  titleButton.type = 'button';
  titleButton.setAttribute('aria-expanded', 'false');
  titleButton.append(
    el('span', 'card-name', node.name),
    el('span', 'card-tags', (node.tags ?? []).map((t) => TAG_ICONS[t] ?? '').join('')),
    el('span', 'card-caret', '▸'),
  );

  const memo = createMemo(node);
  memo.hidden = true;
  card.append(titleButton, memo);

  row.append(leafButton, card);
  item.append(row);

  // 今の状態に合わせて色を塗る
  const paint = () => {
    const status = STATUSES[getStatus(node.id)];
    item.className = `node-item ${status.className}`;
    const label = `覚えた度：${status.label}（クリックで切り替え）`;
    leafButton.title = label;
    leafButton.setAttribute('aria-label', label);
  };

  // 説明を開く・閉じる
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

  // 下にぶら下がる項目があれば、小枝として続ける
  if (node.children?.length) {
    item.append(createNodeList(node.children));
  }
  return item;
}

function createNodeList(nodes) {
  const list = el('ul', 'node-list');
  nodes.forEach((node) => list.append(createNodeItem(node)));
  return list;
}

// ===== カテゴリ（大きな枝。開け閉めできる） =====

function createCategory(category, side) {
  const details = el('details', `category side-${side}`);
  const summary = el('summary');

  summary.append(
    el('span', 'category-title', category.name),
    el('span', 'category-memo', category.memo ?? ''),
    createProgress(collectIds(category)),
  );
  details.append(summary, createNodeList(category.children ?? []));
  return details;
}

function renderLegend(tagLegend) {
  const legend = document.getElementById('legend');
  for (const text of Object.values(tagLegend ?? {})) {
    legend.append(el('span', null, text));
  }
}

// ===== ボタン =====

function setupToolbar() {
  const setAllCategoriesOpen = (open) => {
    document.querySelectorAll('details.category').forEach((d) => {
      d.open = open;
    });
  };

  document.getElementById('expand-all').addEventListener('click', () => setAllCategoriesOpen(true));
  document.getElementById('collapse-all').addEventListener('click', () => setAllCategoriesOpen(false));
  document.getElementById('show-all-memos').addEventListener('click', () => memoTogglers.forEach((f) => f(true)));
  document.getElementById('hide-all-memos').addEventListener('click', () => memoTogglers.forEach((f) => f(false)));

  document.getElementById('reset').addEventListener('click', () => {
    if (!confirm('すべての項目を「まだ（赤）」に戻します。よろしいですか？')) return;
    statusMap = {};
    saveStatus();
    repainters.forEach((paint) => paint());
    updateProgress();
  });
}

// ===== 起動 =====

async function main() {
  const treeRoot = document.getElementById('tree');

  let tree;
  try {
    const response = await fetch('data/saa-tree.json');
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    tree = await response.json();
  } catch (error) {
    treeRoot.append(el('p', 'error',
      `ツリーデータを読み込めませんでした（${error.message}）。` +
      '作業フォルダで「python -m http.server 8000」を実行し、http://localhost:8000 を開いてください。'));
    return;
  }

  statusMap = loadStatus();

  const categories = tree.children ?? [];
  const allIds = categories.flatMap(collectIds);
  document.getElementById('overall-progress').append(createProgress(allIds));

  renderLegend(tree.tagLegend);

  // カテゴリを左右交互に振り分ける（1番目は左、2番目は右…）
  const leftColumn = document.getElementById('branches-left');
  const rightColumn = document.getElementById('branches-right');
  categories.forEach((category, index) => {
    const side = index % 2 === 0 ? 'left' : 'right';
    const element = createCategory(category, side);
    element.style.order = index;   // 細い画面で1列にしたとき、番号順に並べるため
    (side === 'left' ? leftColumn : rightColumn).append(element);
  });
  setupToolbar();
  updateProgress();
}

main();

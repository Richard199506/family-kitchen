/* ============ 全局状态 ============ */
let state = null;
let tab = 'recipes';
let activeCat = '肉菜';
let modalOpen = false;
const $ = (s) => document.querySelector(s);
const uid = () => 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const todayStr = () => {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
const WEEK_DAYS = [['mon', '周一'], ['tue', '周二'], ['wed', '周三'], ['thu', '周四'], ['fri', '周五'], ['sat', '周六'], ['sun', '周日']];
const CAT_ORDER = ['肉菜', '素菜', '主食', '小食', '饮品', '水果', '减肥餐', '买熟食', '外出吃大餐', '今天点外卖'];
const CAT_ICON = { '肉菜': '🍖', '素菜': '🥬', '主食': '🍚', '小食': '🍟', '饮品': '🥤', '水果': '🍎', '减肥餐': '🥗', '买熟食': '🍗', '外出吃大餐': '🍽️', '今天点外卖': '🛵' };
function thumbHtml(dish, cls, style) {
  const s = style ? ` style="${style}"` : '';
  if (dish.image) return `<div class="${cls}"${s}><img src="${dish.image}" alt="${dish.name}" /></div>`;
  return `<div class="${cls}"${s}>${dish.emoji}</div>`;
}

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ============ 服务端同步 ============ */
async function loadState() {
  const res = await fetch('/api/state');
  state = await res.json();
  if (state.today.date !== todayStr()) {
    await commit((n) => { n.today = { date: todayStr(), items: [] }; });
  }
}
async function commit(mutator) {
  const base = state.version;
  const next = JSON.parse(JSON.stringify(state));
  mutator(next);
  const res = await fetch('/api/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseVersion: base, next })
  });
  if (res.status === 409) {
    const data = await res.json();
    state = data.state;
    render();
    toast('家人刚也改了菜单，已为你刷新，请重试');
    return false;
  }
  if (!res.ok) { toast('保存失败，请重试'); return false; }
  const data = await res.json();
  state = JSON.parse(JSON.stringify(next));
  state.version = data.version;
  render();
  return true;
}
function connectWS() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(proto + '://' + location.host + '/ws');
  ws.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'state' && msg.state.version !== state.version) {
      state = msg.state;
      render();
    }
  };
  ws.onclose = () => setTimeout(connectWS, 1500);
}

/* ============ 采购清单派生 ============ */
function qtyText(ing) {
  return ing.qty === null || ing.qty === '' ? ing.unit || '适量' : ing.qty + ing.unit;
}
function rebuildAuto(next) {
  const manual = (next.shopping || []).filter((s) => s.manual);
  const autoMap = {};
  next.today.items.forEach((item) => {
    const dish = next.dishes.find((d) => d.id === item.dishId);
    if (!dish) return;
    dish.ingredients.filter((ing) => item.picked.includes(ing.name)).forEach((ing) => {
      const key = ing.name + '|' + (ing.unit || '');
      if (!autoMap[key]) autoMap[key] = { name: ing.name, unit: ing.unit || '', qty: 0, sources: {}, bought: false };
      if (ing.qty !== null && ing.qty !== '') autoMap[key].qty += ing.qty;
      autoMap[key].sources[dish.name] = (autoMap[key].sources[dish.name] || 0) + 1;
    });
  });
  // 继承已购状态
  const oldBought = {};
  (next.shopping || []).forEach((s) => { oldBought[s.name + '|' + (s.unit || '')] = s.bought; });
  const autos = Object.values(autoMap).map((a) => ({
    id: uid(), manual: false, bought: !!oldBought[a.name + '|' + a.unit], ...a
  }));
  next.shopping = [...manual, ...autos];
}
function mergeManual(next, name, qty, unit, source) {
  const key = name + '|' + (unit || '');
  let hit = next.shopping.find((s) => s.manual && s.name === name && (s.unit || '') === (unit || ''));
  if (!hit) {
    hit = { id: uid(), manual: true, name, unit: unit || '', qty: 0, sources: {}, bought: false };
    next.shopping.push(hit);
  }
  if (qty) hit.qty += Number(qty);
  if (source) hit.sources[source] = (hit.sources[source] || 0) + 1;
}

/* ============ 弹窗 ============ */
function openModal(html) {
  $('#modal').innerHTML = html;
  $('#modal-mask').classList.add('show');
  modalOpen = true;
}
function closeModal() {
  $('#modal-mask').classList.remove('show');
  modalOpen = false;
}
$('#modal-mask').addEventListener('click', (e) => { if (e.target === $('#modal-mask')) closeModal(); });

/* 点菜弹窗：target = {type:'today'} 或 {type:'week', day} */
async function addDirect(dish, target) {
  const ok = await commit((n) => {
    const item = { id: uid(), dishId: dish.id, picked: [], cooked: false, external: !!dish.external };
    if (target.type === 'today') n.today.items.push(item);
    else n.week[target.day].push(item);
    if (target.type === 'today') rebuildAuto(n);
  });
  if (ok) toast('已加入' + (target.type === 'today' ? '今日菜单' : '周计划'));
}
function openDishModal(dish, target) {
  if (dish.external) { addDirect(dish, target); return; }
  const rows = dish.ingredients.map((ing, i) => `
    <div class="ing-line checked" data-i="${i}">
      <span class="nm">${ing.name}</span>
      <span class="qq">${qtyText(ing)}</span>
      <span class="circle checked">✓</span>
    </div>`).join('') || '<p class="empty-tip">这道菜还没录入食材</p>';
  openModal(`
    <div class="modal-head"><h2>${dish.name}</h2><button class="x" onclick="closeModal()">✕</button></div>
    <p class="card-sub" style="margin-bottom:12px">勾选需要购买的食材（默认全选）</p>
    <div id="pick-list">${rows}</div>
    <div class="btn-row">
      <button class="btn ghost" onclick="closeModal()">取消</button>
      <button class="btn pink" id="confirm-pick">加入今日菜单</button>
    </div>`);
  const picked = new Set(dish.ingredients.map((_, i) => i));
  $('#pick-list').querySelectorAll('.ing-line').forEach((line) => {
    line.addEventListener('click', () => {
      const i = Number(line.dataset.i);
      const circle = line.querySelector('.circle');
      if (picked.has(i)) { picked.delete(); line.classList.remove('checked'); circle.classList.remove('checked'); circle.textContent = ''; }
      else { picked.add(i); line.classList.add('checked'); circle.classList.add('checked'); circle.textContent = '✓'; }
    });
  });
  $('#confirm-pick').textContent = target.type === 'week' ? '加入' + (WEEK_DAYS.find((w) => w[0] === target.day)[1]) : '加入今日菜单';
  $('#confirm-pick').onclick = async () => {
    const pickedNames = dish.ingredients.filter((_, i) => picked.has(i)).map((ing) => ing.name);
    const ok = await commit((n) => {
      const item = { id: uid(), dishId: dish.id, picked: pickedNames, cooked: false };
      if (target.type === 'today') n.today.items.push(item);
      else n.week[target.day].push(item);
      if (target.type === 'today') rebuildAuto(n);
    });
    if (ok) { closeModal(); toast('已加入' + (target.type === 'today' ? '今日菜单' : '周计划')); }
  };
}

/* 菜品编辑/新增弹窗 */
function openEditModal(dishId) {
  const isNew = !dishId;
  const dish = dishId ? JSON.parse(JSON.stringify(state.dishes.find((d) => d.id === dishId)))
    : { id: uid(), name: '', category: activeCat, emoji: '🍽️', durationMin: 20, ingredients: [{ name: '', qty: 1, unit: '个' }] };
  const cats = [...new Set([...CAT_ORDER, ...state.dishes.map((d) => d.category)])];
  const ingRows = () => dish.ingredients.map((ing, i) => `
    <div class="ing-edit-row" data-i="${i}">
      <input placeholder="食材" value="${ing.name}" data-f="name">
      <input placeholder="量" style="max-width:64px" value="${ing.qty ?? ''}" data-f="qty">
      <input placeholder="单位" style="max-width:70px" value="${ing.unit || ''}" data-f="unit">
      <button data-del="${i}">✕</button>
    </div>`).join('');
  openModal(`
    <div class="modal-head"><h2>${isNew ? '新增菜品' : '编辑菜品'}</h2><button class="x" onclick="closeModal()">✕</button></div>
    <div class="field"><label>菜名</label><input id="f-name" value="${dish.name}" placeholder="例如：红烧肉"></div>
    <div class="field"><label>图标 Emoji</label><input id="f-emoji" value="${dish.emoji}"></div>
    <div class="field"><label>分类</label>
      <select id="f-cat">${cats.map((c) => `<option ${c === dish.category ? 'selected' : ''}>${c}</option>`).join('')}</select>
    </div>
    <div class="field"><label>烹饪时长（分钟）</label><input id="f-dur" type="number" value="${dish.durationMin}"></div>
    <div class="field"><label>食材</label><div id="ing-box">${ingRows()}</div>
      <button class="btn ghost small" id="add-ing" style="margin-top:6px">＋ 加一项食材</button>
    </div>
    <div class="btn-row">
      ${isNew ? '' : '<button class="btn ghost" id="del-dish" style="color:var(--red)">删除这道菜</button>'}
      <button class="btn pink" id="save-dish">保存</button>
    </div>`);
  const syncRows = () => {
    $('#ing-box').querySelectorAll('.ing-edit-row').forEach((row) => {
      const i = Number(row.dataset.i);
      row.querySelectorAll('input').forEach((inp) => {
        inp.oninput = () => {
          const f = inp.dataset.f;
          if (f === 'qty') dish.ingredients[i].qty = inp.value === '' ? null : Number(inp.value);
          else dish.ingredients[i][f] = inp.value;
        };
      });
      row.querySelector('[data-del]').onclick = () => { dish.ingredients.splice(i, 1); $('#ing-box').innerHTML = ingRows(); syncRows(); };
    });
  };
  syncRows();
  $('#add-ing').onclick = () => { dish.ingredients.push({ name: '', qty: 1, unit: '个' }); $('#ing-box').innerHTML = ingRows(); syncRows(); };
  $('#save-dish').onclick = async () => {
    dish.name = $('#f-name').value.trim();
    dish.emoji = $('#f-emoji').value.trim() || '🍽️';
    dish.category = $('#f-cat').value;
    dish.durationMin = Number($('#f-dur').value) || 0;
    dish.ingredients = dish.ingredients.filter((ing) => ing.name);
    if (!dish.name) return toast('请填写菜名');
    const ok = await commit((n) => {
      const idx = n.dishes.findIndex((d) => d.id === dish.id);
      if (idx >= 0) n.dishes[idx] = dish; else n.dishes.push(dish);
      rebuildAuto(n);
    });
    if (ok) { closeModal(); toast('已保存'); }
  };
  if (!isNew) $('#del-dish').onclick = async () => {
    const ok = await commit((n) => {
      n.dishes = n.dishes.filter((d) => d.id !== dish.id);
      n.today.items = n.today.items.filter((it) => it.dishId !== dish.id);
      WEEK_DAYS.forEach(([k]) => { n.week[k] = n.week[k].filter((it) => it.dishId !== dish.id); });
      rebuildAuto(n);
    });
    if (ok) { closeModal(); toast('已删除'); }
  };
}

/* ============ 渲染 ============ */
function render() {
  if (!state) return;
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  $('#view').className = tab === 'shopping' ? 'has-bg' : '';
  const todayBadge = $('#badge-today'), shopBadge = $('#badge-shop');
  todayBadge.style.display = state.today.items.length ? 'block' : 'none';
  todayBadge.textContent = state.today.items.length;
  const unBought = state.shopping.filter((s) => !s.bought).length;
  shopBadge.style.display = unBought ? 'block' : 'none';
  shopBadge.textContent = unBought;
  ({ recipes: renderRecipes, today: renderToday, shopping: renderShopping, week: renderWeek }[tab])();
}

function renderRecipes() {
  const cats = [...new Set([...CAT_ORDER, ...state.dishes.map((d) => d.category)])];
  if (!cats.includes(activeCat)) activeCat = cats[0];
  const countInCat = (c) => state.today.items.filter((it) => {
    const d = state.dishes.find((x) => x.id === it.dishId); return d && d.category === c;
  }).length;
  const list = state.dishes.filter((d) => d.category === activeCat);
  $('#view').innerHTML = `
    <div class="recipe-layout">
      <div class="cat-col">
        ${cats.map((c) => `
          <button class="cat-btn ${c === activeCat ? 'active' : ''}" data-cat="${c}">
            <span class="ico">${CAT_ICON[c] || '🍽️'}</span>${c}
            ${countInCat(c) ? '<i class="dot">' + countInCat(c) + '</i>' : ''}
          </button>`).join('')}
      </div>
      <div class="dish-col">
        <button class="btn ghost small" id="new-dish" style="margin-bottom:2px">＋ 新增一道菜</button>
        ${list.length ? list.map((d) => {
          const added = state.today.items.some((it) => it.dishId === d.id);
          const sub = d.external ? '外食 · 不计入采购清单' : `${d.ingredients.length} 种食材 · ${d.durationMin ? d.durationMin + ' 分钟' : '时长未知'}`;
          return `
          <div class="dish-item ${added ? 'added' : ''} ${d.external ? 'external' : ''}">
            ${thumbHtml(d, 'dish-thumb')}
            <div class="dish-meta">
              <h3>${d.name}</h3>
              <p>${sub}</p>
            </div>
            <div class="dish-actions">
              <button class="round-btn ${added ? 'done' : ''}" data-add="${d.id}">${added ? '✓' : '＋'}</button>
              <button class="edit-btn" data-edit="${d.id}">✏️</button>
            </div>
          </div>`;
        }).join('') : '<p class="empty-tip"><span class="big">🍽️</span>这个分类还没有菜，点下面新增</p>'}
      </div>
    </div>`;
  document.querySelectorAll('.cat-btn').forEach((b) => b.onclick = () => { activeCat = b.dataset.cat; render(); });
  $('#new-dish').onclick = () => openEditModal(null);
  document.querySelectorAll('[data-add]').forEach((b) => b.onclick = () => {
    const d = state.dishes.find((x) => x.id === b.dataset.add);
    openDishModal(d, { type: 'today' });
  });
  document.querySelectorAll('[data-edit]').forEach((b) => b.onclick = () => openEditModal(b.dataset.edit));
}

function renderToday() {
  const now = new Date();
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
  const clock = () => {
    const el = $('#clock');
    if (el) el.textContent = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  };
  $('#view').innerHTML = `
    <div class="date-bar">
      <span class="d">${todayStr()} ${week}</span>
      <span class="t" id="clock"></span>
    </div>
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div><div class="card-title">今日菜单</div><div class="card-sub">共 ${state.today.items.length} 道菜</div></div>
        <button class="btn ghost small" id="clear-today">清空</button>
      </div>
    </div>
    ${state.today.items.length ? state.today.items.map((it) => {
      const d = state.dishes.find((x) => x.id === it.dishId);
      if (!d) return '';
      return `
      <div class="card menu-line ${it.cooked ? 'cooked' : ''}">
        <button class="circle ${it.cooked ? 'checked' : ''}" data-cook="${it.id}">${it.cooked ? '✓' : ''}</button>
        ${thumbHtml(d, 'dish-thumb')}
        <div class="dish-meta"><h3>${d.name}</h3><p>${d.external ? '外食' : it.picked.length + ' 种食材'}</p></div>
        <button class="trash" data-rm="${it.id}">🗑️</button>
      </div>`;
    }).join('') : '<p class="empty-tip"><span class="big">🍱</span>今天还没点菜，去菜谱页看看吧</p>'}
    <div class="btn-row">
      <button class="btn pink" id="go-recipes">继续点菜</button>
      <button class="btn ghost" id="go-shop">查看采购清单</button>
    </div>`;
  clock(); setInterval(clock, 1000);
  $('#go-recipes').onclick = () => { tab = 'recipes'; render(); };
  $('#go-shop').onclick = () => { tab = 'shopping'; render(); };
  $('#clear-today').onclick = async () => commit((n) => { n.today.items = []; rebuildAuto(n); });
  document.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () =>
    commit((n) => { n.today.items = n.today.items.filter((x) => x.id !== b.dataset.rm); rebuildAuto(n); }));
  document.querySelectorAll('[data-cook]').forEach((b) => b.onclick = async () =>
    commit((n) => { const it = n.today.items.find((x) => x.id === b.dataset.cook); it.cooked = !it.cooked; }));
}

function renderShopping() {
  const total = state.shopping.length;
  const bought = state.shopping.filter((s) => s.bought).length;
  $('#view').innerHTML = `
    <div class="card">
      <div class="shop-head">
        <div><div class="card-title">采购清单</div><div class="card-sub">已购 ${bought} / ${total}</div></div>
        <div class="shop-actions">
          <button id="reset-check">重置勾选</button>
          <button class="danger" id="clear-shop">一键清除</button>
        </div>
      </div>
    </div>
    <div class="add-row">
      <input id="manual-name" placeholder="加点要买的…">
      <button class="btn small" id="manual-add">添加</button>
    </div>
    ${total ? state.shopping.map((s) => {
      const from = Object.keys(s.sources).join('、');
      return `
      <div class="shop-item ${s.bought ? 'bought' : ''}">
        <button class="circle ${s.bought ? 'checked' : ''}" data-buy="${s.id}">${s.bought ? '✓' : ''}</button>
        <div class="info">
          <div class="name">${s.name}</div>
          ${from ? '<div class="from">来自：' + from + '</div>' : ''}
        </div>
        <span class="qty">${s.qty ? s.qty + (s.unit || '') : (s.unit || '适量')}</span>
        ${s.manual ? `<button class="trash" data-delshop="${s.id}">🗑️</button>` : ''}
      </div>`;
    }).join('') : '<p class="empty-tip"><span class="big">🛒</span>清单是空的，点菜后会自动生成</p>'}`;
  const addManual = async () => {
    const name = $('#manual-name').value.trim();
    if (!name) return;
    await commit((n) => mergeManual(n, name, 0, '适量', ''));
  };
  $('#manual-add').onclick = addManual;
  $('#manual-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') addManual(); });
  $('#reset-check').onclick = async () => commit((n) => n.shopping.forEach((s) => (s.bought = false)));
  $('#clear-shop').onclick = async () => commit((n) => n.shopping = n.shopping.filter((s) => !s.manual));
  document.querySelectorAll('[data-buy]').forEach((b) => b.onclick = async () =>
    commit((n) => { const s = n.shopping.find((x) => x.id === b.dataset.buy); s.bought = !s.bought; }));
  document.querySelectorAll('[data-delshop]').forEach((b) => b.onclick = async () =>
    commit((n) => n.shopping = n.shopping.filter((x) => x.id !== b.dataset.delshop)));
}

function renderWeek() {
  const total = WEEK_DAYS.reduce((a, [k]) => a + state.week[k].length, 0);
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-title">本周计划</div>
      <div class="card-sub">共安排 ${total} 道菜 · 点每天「+ 加菜」安排</div>
      <div class="week-actions">
        <button class="pill-btn" id="gen-week">生成采购清单</button>
        <button class="pill-btn" id="clear-week">清空</button>
        <button class="pill-btn" id="backup-data">备份数据</button>
        <button class="pill-btn" id="restore-data">恢复备份</button>
        <input type="file" id="restore-file" accept="application/json" hidden />
      </div>
    </div>
    ${WEEK_DAYS.map(([k, label]) => {
      const items = state.week[k];
      return `
      <div class="card">
        <div class="week-day">
          <h3>${label} <span style="color:var(--muted);font-weight:400;font-size:13px">${items.length} 道</span></h3>
          <button class="pill-btn" data-weekadd="${k}">+ 加菜</button>
        </div>
        ${items.length ? `<div class="week-tags">${items.map((it) => {
          const d = state.dishes.find((x) => x.id === it.dishId);
          return d ? `<span class="week-tag">${d.emoji} ${d.name}<span class="x" data-weekrm="${k}|${it.id}">✕</span></span>` : '';
        }).join('')}</div>` : '<p class="card-sub" style="margin-top:8px">还没安排，点「+ 加菜」</p>'}
      </div>`;
    }).join('')}`;
  $('#clear-week').onclick = async () => commit((n) => WEEK_DAYS.forEach(([k]) => n.week[k] = []));
  $('#backup-data').onclick = () => { window.location.href = '/api/export'; };
  $('#restore-data').onclick = () => $('#restore-file').click();
  $('#restore-file').onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const text = await file.text();
    const res = await fetch('/api/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text });
    if (res.ok) { toast('备份已恢复'); await loadState(); render(); }
    else toast('恢复失败，文件可能不匹配');
    e.target.value = '';
  };
  $('#gen-week').onclick = async () => {
    const ok = await commit((n) => {
      WEEK_DAYS.forEach(([k, label]) => n.week[k].forEach((it) => {
        const d = n.dishes.find((x) => x.id === it.dishId);
        if (!d || d.external) return;
        d.ingredients.filter((ing) => it.picked.includes(ing.name)).forEach((ing) =>
          mergeManual(n, ing.name, ing.qty, ing.unit, label + '·' + d.name));
      }));
    });
    if (ok) { tab = 'shopping'; render(); toast('整周食材已加入采购清单'); }
  };
  document.querySelectorAll('[data-weekadd]').forEach((b) => {
    b.onclick = () => {
      activeCat = '肉菜';
      tab = 'week';
      openWeekPick(b.dataset.weekadd);
    };
  });
  document.querySelectorAll('[data-weekrm]').forEach((b) => b.onclick = async () => {
    const [day, id] = b.dataset.weekrm.split('|');
    await commit((n) => n.week[day] = n.week[day].filter((x) => x.id !== id));
  });
}
function openWeekPick(day) {
  // 复用菜谱选择：弹出简易菜品列表
  const cats = [...new Set([...CAT_ORDER, ...state.dishes.map((d) => d.category)])];
  openModal(`
    <div class="modal-head"><h2>给${WEEK_DAYS.find((w) => w[0] === day)[1]}加菜</h2><button class="x" onclick="closeModal()">✕</button></div>
    <div id="week-pick">${state.dishes.map((d) => `
      <div class="ing-line" data-pickdish="${d.id}">
        ${thumbHtml(d, 'dish-thumb', 'width:42px;height:42px;font-size:22px')}
        <span class="nm">${d.name}</span><span class="qq">${d.category}</span>
      </div>`).join('')}</div>`);
  document.querySelectorAll('[data-pickdish]').forEach((line) => line.onclick = () => {
    const d = state.dishes.find((x) => x.id === line.dataset.pickdish);
    openDishModal(d, { type: 'week', day });
  });
}

/* ============ 启动 ============ */
document.querySelectorAll('.tab').forEach((b) => b.onclick = () => { tab = b.dataset.tab; render(); });
$('#fab').onclick = async () => {
  const res = await fetch('/api/state');
  state = await res.json();
  render();
  toast('已同步最新菜单');
};
(async function init() {
  await loadState();
  render();
  connectWS();
})();

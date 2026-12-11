'use strict';
const app = document.querySelector('#app');
const notice = document.createElement('p');
notice.className = 'connection';
notice.setAttribute('role', 'status');
app.before(notice);
const storage = (() => { try { sessionStorage.setItem('word-meet-test', '1'); sessionStorage.removeItem('word-meet-test'); return sessionStorage; } catch { return null; } })();
let token = storage && storage.getItem('word-meet-token');
if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (storage) storage.setItem('word-meet-token', token);
}
let room = null, seconds = 0, theme = '', draft = '', busy = false, offset = 0;
let polling = null, fetching = false, generation = 0;
const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const terminal = value => ['success', 'timeout', 'limit'].includes(value.status);

function message(text, error = false) { notice.textContent = text; notice.classList.toggle('error', error); }
async function api(path, data) {
  const response = await fetch('/api' + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    signal: AbortSignal.timeout(10000), cache: 'no-store'
  });
  const result = await response.json();
  if (!response.ok) { const error = new Error(result.error || '连接失败，请稍后重试'); error.status = response.status; throw error; }
  return result;
}
function applyRoom(next) {
  offset = next.serverTime - Date.now();
  if (room && room.code === next.code && room.revision >= next.revision) { tick(); return; }
  if (!room || room.code !== next.code || room.round !== next.round) draft = '';
  room = next;
  const url = new URL(location.href); url.search = ''; url.searchParams.set('room', room.code);
  history.replaceState(null, '', url.pathname + url.search);
  if (storage) storage.setItem('word-meet-room', room.code);
  render();
}
function schedule() {
  clearTimeout(polling);
  if (room && !terminal(room) && !document.hidden) polling = setTimeout(sync, 1200);
}
async function sync() {
  if (!room || fetching) return;
  const code = room.code, current = generation;
  fetching = true;
  try {
    const next = await api('/rooms/' + code);
    if (current === generation && room && room.code === code) { applyRoom(next); message('已连接 · 进度自动同步'); }
  } catch (error) {
    if (current === generation) message(error.status === 404 ? error.message : '连接暂时中断，正在重试；已提交的词不会丢失。', true);
    if (error.status === 404) clearTimeout(polling);
  } finally { fetching = false; if (current === generation) schedule(); }
}
async function action(work) {
  if (busy) return;
  busy = true;
  app.querySelectorAll('button[type="submit"], button[data-mutation]').forEach(button => button.disabled = true);
  try { await work(); message('已连接 · 进度自动同步'); }
  catch (error) { message(error.message || '连接失败，请重试', true); if (room) sync(); }
  finally { busy = false; render(); schedule(); }
}
function goHome() {
  generation++; clearTimeout(polling); room = null; draft = '';
  if (storage) storage.removeItem('word-meet-room');
  history.replaceState(null, '', location.pathname);
  message(''); render();
}
function trail() {
  return room.history.length ? `<div class="history"><h2>你们走过的路</h2>${room.history.map(row => `<div class="row"><em>${String(row.round).padStart(2, '0')}</em><span>${esc(row.words[0])}</span><em>···</em><span>${esc(row.words[1])}</span></div>`).join('')}</div>` : '';
}
function render() {
  const focused = document.activeElement && document.activeElement.id;
  const wordInput = document.querySelector('#word');
  const selection = wordInput ? wordInput.selectionStart : null;
  if (!room) {
    app.innerHTML = `<div class="art"><span class="bubble">海浪</span><span class="dots">···</span><span class="bubble">晚风</span></div>
      <section><h2>开启一场默契实验</h2><form id="create"><label for="theme">开局主题 · 可留空，自由联想</label>
      <input id="theme" maxlength="20" value="${esc(theme)}" placeholder="例如：夏天、旅行、小时候">
      <label>每轮倒计时</label><div class="options">${[0, 30, 60].map(s => `<button type="button" data-seconds="${s}" class="${s === seconds ? 'selected' : ''}">${s ? s + ' 秒' : '不限时'}</button>`).join('')}</div>
      <button class="primary" type="submit" ${busy ? 'disabled' : ''}>创建双人房间 ↗</button></form>
      <div class="divider">已有朋友在等你？</div><form id="join" class="join"><input id="code" aria-label="六位房间码" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="输入 6 位房间码" required><button type="submit" ${busy ? 'disabled' : ''}>加入</button></form></section>
      <p class="note">各写一个词 → 一起揭晓 → 沿着两个词继续联想<br>直到你们写出同一个词，就相遇了。</p>
      <p class="badge">无需注册 · 双人在线 · 房间保留 24 小时<br>刷新页面可回到当前房间。房间在服务重启后失效。</p>`;
    document.querySelector('#theme').oninput = e => theme = e.target.value;
    app.querySelectorAll('[data-seconds]').forEach(button => button.onclick = () => {
      seconds = Number(button.dataset.seconds);
      app.querySelectorAll('[data-seconds]').forEach(b => b.classList.toggle('selected', Number(b.dataset.seconds) === seconds));
    });
    document.querySelector('#create').onsubmit = e => { e.preventDefault(); action(async () => applyRoom(await api('/rooms', { theme, seconds }))); };
    document.querySelector('#join').onsubmit = e => { e.preventDefault(); const code = document.querySelector('#code').value.trim(); join(code); };
    return;
  }
  const last = room.history.at(-1);
  const clues = last ? `<div class="clues"><span>${esc(last.words[0])}</span><span class="dots">＋</span><span>${esc(last.words[1])}</span></div>` : `<p>${room.theme ? '围绕「' + esc(room.theme) + '」写下一个词' : '写下脑海里浮现的任意一个词'}</p>`;
  const line = `<div class="roomline"><span>房间 ${room.code} · 玩家 ${room.seat}</span><span>${room.players} / 2 人 · ${room.seconds ? room.seconds + ' 秒' : '不计时'}</span></div>`;
  let content;
  if (room.status === 'waiting') {
    content = `<section><div class="eyebrow">ONE MORE THOUGHT</div><h2>等一个同频的人</h2><p>${room.theme ? '开局主题：' + esc(room.theme) : '不设主题，让想象自由发生。'}</p><button id="invite" class="primary">分享邀请链接 ↗</button><button id="copy" class="text">复制链接</button><input class="inviteurl" id="inviteurl" aria-label="邀请链接" readonly value="${esc(inviteURL())}"><p class="note">把链接发给好友，他打开后就能加入。<br>也可以在首页输入房间码 ${room.code}。</p></section>`;
  } else if (room.status === 'playing') {
    content = `<section><div class="eyebrow">ROUND ${room.round} <span id="clock"></span></div><h2>${room.round === 1 ? '你的第一个念头是？' : '这两个词，让你想到什么？'}</h2>${clues}
      <form id="submit"><input id="word" aria-label="你的联想词" autocomplete="off" maxlength="40" value="${esc(draft)}" placeholder="在这里，放下你的词" ${room.submitted ? 'disabled' : ''}>
      <button type="submit" class="primary" ${room.submitted || busy ? 'disabled' : ''}>${room.submitted ? '已锁定，等待另一个念头…' : '锁定这个词'}</button></form>
      <p class="note">${room.submitted ? '你的词已安全提交，双方提交后统一揭晓。' : room.opponentSubmitted ? '对方已提交，轮到你了。' : '独立联想，输入过程彼此不可见。'}</p></section>`;
  } else if (room.status === 'revealed') {
    content = `<section><div class="eyebrow">ROUND ${room.round} · 一起揭晓</div><h2>两个念头，还在靠近。</h2>${clues}<p>把这两个词当作新的线索，再想一个词。</p><button id="next" data-mutation class="primary" ${room.ready || busy ? 'disabled' : ''}>${room.ready ? '你已准备好，等待对方…' : '准备好了，继续联想 →'}</button><p class="note">${room.opponentReady ? '对方已准备好。' : '双方准备好后开始下一轮，倒计时重新计算。'}</p></section>`;
  } else {
    content = `<section class="center"><div class="eyebrow">${room.status === 'success' ? 'WE MET' : 'UNTIL NEXT TIME'}</div><h2>${room.status === 'success' ? '原来，你也想到了。' : room.status === 'limit' ? '走了很远，下次再相遇。' : '时间到了，下次再相遇。'}</h2>${room.status === 'success' ? `<div class="match">${esc(room.match)}</div><p>经过 ${room.history.length} 轮，你们的念头终于相遇。</p>` : '<p>已保留双方完成的联想轨迹。</p>'}<button class="primary" id="card">生成相遇轨迹卡片 ↓</button><button class="text" id="again">再开一局</button></section>`;
  }
  app.innerHTML = line + content + trail() + '<button id="home" class="text">返回首页</button>';
  document.querySelector('#home').onclick = goHome;
  if (room.status === 'waiting') {
    document.querySelector('#invite').onclick = shareInvite;
    document.querySelector('#copy').onclick = copyInvite;
  }
  if (room.status === 'playing') {
    document.querySelector('#word').oninput = e => draft = e.target.value;
    document.querySelector('#submit').onsubmit = e => {
      e.preventDefault();
      if (room.submitted) return;
      if (!draft.trim() || Array.from(draft.trim()).length > 20) return message('请输入 1 至 20 个字的词语', true);
      const code = room.code, round = room.round, word = draft;
      action(async () => applyRoom(await api('/rooms/' + code + '/submit', { round, word })));
    };
  }
  if (room.status === 'revealed') document.querySelector('#next').onclick = () => action(async () => applyRoom(await api('/rooms/' + room.code + '/next', { round: room.round })));
  if (terminal(room)) {
    document.querySelector('#again').onclick = goHome;
    document.querySelector('#card').onclick = makeCard;
  }
  tick();
  const currentInput = document.querySelector('#word');
  if (focused === 'word' && currentInput && !currentInput.disabled) { currentInput.focus(); if (selection !== null) currentInput.setSelectionRange(selection, selection); }
}
function inviteURL() { return location.origin + location.pathname + '?room=' + room.code; }
async function shareInvite() {
  if (navigator.share) {
    try { await navigator.share({ title: '同词相遇', text: '来看看，我们几轮能想到一起。', url: inviteURL() }); return; }
    catch (error) { if (error.name === 'AbortError') return; }
  }
  copyInvite();
}
async function copyInvite() {
  try { await navigator.clipboard.writeText(inviteURL()); message('邀请链接已复制，发给好友即可加入。'); }
  catch { const input = document.querySelector('#inviteurl'); input.focus(); input.select(); message('请长按或手动复制选中的邀请链接。'); }
}
function tick() {
  const clock = document.querySelector('#clock');
  if (clock && room && room.seconds) clock.textContent = '· 剩余 ' + Math.max(0, Math.ceil((room.deadline - Date.now() - offset) / 1000)) + ' 秒';
}
async function join(code) {
  if (!/^\d{6}$/.test(code)) return message('请输入 6 位房间码', true);
  await action(async () => applyRoom(await api('/rooms/' + code + '/join', {})));
}
function short(value) { const chars = Array.from(value); return chars.length > 9 ? chars.slice(0, 8).join('') + '…' : value; }
function makeCard() {
  const canvas = document.createElement('canvas'); canvas.width = 800; canvas.height = 420 + room.history.length * 70;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f6f3eb'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#345845'; ctx.font = 'bold 46px sans-serif'; ctx.fillText('同词相遇。', 50, 85);
  ctx.font = '21px sans-serif'; ctx.fillText(room.status === 'success' ? `经过 ${room.history.length} 轮，我们想到了一起。` : '两个念头，下次再相遇。', 50, 140);
  room.history.forEach((row, i) => {
    const y = 210 + i * 70;
    ctx.fillStyle = '#8b9689'; ctx.font = '17px sans-serif'; ctx.fillText(String(row.round).padStart(2, '0'), 50, y);
    ctx.fillStyle = '#345845'; ctx.font = '24px sans-serif'; ctx.fillText(short(row.words[0]), 110, y); ctx.fillText('···', 385, y); ctx.fillText(short(row.words[1]), 450, y);
  });
  ctx.font = '28px sans-serif'; ctx.fillText(room.status === 'success' ? '相遇在「' + short(room.match) + '」' : '每一次联想，都让我们更近一点。', 50, canvas.height - 110);
  ctx.fillStyle = '#8b9689'; ctx.font = '17px sans-serif'; ctx.fillText('WORD MEET · 两个念头，一次相遇。', 50, canvas.height - 50);
  const imageURL = canvas.toDataURL();
  const dialog = document.createElement('dialog'); dialog.className = 'carddialog';
  const image = new Image(); image.src = imageURL; image.alt = '你们的完整联想轨迹';
  const download = document.createElement('a'); download.href = imageURL; download.download = '同词相遇-轨迹.png'; download.textContent = '下载图片（手机也可长按保存）';
  const close = document.createElement('button'); close.textContent = '关闭'; close.onclick = () => dialog.close();
  dialog.append(image, download, close); document.body.append(dialog); dialog.onclose = () => dialog.remove(); dialog.showModal();
}
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTimeout(polling); else sync(); });
window.addEventListener('online', sync);
setInterval(tick, 250);
render();
const initialCode = new URLSearchParams(location.search).get('room') || (storage && storage.getItem('word-meet-room'));
if (initialCode) join(initialCode);

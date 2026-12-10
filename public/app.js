const api = async (path, options={}) => {
  const res = await fetch(path, { ...options, headers: { 'Content-Type':'application/json', ...(options.headers||{}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || 'Request failed'), { status: res.status, body });
  return body;
};

const app = document.querySelector('#app');
let me = null, workspaces = [], boardId = null, snapshot = null, socket = null, reconnectTimer = null, presence = [];
const queueKey = 'workloom.offline.queue';

const queue = () => JSON.parse(localStorage.getItem(queueKey) || '[]');
const saveQueue = q => localStorage.setItem(queueKey, JSON.stringify(q));
const enqueue = (path, options) => { const q=queue(); q.push({path,options}); saveQueue(q); renderStatus(); };

async function runQueued() {
  if (!navigator.onLine) return;
  const q=queue();
  while(q.length) {
    try { await api(q[0].path,q[0].options); q.shift(); saveQueue(q); }
    catch(e) { if(e.status >= 400 && e.status < 500) { q.shift(); saveQueue(q); } break; }
  }
  if(boardId) await loadBoard();
}

async function request(path, options) {
  if (!navigator.onLine) { enqueue(path, options); return { queued:true }; }
  try { return await api(path,options); }
  catch(e) {
    if (!navigator.onLine || e.status === 0 || e instanceof TypeError) {
      enqueue(path,options);
      return { queued:true };
    }
    throw e;
  }
}

function renderStatus() {
  const el=document.querySelector('#connection-status');
  if(!el)return;
  const q=queue().length;
  el.textContent = navigator.onLine ? (q ? `Online · ${q} queued` : 'Online') : `Offline · ${q} queued`;
  el.className=`status ${navigator.onLine?'online':'offline'}`;
}

async function init() {
  try { me=await api('/api/auth/me'); }
  catch { return renderAuth(); }
  workspaces=await api('/api/workspaces');
  if(workspaces[0] && !boardId) await openWorkspace(workspaces[0].id);
  window.addEventListener('online',()=>{renderStatus();runQueued();connectSocket();});
  window.addEventListener('offline',()=>renderStatus());
}

function shell(content) {
  app.innerHTML=`<div class="shell"><header class="topbar"><div class="brand">workloom</div><div id="connection-status" class="status"></div><button id="logout">Log out</button></header><div class="workspace"><aside class="sidebar"><h3>Workspaces</h3>${workspaces.map(w=>`<button class="nav-item" data-workspace="${w.id}">${escapeHtml(w.name)} · ${w.role}</button>`).join('')}<button class="nav-item" id="new-workspace">+ Workspace</button><h3>Boards</h3><div id="board-list"></div></aside><main class="main">${content}</main></div></div>`;
  document.querySelector('#logout').onclick=async()=>{await api('/api/auth/logout',{method:'POST'});location.reload();};
  document.querySelectorAll('[data-workspace]').forEach(b=>b.onclick=()=>openWorkspace(b.dataset.workspace));
  document.querySelector('#new-workspace').onclick=async()=>{const name=prompt('Workspace name');if(name){await api('/api/workspaces',{method:'POST',body:JSON.stringify({name})});workspaces=await api('/api/workspaces');init();}};
  renderStatus();
}

function renderAuth() {
  app.innerHTML=`<div class="auth"><h1>workloom</h1><input id="email" type="email" placeholder="Email"><input id="name" placeholder="Name (signup)"><input id="password" type="password" placeholder="Password"><button class="primary" id="login">Log in</button><button id="signup">Create account</button></div>`;
  const submit=async signup=>{try{const body={email:email.value,password:password.value,...(signup?{name:name.value}:{})};await api(signup?'/api/auth/signup':'/api/auth/login',{method:'POST',body:JSON.stringify(body)});location.reload();}catch(e){alert(e.message)}};
  document.querySelector('#login').onclick=()=>submit(false);
  document.querySelector('#signup').onclick=()=>submit(true);
}

async function openWorkspace(workspaceId) {
  const boards=await api(`/api/workspaces/${workspaceId}/boards`);
  workspaces=workspaces.map(w=>w.id===workspaceId?w:w);
  shell(`<div class="toolbar"><input id="board-name" placeholder="Board name"><button class="primary" id="create-board">Create board</button></div><div id="board-content">Select a board</div>`);
  const list=document.querySelector('#board-list');
  list.innerHTML=boards.map(b=>`<button class="nav-item" data-board="${b.id}">${escapeHtml(b.name)}</button>`).join('');
  list.querySelectorAll('[data-board]').forEach(b=>b.onclick=()=>openBoard(b.dataset.board));
  document.querySelector('#create-board').onclick=async()=>{const name=document.querySelector('#board-name').value.trim();if(!name)return;const b=await api(`/api/workspaces/${workspaceId}/boards`,{method:'POST',body:JSON.stringify({name})});openWorkspace(workspaceId).then(()=>openBoard(b.id));};
}

async function openBoard(id) {
  boardId=id;
  await loadBoard();
  connectSocket();
}

async function loadBoard() {
  try {
    snapshot=await api(`/api/boards/${boardId}`);
    renderBoard();
  } catch(e) { if(!navigator.onLine) renderStatus(); else throw e; }
}

function escapeHtml(v='') {
  return String(v)
    .replaceAll('&','&amp;')
    .replaceAll('<','&lt;')
    .replaceAll('>','&gt;')
    .replaceAll('"','&quot;')
    .replaceAll("'",'&#39;');
}

function renderBoard() {
  if(!snapshot)return;
  document.querySelector('#board-content').innerHTML=`<div class="toolbar"><strong>${escapeHtml(snapshot.board.name)}</strong><button id="add-list">+ List</button></div><div id="presence" class="presence"></div><div class="board">${snapshot.lists.map(l=>`
    <section class="list" data-list="${l.id}">
      <div class="list-header"><span>${escapeHtml(l.name)}</span><button data-delete-list="${l.id}">×</button></div>
      ${l.cards.map(c=>`<article class="card" draggable="true" data-card="${c.id}"><input class="card-title" value="${escapeHtml(c.title)}" data-card-title="${c.id}"><div class="card-meta">${c.checklist.done}/${c.checklist.total} checklist · ${c.commentCount} comments</div></article>`).join('')}
      <button data-add-card="${l.id}">+ Card</button>
    </section>`).join('')}</div>`;
  document.querySelector('#add-list').onclick=async()=>{const name=prompt('List name');if(name){await request(`/api/boards/${boardId}/lists`,{method:'POST',body:JSON.stringify({name})});await loadBoard();}};
  document.querySelectorAll('[data-delete-list]').forEach(b=>b.onclick=()=>{if(confirm('Delete list?'))request(`/api/lists/${b.dataset.deleteList}`,{method:'DELETE'}).then(loadBoard)});
  document.querySelectorAll('[data-add-card]').forEach(b=>b.onclick=async()=>{const title=prompt('Card title');if(title){await request(`/api/lists/${b.dataset.addCard}/cards`,{method:'POST',body:JSON.stringify({title})});await loadBoard();}});
  document.querySelectorAll('[data-card-title]').forEach(i=>i.onchange=async()=>{const id=i.dataset.cardTitle;const card=snapshot.lists.flatMap(l=>l.cards).find(c=>c.id===id);try{const r=await request(`/api/cards/${id}`,{method:'PATCH',body:JSON.stringify({baseRev:card.rev,title:i.value})});if(r.conflicts?.length)alert(`Conflict: ${r.conflicts.map(c=>c.field).join(', ')} changed on the server. Reloading latest value.`);await loadBoard();}catch(e){alert(e.message)}});
  renderPresence();
}

function renderPresence() {
  const el=document.querySelector('#presence'); if(!el)return;
  el.innerHTML=presence.map(p=>`<span class="avatar" title="${escapeHtml(p.name)}${p.editingCardId?' editing':''}">${escapeHtml(p.name).slice(0,2).toUpperCase()}</span>`).join('');
}

function connectSocket() {
  if(!boardId)return;
  if(socket && socket.readyState < 2) socket.close();
  const protocol=location.protocol==='https:'?'wss':'ws';
  socket=new WebSocket(`${protocol}://${location.host}/ws`);
  socket.onopen=()=>socket.send(JSON.stringify({t:'subscribe',boardId}));
  socket.onmessage=e=>{
    const m=JSON.parse(e.data);
    if(m.t==='subscribed'){snapshot && loadBoard();}
    if(m.t==='presence'){presence=m.users;renderPresence();}
    if(m.t==='event'){loadBoard();}
  };
  socket.onclose=()=>{clearTimeout(reconnectTimer);reconnectTimer=setTimeout(connectSocket,1500);};
  socket.onerror=()=>socket.close();
}

init();

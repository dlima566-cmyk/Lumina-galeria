/* Lumina Galeria 2.2.0 — app offline, sem CDN. Layout estilo Google Fotos
   (tema escuro): busca em pílula no topo, Memórias, navegação inferior
   (Fotos / Coleções / Pesquisa / Biblioteca).
   Fontes de mídia, nesta ordem:
   1) Plugin nativo LuminaMedia (MediaStore do Android) quando presente;
   2) Arquivos importados pelo seletor do sistema, persistidos em IndexedDB;
   3) Nada de fotos de demonstração: sem mídia, mostra o estado vazio. */
'use strict';
/* Versão do app — fonte única para o rodapé e o diagnóstico.
   Manter igual à "version" do package.json a cada release. */
const APP_VERSION = '2.7.3';
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const grid = $('#grid'), albumsEl = $('#albums'), countEl = $('#count'), hintEl = $('#sourceHint');
const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const LuminaMedia = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LuminaMedia) || null;
const SharePlugin = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share) || null;
/* Plugin App do Capacitor (@capacitor/app): botão voltar, resume e sair.
   Sem ele, o VOLTAR do Android fecha o app direto. Com cache para não
   registrar o plugin várias vezes. Retorna null quando indisponível
   (ex.: navegador) — nada que dependa dele pode quebrar o app. */
let _appPlugin = null, _appPluginTried = false;
function getAppPlugin(){
  if(_appPluginTried) return _appPlugin;
  _appPluginTried = true;
  try{
    if(window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App){ _appPlugin = window.Capacitor.Plugins.App; return _appPlugin; }
    if(window.Capacitor && window.Capacitor.registerPlugin){ _appPlugin = window.Capacitor.registerPlugin('App'); return _appPlugin; }
  }catch(e){}
  return null;
}

let items = [];            // {id,name,type,mime,size,date,width,height,duration,album,source,uri,path,blobUrl}
let favs = new Set(JSON.parse(localStorage.getItem('lumina:favs') || '[]'));
let albums = JSON.parse(localStorage.getItem('lumina:albums') || '[]'); // {id,name,itemIds:[]}
// Lixeira: itens excluídos ficam 30 dias, podendo ser restaurados.
// {id,name,type,mime,size,date,width,height,duration,album,source,uri,path,deletedAt}
let trash = JSON.parse(localStorage.getItem('lumina:trash') || '[]');
const TRASH_DAYS = 30;
function saveTrash(){ localStorage.setItem('lumina:trash', JSON.stringify(trash, (k,v)=> k==='blobUrl' ? undefined : v)); }
function trashHas(it){ return trash.some(t=>t.id===it.id || (it.uri && t.uri && t.uri===it.uri)); }
// Ocultos: ids fora da grade, sem apagar nada (volta pelo filtro "Ocultos").
let hidden = new Set(JSON.parse(localStorage.getItem('lumina:hidden') || '[]'));
function saveHidden(){ localStorage.setItem('lumina:hidden', JSON.stringify([...hidden])); }
let filter = 'all', albumFilter = 'all', query = '', sortKey = 'date-desc';
let originFilter = 'all'; // 2.6.0: '' | camera | whatsapp | prints | downloads
let selecting = false, selected = new Set();
/* Aba atual da navegação inferior: 'fotos' | 'colecoes' | 'pesquisa' | 'biblioteca'. */
let currentTab = 'fotos';
/* Chave da última montagem das Memórias: só reconstrói quando muda a
   quantidade de itens (evita perder a rolagem da fileira a cada render). */
let viewerIndex = -1, zoom = 1, panX = 0, panY = 0, rot = 0, lastTap = 0, slideTimer = null;
let viewerList = null, viewerFromTrash = false; // visualizador aberto da Lixeira: navega só nela e volta para ela
function currentList(){ return viewerList || visibleItems(); }
// Estado do acesso automático à galeria do sistema:
let permState = 'unknown';   // 'granted' | 'limited' | 'denied' | 'unknown'
let loadingMedia = false, mediaScanned = false, scanning = false, lastScanAt = 0;
// Diagnóstico do último scan — exibido no app quando volta 0 itens, para
// sabermos o que aconteceu no aparelho sem adivinhar.
let lastScan = {total:0, images:0, videos:0, files:0, fallbackUsed:false, errors:[], pluginFound:false};
let lastScanError = '';
/* Último erro ao tentar compartilhar — exibido no rodapé e no diagnóstico,
   para o usuário mandar print com o motivo real em vez de "indisponível". */
let lastShareError = '';
function shareErrMsg(e){
  if(!e) return 'erro desconhecido';
  if(typeof e === 'string') return e;
  return String(e.message || e.error || e.code || e);
}
/* Rodapé da grade: versão do app (para confirmar por print qual APK está
   instalado) e, quando houver, o último erro de compartilhamento. */
function updateFooter(){
  const f = $('#appVersion'); if(!f) return;
  f.textContent = 'Lumina Galeria v' + APP_VERSION + (lastShareError ? ' • Compartilhar: ' + lastShareError : '');
}
/* Texto da pílula de busca do topo: a busca atual, ou o placeholder. */
function updateSearchPill(){
  const p = $('#searchPill'); if(!p) return;
  p.textContent = query ? '🔍 ' + query : '🔍 Pesquisar no Lumina';
}
/* Contagem de resultados ao vivo na aba Pesquisa. */
function updateSearchCount(list){
  const el = $('#searchCount'); if(!el) return;
  if(query){
    const n = (list || visibleItems()).length;
    el.textContent = n + ' resultado(s) para "' + query + '". Toque em Fotos para ver a grade.';
  } else {
    el.textContent = 'Busque por nome, data ou álbum — ou use um atalho abaixo.';
  }
}
/* ---------- Abertura instantânea: índice em cache (2.4.0) ----------
   Os metadados da última varredura ficam salvos no aparelho. Ao abrir, a
   grade aparece na hora com esse índice enquanto o scan novo roda em
   segundo plano e reconcilia (o scan substitui a lista do sistema).
   Só metadados (nome, data, uri) — nenhuma foto sai do aparelho. */
const INDEX_KEY = 'lumina:index';
const INDEX_MAX = 4000;
let indexSaveTimer = null;
function loadCachedIndex(){
  try{
    const raw = localStorage.getItem(INDEX_KEY);
    if(!raw) return 0;
    const list = JSON.parse(raw);
    if(!Array.isArray(list)) return 0;
    let n = 0;
    for(const m of list){
      if(!m || !m.id || !m.uri) continue;
      if(trash.some(t=>t.id===m.id || t.uri===m.uri)) continue;
      if(items.some(x=>x.id===m.id)) continue;
      items.push({id:m.id,name:m.name||'Mídia',type:m.type==='video'?'video':'image',mime:m.mime||'',size:Number(m.size)||0,date:Number(m.date)||0,width:Number(m.width)||0,height:Number(m.height)||0,duration:Number(m.duration)||0,album:m.album||'Câmera',source:'mediastore',uri:m.uri,path:m.path||'',lat:Number(m.lat)||0,lng:Number(m.lng)||0});
      n++;
    }
    return n;
  }catch(e){ return 0; }
}
function saveCachedIndex(){
  clearTimeout(indexSaveTimer);
  indexSaveTimer = setTimeout(()=>{
    try{
      const list = items.filter(x=>x.source==='mediastore')
        .slice().sort((a,b)=>b.date-a.date).slice(0, INDEX_MAX)
        .map(x=>({id:x.id,name:x.name,type:x.type,mime:x.mime,size:x.size,date:x.date,width:x.width,height:x.height,duration:x.duration,album:x.album,uri:x.uri,path:x.path||'',lat:x.lat||0,lng:x.lng||0}));
      localStorage.setItem(INDEX_KEY, JSON.stringify(list));
    }catch(e){ /* sem espaço: o cache é opcional, o scan continua valendo */ }
  }, 600);
}
/* Filtro da grade (chips Todos/Fotos/Vídeos/Favoritos): fonte única —
   muda a variável e marca o chip ativo. 'hidden' não tem chip (vem da
   Biblioteca); nesse caso nenhum chip fica ativo. */
function setFilter(f){
  filter = f;
  $$('.filter-chip[data-filter]').forEach(c=>c.classList.toggle('active', c.dataset.filter === f));
}
/* Assinatura do que a grade mostra: voltar para a aba Fotos sem nada ter
   mudado não reconstrói a grade (mais rápido e mantém a rolagem). */
let lastGridSignature = '';
function gridSignature(){
  return [items.length, filter, albumFilter, originFilter, query, sortKey, favs.size, hidden.size,
    trash.length, selecting ? selected.size : -1,
    window.LuminaVault ? LuminaVault.count() : 0].join('|');
}
/* ---------- Navegação inferior (estilo Google Fotos) ---------- */
const tabScroll = {};
/* Pílula da navegação inferior que desliza entre as abas (2.5.1):
   um elemento absoluto atrás do ícone ativo, movido só com transform. */
function moveNavPill(){
  const nav = $('#bottomNav'); if(!nav) return;
  let pill = $('#navPill');
  if(!pill){ pill = document.createElement('span'); pill.id = 'navPill'; pill.setAttribute('aria-hidden','true'); nav.prepend(pill); document.body.classList.add('has-nav-pill'); }
  const act = nav.querySelector('.nav-item.active'); if(!act || !act.offsetWidth) return;
  const x = act.offsetLeft + (act.offsetWidth - 64) / 2;
  pill.style.transform = 'translateX(' + x + 'px)';
  pill.style.opacity = '1';
}
function switchTab(name, opts){
  opts = opts || {};
  tabScroll[currentTab] = window.scrollY || 0;
  currentTab = name;
  $$('.tab').forEach(t=>t.classList.toggle('active', t.id === 'tab-' + name));
  $$('.nav-item').forEach(b=>b.classList.toggle('active', b.dataset.tab === name));
  moveNavPill();
  if(name === 'colecoes') renderCollections();
  if(name === 'biblioteca') renderLibrary();
  if(name === 'editar') renderEditTab();
  updateScrubberVisibility();
  if(name === 'pesquisa' && opts.focus){ const s = $('#search'); if(s) setTimeout(()=>s.focus(), 50); }
  if(name === 'fotos' && (gridSignature() !== lastGridSignature || !renderedIds.length)) render();
  window.scrollTo(0, tabScroll[name] || 0);
}
/* Atalho da aba Pesquisa: aplica o filtro/busca e mostra o resultado na grade. */
function applySearchChip(el){
  const f = el.dataset.filter, q = el.dataset.query || '';
  if(f) setFilter(f);
  query = q; const s = $('#search'); if(s) s.value = q;
  pageTarget = PAGE_SIZE; render(); switchTab('fotos');
}
/* Memórias: carrossel removido da tela inicial na 2.4.0 (pedido do
   David — ocupava espaço sem fazer diferença). renderMemories vira
   no-op para os pontos de chamada continuarem válidos. */
function renderMemories(){}
/* ---------- Coleções (aba) ----------
   Cartões de álbum: pastas do sistema (capa = foto mais recente, nome e
   quantidade) + álbuns do usuário + cartão "Novo álbum". Tocar num álbum
   filtra a grade da aba Fotos por ele e volta para a aba Fotos. */
function renderCollections(){
  const el = $('#collectionsGrid'); if(!el) return;
  const visItems = window.LuminaVault ? items.filter(x=>!LuminaVault.isVaulted(x.id)) : items;
  const sysAlbums = [...new Set(visItems.map(x=>x.album || 'Outros'))].sort();
  let html = '';
  for(const a of sysAlbums){
    const list = visItems.filter(x=>(x.album || 'Outros') === a);
    const cover = list.slice().sort((x, y)=>y.date - x.date)[0];
    html += `<button class="collection-card" data-album="sys:${esc(a)}"><span class="cover" data-cover="${cover ? cover.id : ''}">${cover ? '' : '📁'}</span><span class="c-info"><strong>${esc(a)}</strong><small>${list.length} ${list.length === 1 ? 'item' : 'itens'}</small></span></button>`;
  }
  for(const al of albums){
    const list = visItems.filter(x=>al.itemIds.includes(x.id));
    const cover = list.slice().sort((x, y)=>y.date - x.date)[0];
    html += `<button class="collection-card" data-album="${esc(al.id)}"><span class="cover" data-cover="${cover ? cover.id : ''}">${cover ? '' : '📁'}</span><span class="c-info"><strong>📁 ${esc(al.name)}</strong><small>${al.itemIds.length} ${al.itemIds.length === 1 ? 'item' : 'itens'}</small></span></button>`;
  }
  html += `<button class="collection-card new" id="btnNewAlbumCard"><span class="cover new-cover">＋</span><span class="c-info"><strong>Novo álbum</strong><small>Criar um álbum</small></span></button>`;
  el.innerHTML = html;
  el.querySelectorAll('.collection-card[data-album]').forEach(c=>c.onclick=()=>{ albumFilter = c.dataset.album; pageTarget = PAGE_SIZE; render(); switchTab('fotos'); });
  const nb = $('#btnNewAlbumCard'); if(nb) nb.onclick = ()=>{ $('#albumModal').classList.add('open'); const n = $('#albumName'); if(n) n.focus(); };
  // Capas: preenche com a miniatura do item mais recente de cada álbum.
  el.querySelectorAll('.cover[data-cover]').forEach(cv=>{
    const id = cv.dataset.cover; if(!id) return;
    const it = visItems.find(x=>x.id === id); if(!it) return;
    thumbFor(it).then(src=>{
      if(!src) return;
      const img = document.createElement('img'); img.alt = '';
      img.onload = ()=>img.classList.add('loaded');
      img.src = src; cv.appendChild(img);
      if(img.complete) img.classList.add('loaded');
    });
  });
}
/* ---------- Biblioteca (aba) ----------
   Lixeira (com a quantidade, abre o modal), Ocultos e Favoritos (aplicam o
   filtro e vão para Fotos) e Sobre o Lumina, com a versão do app. */
/* Subtítulo da linha "Mapa" na Biblioteca: quantas fotos têm localização. */
function mapLibrarySub(){
  try{
    if(window.LuminaMap && typeof window.LuminaMap.countLocated === 'function'){
      var n = window.LuminaMap.countLocated();
      if(n > 0) return n + (n === 1 ? ' foto com localização' : ' fotos com localização');
    }
  }catch(e){}
  return 'Suas fotos no mapa';
}
function renderLibrary(){
  const el = $('#libraryList'); if(!el) return;
  el.innerHTML = '';
  const rows = [
    {ico:'🗑', title:'Lixeira', sub: trash.length ? trash.length + ' item(ns) — excluídos de vez após 30 dias' : 'Vazia', act:()=>openTrash()},
    {ico:'🔒', title:'Cofre', sub: window.LuminaVault ? (LuminaVault.count() ? LuminaVault.count() + ' item(ns) no Cofre' : 'Nenhum item no Cofre') : 'Cofre indisponível', act:()=>{ if(window.LuminaVault) LuminaVault.openVault(); else toast('Cofre indisponível.'); }},
    {ico:'🖼️', title:'Fotos duplicadas', sub:'Encontre e apague cópias repetidas', act:()=>{ if(window.LuminaDuplicates) window.LuminaDuplicates.openDuplicates(); }},
    {ico:'🧹', title:'Liberar espaço', sub: window.LuminaFreeSpace ? (window.LuminaFreeSpace.liberatableSummary() || 'Capturas antigas, vídeos grandes e Lixeira') : 'Capturas antigas, vídeos grandes e Lixeira', act:()=>{ if(window.LuminaFreeSpace) window.LuminaFreeSpace.openFreeSpace(); }},
    {ico:'🙈', title:'Ocultos', sub: hidden.size ? hidden.size + ' item(ns) oculto(s)' : 'Nenhum item oculto', act:()=>{ setFilter('hidden'); pageTarget = PAGE_SIZE; render(); switchTab('fotos'); }},
    {ico:'⭐', title:'Favoritos', sub: favs.size ? favs.size + ' favorito(s)' : 'Nenhum favorito', act:()=>{ setFilter('fav'); pageTarget = PAGE_SIZE; render(); switchTab('fotos'); }},
    {ico:'🗺️', title:'Mapa', sub: mapLibrarySub(), act:()=>{ if(window.LuminaMap) window.LuminaMap.openMap(); }},
    {ico:'ℹ️', title:'Sobre o Lumina', sub:'Lumina Galeria v' + APP_VERSION, act:()=>toast('Lumina Galeria v' + APP_VERSION)},
  ];
  for(const r of rows){
    const b = document.createElement('button'); b.className = 'lib-row';
    b.innerHTML = `<span class="lib-ico">${r.ico}</span><span class="lib-info"><strong>${esc(r.title)}</strong><small>${esc(r.sub)}</small></span><span class="lib-arrow">›</span>`;
    b.onclick = r.act; el.appendChild(b);
  }
}
const thumbCache = new Map();
const blobUrls = new Map();
/* ---------- Desempenho (2.1.3) ----------
   A grade não monta milhares de tiles de uma vez: renderiza em páginas
   de ~80 e carrega mais ao rolar (rolagem infinita). O scan é progressivo:
   os ~200 mais recentes primeiro, o resto em lotes em segundo plano, sem
   reconstruir a grade. Miniaturas da grade são menores (240px, JPEG 65) e
   carregam com no máximo 6 em paralelo. */
const PAGE_SIZE = 80;
const FIRST_BATCH_LIMIT = 200;
const BG_BATCH_LIMIT = 400;
const THUMB_WIDTH = 240;
const THUMB_QUALITY = 65;
const MAX_THUMB_CONCURRENCY = 6;
const MAX_THUMB_CACHE = 400;
let renderedIds = [];       // ids dos tiles já montados no DOM, em ordem
let pageTarget = PAGE_SIZE; // quantos tiles o usuário já pediu (rolagem)
let gridCascadeDone = false; // cascata/fade da grade: só na primeira pintura (2.5.2)
let lastGroupLabel = '';
let scanToken = 0;          // invalida lotes em segundo plano de scans antigos
let backgroundScanning = false;
let sentinelEl = null;

function toast(msg){ const t=document.createElement('div'); t.className='toast'; t.textContent=msg; $('#toasts').appendChild(t); setTimeout(()=>{ t.classList.add('out'); setTimeout(()=>t.remove(), 240); }, 3600); }
function saveFavs(){ localStorage.setItem('lumina:favs', JSON.stringify([...favs])); }
function saveAlbums(){ localStorage.setItem('lumina:albums', JSON.stringify(albums)); }
function fmtSize(b){ if(!b && b!==0) return '—'; if(b<1024) return b+' B'; if(b<1048576) return (b/1024).toFixed(1)+' KB'; if(b<1073741824) return (b/1048576).toFixed(1)+' MB'; return (b/1073741824).toFixed(2)+' GB'; }
function fmtDate(ms){ if(!ms) return '—'; return new Date(ms).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}); }
function fmtDur(s){ if(!s && s!==0) return ''; s=Math.round(s); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
/* Rótulo de data para agrupar a grade por dia: Hoje / Ontem /
   "sábado, 19 de dezembro" (ano atual) / "19 de dezembro de 2025". */
function dateLabel(ms){
  const d=new Date(ms||Date.now()), now=new Date();
  const start=x=>{ const t=new Date(x); t.setHours(0,0,0,0); return t.getTime(); };
  const diff=Math.round((start(now)-start(d))/86400000);
  if(diff===0) return 'Hoje';
  if(diff===1) return 'Ontem';
  const opts = d.getFullYear()===now.getFullYear()
    ? {weekday:'long',day:'numeric',month:'long'}
    : {day:'numeric',month:'long',year:'numeric'};
  const s=d.toLocaleDateString('pt-BR',opts);
  return s.charAt(0).toUpperCase()+s.slice(1);
}
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
/* ---------- Cor de destaque (2.5.0) ----------
   Presets no menu ⋮ da tela inicial; aplica na variável CSS --accent
   (chips, pílula da navegação, scrubber, sliders) e salva no aparelho.
   O padrão continua o azul #A8C7FA do tema escuro. */
const ACCENTS = [
  {id:'azul',    label:'Azul',    value:'#A8C7FA'},
  {id:'verde',   label:'Verde',   value:'#81C995'},
  {id:'roxo',    label:'Roxo',    value:'#C58AF9'},
  {id:'rosa',    label:'Rosa',    value:'#F28BB4'},
  {id:'laranja', label:'Laranja', value:'#FDBA74'},
  {id:'amarelo', label:'Amarelo', value:'#FDE047'},
  {id:'vermelho',label:'Vermelho',value:'#F28B82'},
];
let accentId = localStorage.getItem('lumina:accent') || 'azul';
function applyAccent(id){
  const a = ACCENTS.find(x=>x.id===id) || ACCENTS[0];
  accentId = a.id;
  try{
    document.documentElement.style.setProperty('--accent', a.value);
    document.documentElement.style.setProperty('--accent2', a.value);
    localStorage.setItem('lumina:accent', a.id);
  }catch(e){}
  $$('.accent-dot').forEach(d=>d.classList.toggle('active', d.dataset.accent === a.id));
}
function renderAccentDots(){
  const el = $('#accentDots'); if(!el) return;
  el.innerHTML = '';
  for(const a of ACCENTS){
    const b = document.createElement('button');
    b.className = 'accent-dot' + (a.id===accentId ? ' active' : '');
    b.dataset.accent = a.id; b.title = a.label;
    b.setAttribute('aria-label', 'Cor de destaque ' + a.label);
    b.style.background = a.value;
    b.onclick = ()=>{ applyAccent(a.id); toast('Cor de destaque: ' + a.label + '.'); };
    el.appendChild(b);
  }
}
/* ---------- Busca por mês/ano em pt-BR (2.5.0) ----------
   "dezembro", "2025", "dezembro de 2025", "dezembro 2025", "12/2025"
   casam com a DATA da mídia, junto da busca por nome/álbum de sempre.
   Sem acento e sem diferenciar maiúsculas. */
function normText(s){
  return String(s==null?'':s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').trim();
}
const MONTH_NAMES = ['janeiro','fevereiro','marco','abril','maio','junho','julho','agosto','setembro','outubro','novembro','dezembro'];
function parseDateQuery(q){
  const s = normText(q);
  if(!s) return null;
  let m = s.match(/^(\d{1,2})\/(\d{4})$/);
  if(m){ const mo = Number(m[1]); if(mo>=1 && mo<=12) return {month: mo-1, year: Number(m[2])}; return null; }
  m = s.match(/^(\d{4})$/);
  if(m) return {month: null, year: Number(m[1])};
  for(let i=0;i<MONTH_NAMES.length;i++){
    const name = MONTH_NAMES[i];
    if(s === name) return {month: i, year: null};
    const mm = s.match(new RegExp('^' + name + '(?:\\s+de)?\\s+(\\d{4})$'));
    if(mm) return {month: i, year: Number(mm[1])};
  }
  return null;
}
function matchesQuery(it, q){
  const dq = parseDateQuery(q);
  if(dq){
    const d = new Date(it.date || 0);
    if(dq.month != null && d.getMonth() !== dq.month) return false;
    if(dq.year != null && d.getFullYear() !== dq.year) return false;
    return true;
  }
  const nq = normText(q);
  return normText(it.name).includes(nq) || fmtDate(it.date).toLowerCase().includes(q.toLowerCase()) || normText(it.album).includes(nq);
}

/* ---------- IndexedDB: arquivos importados ---------- */
let dbP = null;
function db(){ if(dbP) return dbP; dbP = new Promise((res, rej)=>{ const r=indexedDB.open('lumina-db',1); r.onupgradeneeded=()=>{ r.result.createObjectStore('media',{keyPath:'id'}); }; r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); }); return dbP; }
async function idbPut(rec){ const d=await db(); return new Promise((res,rej)=>{ const tx=d.transaction('media','readwrite'); tx.objectStore('media').put(rec); tx.oncomplete=res; tx.onerror=()=>rej(tx.error); }); }
async function idbAll(){ const d=await db(); return new Promise((res,rej)=>{ const q=d.transaction('media','readonly').objectStore('media').getAll(); q.onsuccess=()=>res(q.result||[]); q.onerror=()=>rej(q.error); }); }
async function idbDel(id){ const d=await db(); return new Promise((res,rej)=>{ const tx=d.transaction('media','readwrite'); tx.objectStore('media').delete(id); tx.oncomplete=res; tx.onerror=()=>rej(tx.error); }); }

/* ---------- MediaStore nativo ---------- */
/* Estado real da permissão (nunca assume concedida).
   Usa o método próprio getMediaPermissionState: o método checkPermissions
   da classe base do Capacitor devolve outro formato (mapa alias→estado) e
   não pode ser sobrescrito com segurança. Fallback interpreta esse formato. */
async function getPermState(){
  const plugin = LuminaMedia();
  if(!plugin) return {state:'unknown', granted:false, limited:false, denied:false};
  try{
    if(plugin.getMediaPermissionState){
      const r = await plugin.getMediaPermissionState();
      const state = r.state || (r.granted ? 'granted' : (r.limited ? 'limited' : 'denied'));
      return {state, granted:!!r.granted, limited:!!r.limited, denied:!!r.denied};
    }
    if(plugin.checkPermissions){
      const r = await plugin.checkPermissions();
      if(r && (r.state || r.granted !== undefined)){
        const state = r.state || (r.granted ? 'granted' : (r.limited ? 'limited' : 'denied'));
        return {state, granted:!!r.granted, limited:!!r.limited, denied:!!r.denied};
      }
      // Formato da base do Capacitor: {mediaImages:"granted", mediaVideo:"granted", ...}
      const vals = Object.values(r || {});
      const granted = vals.length > 0 && vals.every(v=>String(v).toLowerCase()==='granted');
      const denied = vals.some(v=>String(v).toLowerCase()==='denied');
      return {state: granted ? 'granted' : (denied ? 'denied' : 'unknown'), granted, limited:false, denied};
    }
  }catch(e){ console.error('Lumina: getPermState falhou', e); }
  return {state:'unknown', granted:false, limited:false, denied:false};
}
/* Pede a permissão de mídia: método próprio primeiro, padrão do Capacitor depois. */
async function requestMediaPerms(){
  const plugin = LuminaMedia();
  if(!plugin) return null;
  try{
    if(plugin.requestMediaPermissions) return await plugin.requestMediaPermissions();
    if(plugin.requestPermissions) return await plugin.requestPermissions();
  }catch(e){ console.error('Lumina: requestMediaPerms falhou', e); }
  return null;
}
/* Linha de diagnóstico visível no app (hint e estado vazio). */
function diagLine(){
  const errs = (lastScan.errors && lastScan.errors.length) ? lastScan.errors.join(' | ') : 'nenhum';
  return 'Permissão: ' + permState + ' • Plugin: ' + (lastScan.pluginFound ? 'ok' : 'ausente')
    + ' • Scan: ' + lastScan.total + ' itens'
    + (lastScan.fallbackUsed ? ' (fallback Files)' : '')
    + ' • Erro: ' + (lastScanError || errs)
    + ' • Versão: v' + APP_VERSION
    + (lastShareError ? ' • Compartilhar: ' + lastShareError : '');
}
function updatePermBanner(){
  const banner = $('#permBanner'); if(!banner) return;
  // Só aparece quando o acesso NÃO é total: o usuário precisa liberar tudo
  // para ver as fotos e vídeos automaticamente, sem selecionar nada.
  if(isNative() && (permState==='limited' || permState==='denied') && mediaScanned){
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }
}
async function openAppSettings(){
  const plugin = LuminaMedia();
  if(plugin && plugin.openSettings){ try{ await plugin.openSettings(); return; }catch(e){} }
  toast('Abra as configurações do app e permita o acesso a todas as fotos e vídeos.');
}
/* Lê o MediaStore em LOTES (limit/offset — o plugin aceita os dois).
   offset 0 SUBSTITUI a lista do sistema; lotes seguintes SOMAM só o que
   ainda não está na lista. Assim a grade sempre reflete o aparelho sem
   precisar re-ler tudo a cada lote. */
async function scanDeviceMedia(opts){
  opts = opts || {};
  const limit = opts.limit || 2000, offset = opts.offset || 0;
  const plugin = LuminaMedia();
  lastScan.pluginFound = !!plugin;
  if(!plugin || !plugin.listMedia){ lastScanError = 'plugin ausente'; return {ok:false, reason:'plugin ausente', total:0, hasMore:false, added:0}; }
  try{
    const r = await plugin.listMedia({limit, offset});
    const list = r.items || r.media || r || [];
    if(!Array.isArray(list)){ lastScanError = 'resposta inválida'; return {ok:false, reason:'resposta inválida', total:0, hasMore:false, added:0}; }
    if(offset===0){
      lastScanError = '';
      items = items.filter(x=>x.source!=='mediastore');
    }
    let added = 0;
    for(const m of list){
      const uri = m.uri || m.contentUri || '';
      const id = 'ms:' + (m.id || uri);
      // Itens na Lixeira não voltam para a grade no próximo scan.
      if(trash.some(t=>t.id===id || (uri && t.uri===uri))) continue;
      // Lotes em segundo plano re-leem a janela: não duplica o que já veio.
      if(items.some(x=>x.id===id)) continue;
      const type = (m.type || (String(m.mimeType||'').startsWith('video')?'video':'image'));
      items.push({id, name:m.name||m.displayName||('Mídia '+(added+1)), type, mime:m.mimeType||'', size:Number(m.size)||0, date:Number(m.dateTaken||m.dateAdded||m.dateModified||0)* (Number(m.dateTaken||0)>1e12?1:1000) || Date.now(), width:Number(m.width)||0, height:Number(m.height)||0, duration:Number(m.duration)||0, album:m.album||m.bucket||'Câmera', source:'mediastore', uri, path:m.path||'', lat:Number(m.lat)||0, lng:Number(m.lng)||0});
      added++;
    }
    // Diagnóstico com a contagem REAL do que está carregado (não do lote).
    const ms = items.filter(x=>x.source==='mediastore');
    lastScan.total = ms.length;
    lastScan.images = ms.filter(x=>x.type==='image').length;
    lastScan.videos = ms.filter(x=>x.type==='video').length;
    lastScan.files = Number(r.filesCount) || lastScan.files || 0;
    lastScan.fallbackUsed = lastScan.fallbackUsed || !!r.fallbackUsed;
    if(Array.isArray(r.errors)) lastScan.errors = [...new Set([...(lastScan.errors||[]), ...r.errors])];
    lastScan.pluginFound = true;
    return {ok:true, added, total:list.length, hasMore:!!r.hasMore};
  }catch(e){
    const reason = String(e && e.message || e);
    lastScanError = reason;
    console.error('Lumina: scanDeviceMedia falhou', e);
    return {ok:false, reason, total:0, hasMore:false, added:0};
  }
}
/* Texto do hint conforme o scan: durante os lotes em segundo plano avisa
   que os mais recentes já estão na tela e o resto está carregando. */
function updateScanHint(done){
  if(!mediaScanned) return;
  const msCount = items.filter(x=>x.source==='mediastore').length;
  if(msCount){
    if(done || !backgroundScanning){ hintEl.hidden = true; hintEl.textContent = ''; }
    else { hintEl.hidden = false; hintEl.textContent = 'Mostrando as mais recentes — carregando o restante em segundo plano…'; }
  } else {
    hintEl.hidden = false;
    hintEl.textContent = permState==='granted'
      ? 'Nenhuma foto ou vídeo encontrado no aparelho. (' + diagLine() + ')'
      : 'Mostrando só as mídias permitidas. Libere o acesso total para ver tudo automaticamente. (' + diagLine() + ')';
  }
}
/* Fluxo automático: verifica a permissão real, pede sozinho se preciso,
   mostra os ~200 mais recentes IMEDIATAMENTE e completa o resto em lotes
   em segundo plano, sem travar a tela nem reconstruir a grade. */
async function ensurePermissionsAndScan(){
  if(!isNative() || scanning) return;
  const token = ++scanToken;
  scanning = true; loadingMedia = true;
  if(!items.length){
    hintEl.hidden = false; hintEl.textContent = 'Carregando todas as fotos e vídeos do aparelho automaticamente…';
    render(); // skeleton só quando não há nada em cache para mostrar
  }
  // Com cache na tela, o scan roda em silêncio: nada de remontar a grade
  // no início (era uma das "atualizações" visíveis ao abrir, 2.5.2).
  try{
    let st = await getPermState();
    if(st.state !== 'granted'){
      // Pede automaticamente, sem o usuário ter que tocar em nada.
      await requestMediaPerms();
      st = await getPermState();
    }
    permState = st.state;
    updatePermBanner();
    let r = await scanDeviceMedia({limit: FIRST_BATCH_LIMIT, offset: 0});
    if(r.ok && r.total===0 && permState==='granted'){
      // MediaStore pode demorar a responder na primeira abertura: tenta de novo.
      await new Promise(res=>setTimeout(res, 1500));
      if(token !== scanToken) return;
      r = await scanDeviceMedia({limit: FIRST_BATCH_LIMIT, offset: 0});
    }
    lastScanAt = Date.now();
    mediaScanned = true;
    // Primeira leva na tela imediatamente — o usuário já pode rolar e abrir fotos.
    // Diff sobre o cache: scan idêntico não repinta nada (2.5.2).
    loadingMedia = false; scanning = false;
    updatePermBanner();
    renderDataUpdate();
    if(r.ok) saveCachedIndex();
    if(!r.ok){
      console.error('Lumina: scan falhou', r.reason, diagLine());
      hintEl.hidden = false;
      hintEl.textContent = 'Não foi possível ler a galeria do sistema ('+r.reason+'). ' + diagLine();
      toast('Não foi possível ler a galeria: ' + r.reason);
      return;
    }
    updateScanHint(false);
    // Resto em segundo plano, em lotes: não reconstrói a grade, só completa.
    if(r.hasMore){
      backgroundScanning = true;
      let offset = FIRST_BATCH_LIMIT;
      while(token === scanToken){
        const br = await scanDeviceMedia({limit: BG_BATCH_LIMIT, offset});
        if(!br.ok || token !== scanToken) break;
        onScanBatchAdded();
        if(!br.hasMore) break;
        offset += BG_BATCH_LIMIT;
        await new Promise(res=>setTimeout(res, 0)); // cede a vez para a UI
      }
      backgroundScanning = false;
      if(token === scanToken){ flushScanUiUpdate(); updateScanHint(true); renderDataUpdate(); saveCachedIndex(); }
    } else {
      updateScanHint(true);
    }
  } finally {
    scanning = false; loadingMedia = false; backgroundScanning = false;
    updatePermBanner();
  }
}
/* Lote em segundo plano chegou: atualiza contagem/álbuns e completa a grade
   até onde o usuário já rolou, SEM reconstruir os tiles que já estão na tela.
   Só reconstrói tudo se o começo da lista mudou (ex.: outra ordenação). */
let scanUiPending = false, scanUiRaf = null;
function onScanBatchAdded(){
  // Coalesce lotes próximos numa atualização só por quadro (2.5.2).
  if(scanUiPending) return;
  scanUiPending = true;
  const run = ()=>{ scanUiPending = false; scanUiRaf = null; applyScanBatchUi(); };
  if(window.requestAnimationFrame) scanUiRaf = requestAnimationFrame(run);
  else scanUiRaf = setTimeout(run, 16);
}
function flushScanUiUpdate(){
  if(!scanUiPending) return;
  if(scanUiRaf && window.cancelAnimationFrame) cancelAnimationFrame(scanUiRaf);
  scanUiPending = false; scanUiRaf = null;
  applyScanBatchUi();
}
function applyScanBatchUi(){
  const list = visibleItems();
  updateCounts(list);
  renderAlbums();
  const prefixOk = renderedIds.length===0 || renderedIds.every((id,i)=>list[i] && list[i].id===id);
  if(prefixOk){ appendPage(list); }
  else { renderDataUpdate(); }
  updateScanHint(false);
}
/* Re-escaneia quando o app volta ao primeiro plano (ex.: o usuário mudou
   a permissão nas Configurações ou tirou fotos novas). */
let resumeTimer = null;
function onAppResume(){
  if(!isNative() || document.hidden) return;
  if(Date.now() - lastScanAt < 3000) return; // evita varreduras em rajada
  clearTimeout(resumeTimer);
  resumeTimer = setTimeout(()=>{ ensurePermissionsAndScan(); }, 300);
}
/* ---------- Botão VOLTAR do Android (2.1.4) ----------
   Antes, um toque em VOLTAR fechava o app de surpresa. Agora ele volta
   para a tela anterior, um nível por vez, nesta ordem:
   menu ⋮ do visualizador -> visualizador -> modal aberto -> seleção ->
   busca/filtro/álbum -> grade principal. Só na grade principal, sem nada
   aberto, é preciso apertar VOLTAR duas vezes em até 2 segundos para sair
   — um toque só mostra o aviso e não fecha nada. Só age no app nativo; no
   navegador, o botão voltar do navegador continua funcionando normalmente. */
let lastBackAt = 0;
function handleBackButton(){
  // Menu ⋮ da tela inicial aberto: fecha só o menu.
  if(isHomeMenuOpen()){ closeHomeMenu(); return; }
  // Cortar vídeo aberto: fecha o corte antes de qualquer outra ação.
  if(isTrimOpen()){ if(!trimBusy) closeTrim(); return; }
  // Overlays das features v2.3.0 (editor, mapa, liberar espaço, duplicadas): fecham antes de qualquer outra ação.
  if(window.LuminaEditor && document.querySelector('.lum-ed-overlay')){
    // Na tela de corte (2.7.2), VOLTAR cancela só o corte e volta ao editor.
    if(window.LuminaEditor.handleBack && window.LuminaEditor.handleBack()) return;
    window.LuminaEditor.closeEditor(); return;
  }
  if(window.LuminaMap && window.LuminaMap.isOpen()){ window.LuminaMap.closeMap(); return; }
  if(window.LuminaFreeSpace && window.LuminaFreeSpace.isOpen()){ window.LuminaFreeSpace.closeFreeSpace(); return; }
  const dupEl = document.getElementById('dupScreen');
  if(window.LuminaDuplicates && dupEl && !dupEl.hidden){ window.LuminaDuplicates.closeDuplicates(); return; }
  // Menu ⋮ do visualizador aberto: fecha só o menu, o visualizador fica.
  if(isViewerMenuOpen()){ closeViewerMenu(); return; }
  // a. Visualizador aberto: fecha (para o slideshow e pausa o vídeo).
  const viewerEl = $('#viewer');
  if(viewerEl && viewerEl.classList.contains('open')){ closeViewer(); return; }
  // b. Cofre aberto: fecha pelo próprio closeVault (restaura a rolagem).
  const vaultModal = document.getElementById('vaultModal');
  if(vaultModal && vaultModal.classList.contains('open')){ if(window.LuminaVault) LuminaVault.closeVault(); else vaultModal.classList.remove('open'); return; }
  // b2. Algum modal aberto (detalhes, novo álbum, Lixeira): fecha o modal.
  const openModal = ['#detailsModal', '#albumModal', '#trashModal']
    .map(s=>$(s)).find(m=>m && m.classList.contains('open'));
  if(openModal){ openModal.classList.remove('open'); return; }
  // c. Modo de seleção ativo: cancela a seleção.
  if(selecting){ selecting = false; selected.clear(); render(); return; }
  // c2. Aba diferente de Fotos: volta para a aba Fotos.
  if(currentTab !== 'fotos'){ switchTab('fotos'); return; }
  // d. Busca com texto, filtro ou álbum: volta um nível por vez.
  if(query){
    query = ''; const s = $('#search'); if(s) s.value = '';
    pageTarget = PAGE_SIZE; render(); return;
  }
  if(filter !== 'all'){
    setFilter('all');
    pageTarget = PAGE_SIZE; render(); return;
  }
  if(albumFilter !== 'all'){ albumFilter = 'all'; pageTarget = PAGE_SIZE; render(); return; }
  // e. (coberto em d: Lixeira é modal, Ocultos é filtro, álbum é albumFilter)
  // f. Grade principal, sem nada aberto: duplo VOLTAR em 2s para sair.
  const now = Date.now();
  if(now - lastBackAt < 2000){
    lastBackAt = 0;
    try{
      const App = getAppPlugin();
      if(App && App.exitApp){ App.exitApp(); return; }
      if(App && App.minimizeApp){ App.minimizeApp(); return; }
    }catch(e){}
  } else {
    lastBackAt = now;
    toast('Pressione VOLTAR novamente para sair');
  }
}
function setupBackButton(){
  if(!isNative()) return; // no navegador, o voltar do navegador manda
  try{
    const App = getAppPlugin();
    if(App && App.addListener) App.addListener('backButton', ()=>{ handleBackButton(); });
  }catch(e){}
}
/* Miniatura da grade: JPEG pequeno (240px, qualidade 65) em base64.
   Mantido o base64 — o WebView do Capacitor não carrega content:// de
   forma confiável mesmo com a permissão concedida, e o base64 já era o
   caminho que funcionava. O ganho vem do tamanho menor e da fila: no
   máximo 6 miniaturas geradas ao mesmo tempo, em vez de uma rajada que
   trava a ponte com o nativo. O cache em memória é limitado (400). */
const thumbInflight = new Map();
let thumbRunning = 0;
const thumbWaiters = [];
function pumpThumbs(){
  while(thumbRunning < MAX_THUMB_CONCURRENCY && thumbWaiters.length){
    const job = thumbWaiters.shift();
    thumbRunning++;
    (async()=>{
      let src = '';
      try{
        const plugin = LuminaMedia();
        if(plugin && plugin.getThumbnail){
          const r = await plugin.getThumbnail({uri: job.item.uri, width: THUMB_WIDTH, quality: THUMB_QUALITY});
          if(r && r.base64){
            src = 'data:image/jpeg;base64,' + r.base64;
            if(thumbCache.size >= MAX_THUMB_CACHE) thumbCache.delete(thumbCache.keys().next().value);
            thumbCache.set(job.item.id, src);
          }
        }
      }catch(e){}
      if(!src) src = job.item.uri || '';
      thumbInflight.delete(job.item.id);
      thumbRunning--;
      job.resolve(src);
      pumpThumbs();
    })();
  }
}
function thumbFor(item){
  if(item.source==='mediastore'){
    if(thumbCache.has(item.id)) return Promise.resolve(thumbCache.get(item.id));
    if(thumbInflight.has(item.id)) return thumbInflight.get(item.id);
    const p = new Promise((resolve)=>{ thumbWaiters.push({item, resolve}); pumpThumbs(); });
    thumbInflight.set(item.id, p);
    return p;
  }
  if(item.source==='imported'){
    // Vídeo importado: gera a miniatura no JS (quadro do vídeo via canvas).
    // Foto importada: o próprio arquivo (blob) já é a miniatura.
    if(item.type==='video') return videoPoster(item);
    return Promise.resolve(item.blobUrl || '');
  }
  return Promise.resolve('');
}
/* Miniatura de vídeo importado: quadro de ~1s desenhado num canvas 240px.
   Fila própria com no máximo 2 decodificando ao mesmo tempo (decodificar
   vídeo é mais pesado que pedir a miniatura ao plugin). Se falhar, '' e o
   tile mantém o placeholder 🎬 + selo de duração. */
const posterCache = new Map();
let posterRunning = 0;
const posterWaiters = [];
function pumpPosters(){
  while(posterRunning < 2 && posterWaiters.length){
    const job = posterWaiters.shift();
    posterRunning++;
    (async()=>{
      let src = '';
      try{ src = await makeVideoPoster(job.item); }catch(e){}
      if(src){
        if(posterCache.size >= MAX_THUMB_CACHE) posterCache.delete(posterCache.keys().next().value);
        posterCache.set(job.item.id, src);
      }
      thumbInflight.delete(job.item.id);
      posterRunning--;
      job.resolve(src);
      pumpPosters();
    })();
  }
}
function videoPoster(item){
  if(posterCache.has(item.id)) return Promise.resolve(posterCache.get(item.id));
  if(thumbInflight.has(item.id)) return thumbInflight.get(item.id);
  const p = new Promise((resolve)=>{ posterWaiters.push({item, resolve}); pumpPosters(); });
  thumbInflight.set(item.id, p);
  return p;
}
function makeVideoPoster(item){
  return new Promise((resolve)=>{
    const url = item.blobUrl;
    if(!url){ resolve(''); return; }
    const v = document.createElement('video');
    v.preload = 'metadata'; v.muted = true; v.playsInline = true;
    let done = false;
    const finish = (s)=>{
      if(done) return; done = true;
      clearTimeout(timer);
      try{ v.pause(); }catch(e){}
      v.removeAttribute('src'); v.load();
      resolve(s || '');
    };
    const timer = setTimeout(()=>finish(''), 8000);
    v.onerror = ()=>finish('');
    v.onloadedmetadata = ()=>{
      try{
        const d = v.duration;
        v.currentTime = (isFinite(d) && d > 0) ? Math.min(1, d / 2) : 0;
      }catch(e){ finish(''); }
    };
    v.onseeked = ()=>{
      try{
        const w = THUMB_WIDTH, h = Math.max(1, Math.round(THUMB_WIDTH * (v.videoHeight || 240) / (v.videoWidth || 240)));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(v, 0, 0, w, h);
        finish(c.toDataURL('image/jpeg', THUMB_QUALITY / 100));
      }catch(e){ finish(''); }
    };
    v.src = url;
  });
}
async function fullSrc(item){
  if(item.type==='video' && item.blobUrl) return item.blobUrl;
  if(item.blobUrl) return item.blobUrl;
  if(item.source==='mediastore'){
    const plugin = LuminaMedia();
    if(plugin && plugin.getFile){
      try{ const r = await plugin.getFile({uri:item.uri}); const p = r.path || r.filePath || ''; if(p){ if(window.Capacitor && window.Capacitor.convertFileSrc) return window.Capacitor.convertFileSrc(p); return 'file://'+p; } }catch(e){}
    }
    return item.uri || '';
  }
  return '';
}

/* ---------- Importação via seletor ---------- */
async function importFiles(fileList){
  const files = Array.from(fileList||[]);
  if(!files.length) return;
  let n=0;
  for(const f of files){
    const isVideo = f.type.startsWith('video');
    const id = 'imp:'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,8);
    const url = URL.createObjectURL(f); blobUrls.set(id,url);
    const meta = {id, name:f.name, type:isVideo?'video':'image', mime:f.type, size:f.size, date:f.lastModified||Date.now(), width:0, height:0, duration:0, album:'Importados', source:'imported', uri:'', path:''};
    if(isVideo){ try{ meta.duration = await videoDuration(url); }catch(e){} }
    else { try{ const d = await imageSize(url); meta.width=d.w; meta.height=d.h; }catch(e){} }
    items.push({...meta, blobUrl:url});
    try{ await idbPut({...meta, blob:f}); }catch(e){ console.warn('IDB falhou', e); }
    n++;
  }
  toast(n+' arquivo(s) importado(s).');
  render();
}
function videoDuration(url){ return new Promise((res,rej)=>{ const v=document.createElement('video'); v.preload='metadata'; v.onloadedmetadata=()=>res(v.duration||0); v.onerror=()=>rej(new Error('video')); v.src=url; }); }
function imageSize(url){ return new Promise((res,rej)=>{ const im=new Image(); im.onload=()=>res({w:im.naturalWidth,h:im.naturalHeight}); im.onerror=()=>rej(new Error('img')); im.src=url; }); }
async function loadImported(){
  let added = 0;
  try{
    const recs = await idbAll();
    for(const r of recs){
      if(r.trashed) continue; // importado na Lixeira: não volta para a grade
      if(items.some(x=>x.id===r.id)) continue;
      const url = URL.createObjectURL(r.blob); blobUrls.set(r.id,url);
      items.push({id:r.id,name:r.name,type:r.type,mime:r.mime,size:r.size,date:r.date,width:r.width||0,height:r.height||0,duration:r.duration||0,album:r.album||'Importados',source:'imported',uri:'',path:'',blobUrl:url});
      added++;
    }
  }catch(e){ console.warn('Não foi possível carregar importados', e); }
  return added;
}

/* ---------- Filtragem / ordenação / render ---------- */
function visibleItems(){
  let list = items.slice();
  // Itens no Cofre não aparecem em lugar nenhum (grade, busca, visualizador).
  if(window.LuminaVault) list=list.filter(x=>!LuminaVault.isVaulted(x.id));
  // Ocultos ficam fora da grade; só aparecem com o filtro "Ocultos".
  if(filter==='hidden') list=list.filter(x=>hidden.has(x.id));
  else list=list.filter(x=>!hidden.has(x.id));
  if(filter==='image') list=list.filter(x=>x.type==='image');
  if(filter==='video') list=list.filter(x=>x.type==='video');
  if(filter==='fav') list=list.filter(x=>favs.has(x.id));
  if(originFilter!=='all') list=list.filter(x=>classifyOrigin(x)===originFilter);
  if(albumFilter!=='all'){
    if(albumFilter.startsWith('sys:')) list=list.filter(x=>x.album===albumFilter.slice(4));
    else { const al=albums.find(a=>a.id===albumFilter); list = al ? list.filter(x=>al.itemIds.includes(x.id)) : list; }
  }
  if(query){ list=list.filter(x=>matchesQuery(x, query)); }
  const s = {
    'date-desc':(a,b)=>b.date-a.date,'date-asc':(a,b)=>a.date-b.date,
    'name-asc':(a,b)=>(a.name||'').localeCompare(b.name||'','pt-BR'),'name-desc':(a,b)=>(b.name||'').localeCompare(a.name||'','pt-BR'),
    'size-desc':(a,b)=>b.size-a.size,'size-asc':(a,b)=>a.size-b.size
  }[sortKey] || ((a,b)=>b.date-a.date);
  return list.sort(s);
}
const io = new IntersectionObserver((entries)=>{
  for(const en of entries){
    if(!en.isIntersecting) continue;
    const el=en.target; io.unobserve(el);
    const item=items.find(x=>x.id===el.dataset.id); if(!item) return;
    thumbFor(item).then(src=>{
      if(!src) return;
      const holder=el.querySelector('.ph'); if(holder) holder.remove();
      if(el.querySelector('img')) return;
      // Vale para foto e vídeo: a miniatura chega como imagem nos dois casos
      // (quadro do vídeo via plugin, ou via canvas para vídeos importados).
      // O selo de duração/▶ continua no tile, por cima da miniatura.
      const img=document.createElement('img'); img.loading='lazy'; img.decoding='async'; img.alt=item.name;
      img.onload=()=>img.classList.add('loaded');
      img.src=src;
      if(img.complete) img.classList.add('loaded');
      img.onerror=()=>{ img.remove(); if(!el.querySelector('.ph')){ const ph=document.createElement('span'); ph.className='ph'; ph.textContent = item.type==='video'?'🎬':'🖼️'; el.prepend(ph); } };
      el.prepend(img);
    });
  }
},{rootMargin:'400px'});
/* Sentinela no fim da grade: ao chegar perto dela, carrega a próxima página. */
const sentinelIO = new IntersectionObserver((entries)=>{
  for(const en of entries){
    if(!en.isIntersecting) return;
    pageTarget += PAGE_SIZE;
    appendPage();
  }
},{rootMargin:'600px'});
function ensureSentinel(list){
  if(renderedIds.length >= list.length){ removeSentinel(); return; }
  if(!sentinelEl){
    sentinelEl = document.createElement('div');
    sentinelEl.className = 'sentinel';
    sentinelEl.setAttribute('aria-hidden','true');
    grid.appendChild(sentinelEl);
    sentinelIO.observe(sentinelEl);
  } else if(sentinelEl.parentNode !== grid){
    grid.appendChild(sentinelEl);
  }
}
function removeSentinel(){
  if(!sentinelEl) return;
  sentinelIO.unobserve(sentinelEl);
  sentinelEl.remove();
  sentinelEl = null;
}
function updateCounts(list){
  list = list || visibleItems();
  const contextual = filter !== 'all' || albumFilter !== 'all' || originFilter !== 'all' || !!query;
  countEl.textContent = contextual
    ? list.length + (list.length===1?' item':' itens')
    : '';
}
function renderAlbums(){
  // A fileira de álbuns saiu da tela inicial (os álbuns vivem na aba
  // Coleções). Aqui só aparece, quando um álbum está selecionado, um chip
  // com o nome dele e um ✕ para voltar a ver tudo.
  if(albumFilter === 'all'){ albumsEl.innerHTML = ''; albumsEl.hidden = true; return; }
  let name = albumFilter;
  if(albumFilter.startsWith('sys:')) name = albumFilter.slice(4);
  else { const al = albums.find(a=>a.id===albumFilter); if(al) name = al.name; }
  albumsEl.hidden = false;
  albumsEl.innerHTML = `<button class="chip active album-chip" id="btnClearAlbum">📁 ${esc(name)} <span aria-hidden="true">✕</span></button>`;
  const b = $('#btnClearAlbum');
  if(b) b.onclick = ()=>{ albumFilter = 'all'; pageTarget = PAGE_SIZE; render(); };
}

/* ---------- Filtros por origem (2.6.0) ----------
   Classifica pelo caminho/pasta (path do MediaStore), pelo álbum
   (bucket) e, por último, pelo nome do arquivo. Combina com os chips
   Todos/Fotos/Vídeos/Favoritos: é um filtro a mais, não substitui. */
const ORIGINS = [
  {id:'camera', label:'📷 Câmera'},
  {id:'whatsapp', label:'💬 WhatsApp'},
  {id:'prints', label:'🖼️ Prints'},
  {id:'downloads', label:'⬇️ Downloads'}
];
function classifyOrigin(it){
  const text = ((it.path||'') + '/' + (it.album||'') + '/' + (it.name||'')).toLowerCase();
  if(text.includes('whatsapp')) return 'whatsapp';
  if(/screenshot|screen shot|captura de tela|prints?\//.test(text) || (it.album||'').toLowerCase()==='screenshots') return 'prints';
  if(/(^|\/)downloads?(\/|$)/.test(text)) return 'downloads';
  if(/dcim\/camera/.test(text) || /^(câmera|camera)$/i.test(it.album||'') ||
     /^(img_|vid_|pxl_|dsc_|dscn)/i.test(it.name||'')) return 'camera';
  return 'outros';
}
function renderOriginChips(){
  const el = $('#originChips'); if(!el) return;
  const counts = {};
  for(const it of items){
    if(window.LuminaVault && LuminaVault.isVaulted(it.id)) continue;
    if(hidden.has(it.id)) continue;
    const o = classifyOrigin(it);
    counts[o] = (counts[o]||0) + 1;
  }
  el.innerHTML = '';
  let any = false;
  for(const o of ORIGINS){
    const n = counts[o.id] || 0;
    if(!n && originFilter !== o.id) continue; // só origens que têm itens
    any = true;
    const b = document.createElement('button');
    b.className = 'filter-chip origin-chip' + (originFilter===o.id ? ' active' : '');
    b.dataset.origin = o.id;
    b.textContent = o.label + ' · ' + n;
    b.setAttribute('aria-pressed', originFilter===o.id ? 'true' : 'false');
    b.onclick = ()=>{
      originFilter = (originFilter===o.id) ? 'all' : o.id; // tocar de novo limpa
      pageTarget = PAGE_SIZE; render();
    };
    el.appendChild(b);
  }
  el.hidden = !any;
}

/* ---------- Espiar sem abrir + selecionar arrastando (2.6.0) ----------
   Um gesto só, sem conflito:
   - Segurar o dedo (~380ms) num item mostra a PRÉVIA grande por cima
     (foto ou vídeo tocando). Soltou sem arrastar: a prévia fecha e
     nada mais acontece (não abre o visualizador, não seleciona).
   - Arrastar ENQUANTO segura: a prévia fecha e entra em seleção,
     marcando os itens por onde o dedo passa. Voltar arrastando por
     cima de um item já marcado neste arrasto desmarca ele de novo.
     Soltar mantém o modo seleção (barra de ações aparece).
   - Já em modo seleção: arrastar marca/desmarca direto, sem prévia;
     toque simples continua alternando item a item.
   - Rolar a grade (mover o dedo antes de segurar) nunca dispara
     prévia nem seleção. Perto das bordas, o arrasto de seleção rola
     a grade sozinho (auto-scroll). */
let peekEl = null, peekItemId = null;
function ensurePeek(){
  if(peekEl) return peekEl;
  peekEl = document.createElement('div');
  peekEl.id = 'peekOverlay'; peekEl.hidden = true;
  peekEl.setAttribute('aria-hidden','true');
  peekEl.innerHTML = '<div class="peek-card"><div class="peek-media"></div><div class="peek-name"></div><div class="peek-hint">Arraste para selecionar · solte para fechar</div></div>';
  document.body.appendChild(peekEl);
  return peekEl;
}
function showPeek(it){
  const el = ensurePeek();
  peekItemId = it.id;
  el.querySelector('.peek-name').textContent = it.name || '';
  const media = el.querySelector('.peek-media');
  media.innerHTML = '';
  el.hidden = false;
  requestAnimationFrame(()=>el.classList.add('show'));
  if(navigator.vibrate) navigator.vibrate(15);
  fullSrc(it).then(src=>{
    if(peekItemId !== it.id || el.hidden) return;
    if(it.type === 'video'){
      const v = document.createElement('video');
      v.src = src || ''; v.muted = true; v.loop = true; v.playsInline = true; v.autoplay = true;
      media.appendChild(v);
      const p = v.play(); if(p && p.catch) p.catch(()=>{});
    } else {
      const img = document.createElement('img');
      img.src = src || ''; img.alt = it.name || '';
      media.appendChild(img);
    }
  }).catch(()=>{});
}
function hidePeek(){
  if(!peekEl) return;
  peekItemId = null;
  peekEl.classList.remove('show');
  peekEl.hidden = true;
  const v = peekEl.querySelector('video'); if(v) v.pause();
  const media = peekEl.querySelector('.peek-media'); if(media) media.innerHTML = '';
}
function isPeekOpen(){ return !!(peekEl && !peekEl.hidden); }
/* Sessão de arrasto de seleção: prev guarda o estado de cada item
   tocado antes do arrasto, para voltar arrastando restaurar. */
let dragSel = null; // {target:boolean, prev:Map, lastId, pointerId, scrollDir, scrollTimer}
let suppressTileClickUntil = 0;
function dragSelApply(id){
  if(!dragSel || id === dragSel.lastId) return;
  dragSel.lastId = id;
  if(dragSel.prev.has(id)){
    // Voltou por cima: restaura o estado anterior ao arrasto.
    const was = dragSel.prev.get(id);
    dragSel.prev.delete(id);
    if(was) selected.add(id); else selected.delete(id);
  } else {
    dragSel.prev.set(id, selected.has(id));
    if(dragSel.target) selected.add(id); else selected.delete(id);
  }
  updateTileState(id); updateSelectBar();
}
function dragSelStart(anchorId, pointerId){
  selecting = true;
  dragSel = {target: !selected.has(anchorId), prev: new Map(), lastId: null,
             pointerId, scrollDir: 0, scrollTimer: null};
  dragSelApply(anchorId);
  updateSelectBar();
}
function dragSelMove(x, y){
  if(!dragSel) return;
  let tile = null;
  try{
    const el = document.elementFromPoint ? document.elementFromPoint(x, y) : null;
    tile = el && el.closest ? el.closest('.tile[data-id]') : null;
  }catch(e){}
  if(tile && grid.contains(tile)) dragSelApply(tile.dataset.id);
  // Auto-scroll perto das bordas enquanto arrasta selecionando.
  const edge = 72, h = window.innerHeight || 0;
  dragSel.scrollDir = y < edge ? -1 : (h && y > h - edge ? 1 : 0);
  if(dragSel.scrollDir && !dragSel.scrollTimer){
    dragSel.scrollTimer = setInterval(()=>{
      if(!dragSel || !dragSel.scrollDir) return;
      window.scrollBy(0, dragSel.scrollDir * 14);
    }, 30);
  }
}
function dragSelEnd(){
  if(!dragSel) return;
  if(dragSel.scrollTimer) clearInterval(dragSel.scrollTimer);
  dragSel = null;
  suppressTileClickUntil = Date.now() + 400; // o clique do soltar não alterna de novo
  updateSelectBar();
}
/* Cria um tile da grade (sem montar a grade inteira). */
function makeTile(it, idx){
  const btn=document.createElement('button');
  btn.className='tile'+(selected.has(it.id)?' selected':''); btn.dataset.id=it.id;
  if(idx < 24 && !gridCascadeDone) btn.style.animationDelay = (idx * 16) + 'ms';
  btn.setAttribute('aria-label', it.name);
  btn.innerHTML = `<span class="ph">${it.type==='video'?'🎬':'🖼️'}</span>` +
    (it.type==='video' && it.duration ? `<span class="badge">▶ ${fmtDur(it.duration)}</span>` : it.type==='video' ? `<span class="badge">▶ Vídeo</span>` : '') +
    `<span class="fav" style="display:${favs.has(it.id)?'flex':'none'}">★</span><span class="check">✓</span>`;
  // Índice calculado na hora do toque: com o diff da grade (2.5.2) um tile
  // reaproveitado pode mudar de posição quando entra/sai um item.
  btn.onclick=()=>{
    if(lpFired){ lpFired=false; return; }
    if(Date.now() < suppressTileClickUntil) return;
    if(selecting){ toggleSelect(it.id); }
    else { const cur=visibleItems().findIndex(x=>x.id===it.id); openViewer(cur>=0?cur:idx); }
  };
  // Segurar (~380ms) espia; arrastar segurando seleciona (ver bloco
  // "Espiar sem abrir + selecionar arrastando"). Mover antes de
  // segurar cancela: rolar a grade nunca espia nem marca.
  let lpTimer=null, lpFired=false, lpX=0, lpY=0, peeking=false, dragMoved=false;
  const cancelLp=()=>{ clearTimeout(lpTimer); lpTimer=null; btn.classList.remove('pressing'); };
  btn.addEventListener('pointerdown',(e)=>{
    if(window.__luminaGridPinch) return;
    lpFired=false; peeking=false; dragMoved=false;
    lpX=e.clientX; lpY=e.clientY; clearTimeout(lpTimer);
    btn.classList.add('pressing');
    if(selecting) return; // em seleção, arrastar marca direto (sem prévia)
    lpTimer=setTimeout(()=>{
      lpTimer=null; btn.classList.remove('pressing');
      if(window.__luminaGridPinch) return;
      lpFired=true; peeking=true; showPeek(it);
    },380);
  });
  btn.addEventListener('pointermove',(e)=>{
    const moved = Math.abs(e.clientX-lpX) + Math.abs(e.clientY-lpY);
    if(lpTimer && moved>12) cancelLp(); // começou a rolar: sem prévia/seleção
    if(peeking && moved>16){
      // Arrastou segurando: fecha a prévia e entra selecionando.
      peeking=false; hidePeek(); dragMoved=true;
      dragSelStart(it.id, e.pointerId);
      dragSelMove(e.clientX, e.clientY);
      e.preventDefault();
    } else if(dragSel && dragSel.pointerId===e.pointerId){
      dragMoved=true;
      dragSelMove(e.clientX, e.clientY);
      e.preventDefault();
    } else if(selecting && !dragSel && moved>16){
      // Já em seleção: arrastar marca/desmarca por onde passa.
      dragMoved=true; lpFired=true;
      dragSelStart(it.id, e.pointerId);
      dragSelMove(e.clientX, e.clientY);
      e.preventDefault();
    }
  });
  const endTilePointer=()=>{
    cancelLp();
    if(peeking){ peeking=false; hidePeek(); }
    if(dragSel) dragSelEnd();
  };
  btn.addEventListener('pointerup',endTilePointer);
  btn.addEventListener('pointercancel',endTilePointer);
  btn.addEventListener('pointerleave',()=>{ if(lpTimer) cancelLp(); });
  btn.addEventListener('contextmenu',(e)=>{ e.preventDefault(); });
  return btn;
}
/* Monta só a próxima página de tiles (até pageTarget), sem reconstruir
   os tiles que já estão na tela. O agrupamento por data continua por lote. */
function appendPage(list){
  list = list || visibleItems();
  const target = Math.min(list.length, pageTarget);
  if(renderedIds.length >= target){ ensureSentinel(list); return; }
  if(sentinelEl) sentinelEl.remove(); // volta para o fim depois dos tiles novos
  const groupByDate = sortKey==='date-desc' || sortKey==='date-asc';
  for(let i=renderedIds.length; i<target; i++){
    const it=list[i];
    if(groupByDate){
      const label=dateLabel(it.date);
      if(label!==lastGroupLabel){ lastGroupLabel=label; const h=document.createElement('div'); h.className='group-head'; h.textContent=label; grid.appendChild(h); }
    }
    const btn=makeTile(it, i);
    grid.appendChild(btn); io.observe(btn);
    renderedIds.push(it.id);
  }
  ensureSentinel(list);
}
/* Parte comum do fim de um render (contagens, barras, assinatura). */
function finishRender(list){
  renderOriginChips();
  updateSelectBar();
  updateSearchPill();
  updateSearchCount(list);
  renderMemories();
  lastGridSignature = gridSignature();
  updateScrubberVisibility();
  if(currentTab === 'colecoes') renderCollections();
  else if(currentTab === 'biblioteca') renderLibrary();
  else if(currentTab === 'editar') renderEditTab();
}
/* Atualização de DADOS (scan/cache/lotes/resume) sem piscar (2.5.2):
   se o que está na tela já é exatamente o começo da lista nova, não
   mexe em nenhum nó (miniaturas, scroll e tiles preservados). Se algo
   entrou/saiu/mudou de lugar, aplica só o diff reaproveitando os nós
   existentes — nunca reconstrói a grade inteira. */
function renderDataUpdate(){
  updateFooter();
  const list = visibleItems();
  updateCounts(list);
  renderAlbums();
  if(!list.length || !renderedIds.length){ render(); return; }
  const target = Math.min(list.length, Math.max(pageTarget, renderedIds.length));
  const desired = list.slice(0, target);
  const groupByDate = sortKey==='date-desc' || sortKey==='date-asc';
  const desiredHeads = [];
  if(groupByDate){
    let last = '';
    for(const it of desired){ const l = dateLabel(it.date); if(l !== last){ desiredHeads.push(l); last = l; } }
  }
  const sameIds = desired.length === renderedIds.length &&
    desired.every((it,i)=>it.id === renderedIds[i]);
  const currentHeads = Array.from(grid.querySelectorAll('.group-head')).map(h=>h.textContent);
  const sameHeads = desiredHeads.length === currentHeads.length &&
    desiredHeads.every((l,i)=>l === currentHeads[i]);
  if(sameIds && sameHeads){
    ensureSentinel(list);
    finishRender(list);
    return; // nada mudou na tela: zero repaint da grade
  }
  const scrollY = window.scrollY || 0;
  const existing = new Map();
  grid.querySelectorAll('.tile[data-id]').forEach(n=>existing.set(n.dataset.id, n));
  if(sentinelEl) sentinelEl.remove();
  const seq = [];
  let lastLabel = '';
  desired.forEach((it,i)=>{
    if(groupByDate){
      const label = dateLabel(it.date);
      if(label !== lastLabel){
        lastLabel = label;
        const h = document.createElement('div'); h.className='group-head'; h.textContent=label;
        seq.push(h);
      }
    }
    let node = existing.get(it.id);
    if(node){
      existing.delete(it.id);
      node.setAttribute('aria-label', it.name);
      node.classList.toggle('selected', selected.has(it.id));
      const favEl = node.querySelector('.fav');
      if(favEl) favEl.style.display = favs.has(it.id) ? 'flex' : 'none';
    } else {
      node = makeTile(it, i);
      io.observe(node);
    }
    seq.push(node);
  });
  lastGroupLabel = lastLabel;
  // Nós que saíram da lista são descartados; os reaproveitados só mudam
  // de lugar se a ordem mudou (mover nó não recarrega a miniatura).
  grid.replaceChildren(...seq);
  renderedIds = desired.map(it=>it.id);
  ensureSentinel(list);
  if((window.scrollY || 0) !== scrollY) window.scrollTo(0, scrollY);
  finishRender(list);
}
function render(){
  updateFooter();
  const list = visibleItems();
  updateCounts(list);
  renderAlbums();
  // Skeleton já na tela e ainda sem mídia: não remontar (2.5.2).
  if(!items.length && loadingMedia && grid.querySelector('.tile.skeleton')){
    finishRender(list); return;
  }
  // Grade já mostra exatamente isto: render repetido vira no-op visual
  // (era a causa da grade "atualizar" 2-3x ao abrir o app). Favorito/
  // seleção já atualizam o tile afetado na hora, então assinatura
  // diferente por isso não justifica remontar.
  const headsOk = (sortKey==='date-desc' || sortKey==='date-asc')
    ? true
    : !grid.querySelector('.group-head');
  if(list.length && renderedIds.length && headsOk &&
     renderedIds.length >= Math.min(pageTarget, list.length) &&
     renderedIds.every((id,i)=>list[i] && list[i].id === id)){
    ensureSentinel(list);
    finishRender(list);
    return;
  }
  // Cascata/fade só na primeira pintura com tiles; depois, nunca.
  const firstPaint = !gridCascadeDone && list.length > 0;
  grid.classList.toggle('grid-in', firstPaint);
  // grade
  grid.innerHTML='';
  renderedIds=[]; lastGroupLabel='';
  removeSentinel();
  if(!items.length){
    if(loadingMedia){
      grid.innerHTML = Array.from({length:24}, ()=>'<div class="tile skeleton" aria-hidden="true"></div>').join('');
    } else if(permState==='limited' || permState==='denied'){
      grid.innerHTML = `<div class="empty"><div class="big">🔒</div><h2>Libere o acesso a todas as mídias</h2><p>O aparelho só está mostrando algumas fotos e vídeos. Para ver tudo automaticamente, permita o acesso a todas as fotos e vídeos.</p><button class="btn primary" id="btnEmptyAllow">Permitir todas as fotos</button> <button class="btn" id="btnEmptySettings">Abrir configurações</button><p style="margin-top:14px"><button class="btn" id="btnEmptyImport">Importar arquivos</button></p></div>`;
      const a=$('#btnEmptyAllow'); if(a) a.onclick=async()=>{ await ensurePermissionsAndScan(); };
      const s=$('#btnEmptySettings'); if(s) s.onclick=()=>openAppSettings();
      const b=$('#btnEmptyImport'); if(b) b.onclick=()=>$('#fileInput').click();
    } else {
      grid.innerHTML = `<div class="empty"><div class="big">🖼️</div><h2>Nenhuma foto ou vídeo encontrado</h2><p>Não há mídias no aparelho no momento. Suas mídias ficam no seu aparelho — nada é enviado para nenhum servidor.</p><p class="diag">${esc(diagLine())}</p><p><button class="btn primary" id="btnEmptyRetry">Tentar de novo</button> <button class="btn" id="btnEmptyImport">Importar arquivos</button></p></div>`;
      const rt=$('#btnEmptyRetry'); if(rt) rt.onclick=()=>ensurePermissionsAndScan();
      const b=$('#btnEmptyImport'); if(b) b.onclick=()=>$('#fileInput').click();
    }
  } else if(!list.length){
    const originName = (ORIGINS.find(o=>o.id===originFilter)||{}).label;
    grid.innerHTML = `<div class="empty"><div class="big">🔍</div><h2>Nada encontrado</h2><p>${originName ? 'Nenhuma mídia de ' + esc(originName) + ' com esse filtro. Toque no chip de novo para ver tudo.' : 'Ajuste a busca, o filtro ou o álbum selecionado.'}</p></div>`;
  } else {
    appendPage(list);
    gridCascadeDone = true; // primeira pintura feita: sem cascata daqui em diante
    if(firstPaint) setTimeout(()=>grid.classList.remove('grid-in'), 800);
  }
  finishRender(list);
}
/* Atualiza SÓ o tile afetado (seleção/favorito) — sem reconstruir a grade. */
function updateTileState(id){
  const btn = grid.querySelector('[data-id="'+id+'"]');
  if(!btn) return;
  btn.classList.toggle('selected', selected.has(id));
  const favEl = btn.querySelector('.fav');
  if(favEl) favEl.style.display = favs.has(id) ? 'flex' : 'none';
}
function updateSelectBar(){
  document.body.classList.toggle('selecting-mode', selecting);
  const bar=$('#selectBar');
  if(selecting){ bar.classList.add('show'); $('#selCount').textContent = selected.size+' selecionado(s)'; }
  else bar.classList.remove('show');
}
function toggleSelect(id){ selected.has(id)?selected.delete(id):selected.add(id); updateTileState(id); updateSelectBar(); }

/* ---------- Aba Editar (2.5.0) ----------
   Escolher uma foto ou vídeo recente e abrir a ferramenta certa:
   foto -> editor de fotos; vídeo -> cortar vídeo (com salvar quadro).
   Reaproveita as miniaturas da grade (thumbFor). Cofre/Ocultos/Lixeira
   ficam fora, como no resto do app. */
let editFilter = 'all';
function renderEditTab(){
  const el = $('#editGrid'); if(!el) return;
  $$('.edit-chip').forEach(c=>c.classList.toggle('active', c.dataset.editfilter === editFilter));
  let list = items.slice();
  if(window.LuminaVault) list = list.filter(x=>!LuminaVault.isVaulted(x.id));
  list = list.filter(x=>!hidden.has(x.id) && !trashHas(x));
  if(editFilter !== 'all') list = list.filter(x=>x.type === editFilter);
  list.sort((a,b)=>b.date-a.date);
  list = list.slice(0, 120);
  el.innerHTML = '';
  if(!list.length){
    el.innerHTML = '<div class="edit-empty">Nenhuma mídia para editar por aqui ainda.<br>Suas fotos e vídeos aparecem aqui automaticamente.</div>';
    return;
  }
  for(const it of list){
    const btn = document.createElement('button');
    btn.className = 'tile'; btn.dataset.id = it.id;
    btn.setAttribute('aria-label', (it.type==='video' ? 'Cortar vídeo ' : 'Editar foto ') + it.name);
    btn.innerHTML = `<span class="ph">${it.type==='video'?'🎬':'🖼️'}</span>` +
      (it.type==='video' ? `<span class="badge">✂️ ${it.duration ? fmtDur(it.duration) : 'Vídeo'}</span>` : `<span class="badge">✏️ Editar</span>`);
    btn.onclick = ()=>{
      if(it.type === 'video') openTrim(it);
      else if(window.LuminaEditor) LuminaEditor.openEditor(it);
      else toast('Editor de fotos indisponível.');
    };
    el.appendChild(btn);
    thumbFor(it).then(src=>{
      if(!src || !btn.isConnected) return;
      const holder = btn.querySelector('.ph'); if(holder) holder.remove();
      if(btn.querySelector('img')) return;
      const img = document.createElement('img'); img.loading='lazy'; img.decoding='async'; img.alt = it.name;
      img.onload = ()=>img.classList.add('loaded');
      img.src = src;
      if(img.complete) img.classList.add('loaded');
      img.onerror = ()=>img.remove();
      btn.prepend(img);
    }).catch(()=>{});
  }
}
/* ---------- Rolagem rápida por data (2.5.0) ----------
   Alça na borda direita da grade de Fotos (ordenada por data): aparece
   ao rolar, some sozinha; arrastar pula direto para o mês/ano, com a
   bolha mostrando a data. Fica fora da grade (elemento fixo próprio),
   então não briga com a rolagem normal, o toque longo nem a pinça. */
let scrubDragging = false, scrubHideTimer = null, scrubList = [];
function scrubberEligible(){
  return currentTab === 'fotos' && (sortKey==='date-desc' || sortKey==='date-asc')
    && !selecting && visibleItems().length > 60;
}
function updateScrubberVisibility(){
  const el = $('#scrubber'); if(!el) return;
  if(!scrubberEligible()){ el.hidden = true; el.classList.remove('show','dragging'); scrubDragging = false; }
}
function scrubShow(){
  const el = $('#scrubber'); if(!el || !scrubberEligible()) return;
  el.hidden = false;
  positionScrubHandle();
  el.classList.add('show');
  clearTimeout(scrubHideTimer);
  if(!scrubDragging) scrubHideTimer = setTimeout(()=>{ el.classList.remove('show'); }, 1400);
}
function scrollFraction(){
  const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  return Math.min(1, Math.max(0, (window.scrollY || 0) / max));
}
function positionScrubHandle(frac){
  const el = $('#scrubber'), handle = $('#scrubHandle'), bubble = $('#scrubBubble');
  if(!el || !handle) return;
  const f = (frac != null ? frac : scrollFraction());
  handle.style.top = (f * 100) + '%';
  if(bubble) bubble.style.top = (f * 100) + '%';
}
function scrubMonthLabel(ms){
  const d = new Date(ms || Date.now());
  const s = d.toLocaleDateString('pt-BR', {month:'long', year:'numeric'});
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function scrubToFraction(frac){
  const list = scrubList.length ? scrubList : visibleItems();
  if(!list.length) return;
  const idx = Math.min(list.length - 1, Math.max(0, Math.floor(frac * list.length)));
  const bubble = $('#scrubBubble');
  if(bubble) bubble.textContent = scrubMonthLabel(list[idx].date);
  // Garante tiles renderizados até o destino (a grade pagina de 80 em 80).
  if(idx + PAGE_SIZE > pageTarget){ pageTarget = idx + PAGE_SIZE; appendPage(list); }
  const tile = grid.querySelector('[data-id="' + list[idx].id + '"]');
  if(tile){
    const y = tile.getBoundingClientRect().top + (window.scrollY || 0) - 150;
    window.scrollTo(0, Math.max(0, y));
  } else {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    window.scrollTo(0, frac * max);
  }
  positionScrubHandle(frac);
}
function setupScrubber(){
  const el = $('#scrubber'), handle = $('#scrubHandle');
  if(!el || !handle) return;
  window.addEventListener('scroll', ()=>{ if(!scrubDragging) scrubShow(); }, {passive:true});
  const fracFromEvent = (e)=>{
    const r = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientY - r.top) / Math.max(1, r.height)));
  };
  handle.addEventListener('pointerdown', (e)=>{
    if(!scrubberEligible()) return;
    e.preventDefault();
    scrubDragging = true;
    scrubList = visibleItems();
    el.hidden = false; el.classList.add('show','dragging');
    clearTimeout(scrubHideTimer);
    try{ handle.setPointerCapture(e.pointerId); }catch(_){}
    scrubToFraction(fracFromEvent(e));
  });
  handle.addEventListener('pointermove', (e)=>{
    if(!scrubDragging) return;
    e.preventDefault();
    scrubToFraction(fracFromEvent(e));
  });
  const endScrub = ()=>{
    if(!scrubDragging) return;
    scrubDragging = false; scrubList = [];
    el.classList.remove('dragging');
    clearTimeout(scrubHideTimer);
    scrubHideTimer = setTimeout(()=>{ el.classList.remove('show'); }, 900);
  };
  handle.addEventListener('pointerup', endScrub);
  handle.addEventListener('pointercancel', endScrub);
}
/* ---------- Favorito com coração (2.5.0; ícone SVG na 2.7.0) ----------
   Toque duplo no visualizador e o coração do topo alternam o favorito
   (lumina:favs, como sempre) com o coração animado. Favorito = coração
   preenchido (.fav); senão, só o contorno branco. O zoom é só na pinça. */
function updateFavHeart(it){
  const b = $('#btnFavHeart'); if(!b) return;
  const fav = !!(it && favs.has(it.id));
  b.classList.toggle('fav', fav);
  b.setAttribute('aria-pressed', fav ? 'true' : 'false');
  b.setAttribute('aria-label', fav ? 'Remover dos favoritos' : 'Favoritar');
}
function popHeart(){
  const h = $('#heartPop'); if(!h) return;
  h.hidden = false;
  h.classList.remove('pop');
  void h.offsetWidth; // reinicia a animação
  h.classList.add('pop');
  setTimeout(()=>{ h.hidden = true; h.classList.remove('pop'); }, 780);
}
function toggleFavCurrent(animate){
  const it = currentItem(); if(!it) return;
  const nowFav = !favs.has(it.id);
  if(nowFav) favs.add(it.id); else favs.delete(it.id);
  saveFavs();
  const fb = $('#btnFav'); if(fb) fb.textContent = nowFav ? '★ Favorito' : '☆ Favorito';
  updateFavHeart(it);
  const hb = $('#btnFavHeart');
  if(hb){ hb.classList.remove('heart-beat'); void hb.offsetWidth; hb.classList.add('heart-beat'); }
  if(animate && nowFav) popHeart();
  if(filter === 'fav') render(); else updateTileState(it.id);
}
/* ---------- Linha do tempo de vídeo (2.7.3) ----------
   Componente reutilizável estilo Google Fotos: faixa com miniaturas
   do próprio vídeo, duas alças grandes (início/fim) ou uma alça de
   ponto (dividir), área fora do trecho escurecida, playhead e arrasto
   do meio movendo a janela inteira. Usado pelo "Cortar vídeo" (aqui
   embaixo) e pela aba Cortes do editor de vídeo (features/v270.js,
   que carrega depois deste arquivo).
   window.LuminaTimeline.create(container, opts) -> api
   opts: { duration, start, end, point, mode:'range'|'point',
           variant:'keep'|'remove', minDuration, allowMove,
           thumbCount, onChange(state) }
   state: { start, end, point, duration, handle, phase }
     handle: 'start'|'end'|'move'|'point'|'set'
     phase:  'drag' (arrastando) | 'end' (soltou) | 'set' (programático)
   api: { el, setDuration, setRange, getRange, setPoint, getPoint,
          setPlayhead, loadThumbs, setThumbs, clearThumbs, destroy }
   Tempos são contínuos (sem step grosso); arredonda só na exibição
   e no salvamento. O mapeamento px->tempo usa a largura útil da
   faixa (as alças têm alvo de 44px e a faixa é recuada 24px de cada
   lado no CSS para a alça nunca sair da tela nas pontas). */
window.LuminaTimeline = (function(){
  function clamp(v, lo, hi){
    v = Number(v);
    if(!isFinite(v)) v = lo;
    return Math.min(hi, Math.max(lo, v));
  }
  /* 0:03 · com décimos: 0:03,4 (vírgula, como se escreve no Brasil). */
  function fmtTime(sec, tenths){
    sec = Math.max(0, Number(sec) || 0);
    if(tenths){
      const t = Math.round(sec * 10);
      const m = Math.floor(t / 600), s = Math.floor(t / 10) % 60;
      return m + ':' + String(s).padStart(2, '0') + ',' + (t % 10);
    }
    const r = Math.round(sec);
    return Math.floor(r / 60) + ':' + String(r % 60).padStart(2, '0');
  }
  function sleep(ms){ return new Promise(r => setTimeout(r, ms)); }

  /* Miniaturas: um <video> oculto busca (seek) 8–12 instantes
     amostrados e desenha cada quadro num <canvas> pequeno. Tudo
     local, sem rede, um seek por vez com pausa entre eles para não
     travar a tela. Qualquer falha (sem canvas 2d, codec, seek que
     nunca termina) devolve o que já conseguiu — quem chama mantém
     o placeholder elegante e a linha do tempo continua funcional.
     isCancelled() permite abortar ao fechar/trocar de vídeo. */
  function generateThumbs(src, duration, count, onThumb, isCancelled){
    return new Promise(resolve => {
      const list = [];
      let finished = false;
      const finish = () => { if(!finished){ finished = true; resolve(list); } };
      if(!src || !count){ finish(); return; }
      try{
        const probe = document.createElement('canvas');
        if(!probe.getContext || !probe.getContext('2d')){ finish(); return; }
      }catch(e){ finish(); return; }
      const v = document.createElement('video');
      v.muted = true;
      v.playsInline = true;
      v.preload = 'auto';
      v.setAttribute('playsinline', '');
      v.setAttribute('aria-hidden', 'true');
      /* Fora da tela mas no DOM: alguns WebViews não decodificam
         vídeo com display:none. */
      v.style.cssText = 'position:fixed;left:-9999px;top:0;width:160px;height:90px;opacity:0;pointer-events:none';
      if(document.body) document.body.appendChild(v);
      const cleanup = () => {
        try{ v.pause(); }catch(e){}
        v.removeAttribute('src');
        try{ v.load(); }catch(e){}
        if(v.remove) v.remove();
      };
      const cancelled = () => !!(isCancelled && isCancelled());
      const waitMeta = () => new Promise(res => {
        if(v.readyState >= 1 && isFinite(v.duration) && v.duration > 0){ res(true); return; }
        let done = false;
        const to = setTimeout(() => { if(!done){ done = true; res(false); } }, 8000);
        v.addEventListener('loadedmetadata', () => {
          if(!done){ done = true; clearTimeout(to); res(true); }
        }, {once:true});
        v.addEventListener('error', () => {
          if(!done){ done = true; clearTimeout(to); res(false); }
        }, {once:true});
      });
      const seekTo = (t) => new Promise(res => {
        if(Math.abs((v.currentTime || 0) - t) < 0.02 && v.readyState >= 2){ res(true); return; }
        let done = false;
        const to = setTimeout(() => { if(!done){ done = true; res(false); } }, 1800);
        v.addEventListener('seeked', () => {
          if(!done){ done = true; clearTimeout(to); res(true); }
        }, {once:true});
        try{ v.currentTime = t; }catch(e){
          if(!done){ done = true; clearTimeout(to); res(false); }
        }
      });
      (async () => {
        try{
          v.src = src;
          const ok = await waitMeta();
          const dur = (isFinite(v.duration) && v.duration > 0) ? v.duration : (Number(duration) || 0);
          if(!ok || !(dur > 0) || !v.videoWidth || cancelled()){ cleanup(); finish(); return; }
          /* Vídeo 4K: seek é mais pesado — amostra menos quadros. */
          let n = count;
          if(v.videoWidth >= 3840) n = Math.min(n, 8);
          let misses = 0;
          for(let i = 0; i < n; i++){
            if(cancelled()) break;
            const t = dur * (i + 0.5) / n;
            const seeked = await seekTo(t);
            if(cancelled()) break;
            if(seeked && v.readyState >= 2 && v.videoWidth){
              misses = 0;
              const scale = Math.min(192 / v.videoWidth, 192 / v.videoHeight, 1);
              const c = document.createElement('canvas');
              c.width = Math.max(2, Math.round(v.videoWidth * scale));
              c.height = Math.max(2, Math.round(v.videoHeight * scale));
              const ctx = c.getContext('2d');
              if(ctx){
                ctx.drawImage(v, 0, 0, c.width, c.height);
                list[i] = c;
                if(onThumb){ try{ onThumb(i, c); }catch(e){} }
              }
            } else {
              /* Seek lento demais (ex.: 4K pesado): desiste depois de
                 3 falhas seguidas em vez de ficar buscando à toa. */
              misses++;
              if(misses >= 3) break;
            }
            await sleep(16); /* respira entre seeks: a UI não trava */
          }
        }catch(e){ /* sem miniaturas: placeholder fica, corte funciona */ }
        cleanup();
        finish();
      })();
    });
  }

  function create(container, opts){
    opts = opts || {};
    const mode = opts.mode === 'point' ? 'point' : 'range';
    const variant = opts.variant === 'remove' ? 'remove' : 'keep';
    const minWanted = opts.minDuration != null ? Number(opts.minDuration) : 0.5;
    const allowMove = opts.allowMove !== false;
    const thumbCount = opts.thumbCount || 10;
    let duration = Math.max(0, Number(opts.duration) || 0);
    let start = clamp(opts.start || 0, 0, duration || 0);
    let end = opts.end != null ? clamp(opts.end, 0, duration || 0) : duration;
    let point = clamp(opts.point != null ? opts.point : duration / 2, 0, duration || 0);
    let drag = null;
    let thumbToken = 0;
    let destroyed = false;

    container.innerHTML =
      '<div class="ltl" data-mode="' + mode + '" data-variant="' + variant + '">' +
        '<div class="ltl-track">' +
          '<div class="ltl-thumbs" aria-hidden="true"></div>' +
          '<div class="ltl-dim ltl-dim-l"></div>' +
          '<div class="ltl-dim ltl-dim-r"></div>' +
          '<div class="ltl-sel"></div>' +
          '<div class="ltl-playhead"></div>' +
          (mode === 'point'
            ? '<div class="ltl-handle ltl-handle-point" role="slider" tabindex="0" aria-label="Ponto de divisão"></div>'
            : '<div class="ltl-handle ltl-handle-l" role="slider" tabindex="0" aria-label="' +
                (variant === 'remove' ? 'Início do trecho a remover' : 'Início do trecho') + '"></div>' +
              '<div class="ltl-handle ltl-handle-r" role="slider" tabindex="0" aria-label="' +
                (variant === 'remove' ? 'Fim do trecho a remover' : 'Fim do trecho') + '"></div>') +
        '</div>' +
      '</div>';
    const root = container.querySelector('.ltl');
    const track = container.querySelector('.ltl-track');
    const thumbsEl = container.querySelector('.ltl-thumbs');
    const dimL = container.querySelector('.ltl-dim-l');
    const dimR = container.querySelector('.ltl-dim-r');
    const selEl = container.querySelector('.ltl-sel');
    const playheadEl = container.querySelector('.ltl-playhead');
    const handleL = container.querySelector('.ltl-handle-l');
    const handleR = container.querySelector('.ltl-handle-r');
    const handleP = container.querySelector('.ltl-handle-point');

    function effMin(){
      if(!(duration > 0)) return 0;
      return Math.min(minWanted, duration);
    }
    function pct(t){ return duration > 0 ? clamp(t / duration, 0, 1) * 100 : 0; }
    function normalize(){
      start = clamp(start, 0, duration || 0);
      end = clamp(end, 0, duration || 0);
      if(end - start < effMin()){
        end = Math.min(duration, start + effMin());
        start = Math.max(0, end - effMin());
      }
      point = clamp(point, 0, duration || 0);
    }
    function render(){
      normalize();
      const a = mode === 'point' ? 0 : pct(start);
      const b = mode === 'point' ? 100 : pct(end);
      dimL.style.width = a + '%';
      dimR.style.left = b + '%';
      dimR.style.width = (100 - b) + '%';
      selEl.style.left = a + '%';
      selEl.style.width = (b - a) + '%';
      selEl.style.display = mode === 'point' ? 'none' : '';
      dimL.style.display = dimR.style.display = mode === 'point' ? 'none' : '';
      if(handleL){
        handleL.style.left = a + '%';
        handleL.setAttribute('aria-valuemin', '0');
        handleL.setAttribute('aria-valuemax', String(Math.round(duration * 10) / 10));
        handleL.setAttribute('aria-valuenow', String(Math.round(start * 10) / 10));
        handleL.setAttribute('aria-valuetext', fmtTime(start, true));
      }
      if(handleR){
        handleR.style.left = b + '%';
        handleR.setAttribute('aria-valuemin', '0');
        handleR.setAttribute('aria-valuemax', String(Math.round(duration * 10) / 10));
        handleR.setAttribute('aria-valuenow', String(Math.round(end * 10) / 10));
        handleR.setAttribute('aria-valuetext', fmtTime(end, true));
      }
      if(handleP){
        handleP.style.left = pct(point) + '%';
        handleP.setAttribute('aria-valuemin', '0');
        handleP.setAttribute('aria-valuemax', String(Math.round(duration * 10) / 10));
        handleP.setAttribute('aria-valuenow', String(Math.round(point * 10) / 10));
        handleP.setAttribute('aria-valuetext', fmtTime(point, true));
      }
    }
    function emit(phase, handle){
      if(opts.onChange){
        opts.onChange({start:start, end:end, point:point, duration:duration,
                       handle:handle, phase:phase});
      }
    }
    function timeAt(clientX){
      const rect = track.getBoundingClientRect();
      if(!rect.width || !(duration > 0)) return 0;
      return clamp((clientX - rect.left) / rect.width, 0, 1) * duration;
    }
    function applyDrag(t){
      if(!drag) return;
      if(drag.kind === 'point'){
        point = clamp(t, 0, duration);
      } else if(drag.kind === 'start'){
        start = clamp(t - drag.off, 0, Math.max(0, end - effMin()));
      } else if(drag.kind === 'end'){
        end = clamp(t - drag.off, Math.min(duration, start + effMin()), duration);
      } else if(drag.kind === 'move'){
        start = clamp(t - drag.off, 0, Math.max(0, duration - drag.len));
        end = start + drag.len;
      }
      render();
      emit('drag', drag.kind);
    }
    function markActive(){
      [handleL, handleR, handleP].forEach(h => { if(h) h.classList.remove('active'); });
      if(!drag) return;
      const h = drag.kind === 'start' ? handleL
              : drag.kind === 'end' ? handleR
              : drag.kind === 'point' ? handleP : null;
      if(h) h.classList.add('active');
      root.classList.toggle('ltl-moving', drag.kind === 'move');
    }
    track.addEventListener('pointerdown', e => {
      if(!(duration > 0) || destroyed) return;
      e.preventDefault();
      try{ track.setPointerCapture(e.pointerId); }catch(err){}
      const rect = track.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const t = timeAt(e.clientX);
      if(mode === 'point'){
        drag = {kind:'point', id:e.pointerId, off:0};
        root.classList.add('ltl-dragging');
        markActive();
        applyDrag(t);
        return;
      }
      const startPx = duration > 0 ? start / duration * rect.width : 0;
      const endPx = duration > 0 ? end / duration * rect.width : 0;
      const near = 30; /* zona generosa em volta da alça (alvo ≥ 44px) */
      const dL = Math.abs(px - startPx), dR = Math.abs(px - endPx);
      if(dL <= near && dL <= dR){
        /* offset: a alça não pula — acompanha o dedo a partir de onde pegou */
        drag = {kind:'start', id:e.pointerId, off:t - start};
      } else if(dR <= near){
        drag = {kind:'end', id:e.pointerId, off:t - end};
      } else if(allowMove && t > start && t < end){
        drag = {kind:'move', id:e.pointerId, off:t - start, len:end - start};
      } else {
        /* Fora do trecho: a alça mais perto vem até o dedo. */
        drag = {kind:(t < start ? 'start' : 'end'), id:e.pointerId, off:0};
        root.classList.add('ltl-dragging');
        markActive();
        applyDrag(t);
        return;
      }
      root.classList.add('ltl-dragging');
      markActive();
    });
    track.addEventListener('pointermove', e => {
      if(!drag || e.pointerId !== drag.id) return;
      e.preventDefault();
      applyDrag(timeAt(e.clientX));
    });
    function endDrag(e){
      if(!drag || (e && e.pointerId !== drag.id)) return;
      const kind = drag.kind;
      drag = null;
      root.classList.remove('ltl-dragging');
      markActive();
      render();
      emit('end', kind);
    }
    track.addEventListener('pointerup', endDrag);
    track.addEventListener('pointercancel', endDrag);
    /* Teclado (acessibilidade/teste): setas movem a alça focada. */
    [[handleL,'start'],[handleR,'end'],[handleP,'point']].forEach(pair => {
      const h = pair[0], kind = pair[1];
      if(!h) return;
      h.addEventListener('keydown', e => {
        const step = (e.shiftKey ? 1 : 0.1) *
          (e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1
           : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0);
        if(!step) return;
        e.preventDefault();
        drag = {kind:kind, id:-1, off:0, len:end - start};
        const base = kind === 'start' ? start : kind === 'end' ? end : point;
        applyDrag(base + step);
        drag = null;
        emit('end', kind);
      });
    });

    function placeThumb(i, node){
      if(!node) return;
      /* Garante as casas na ordem, mesmo chegando fora de sequência. */
      while(thumbsEl.children.length <= i){
        const ph = document.createElement('span');
        ph.className = 'ltl-thumb-ph';
        thumbsEl.appendChild(ph);
      }
      thumbsEl.replaceChild(node, thumbsEl.children[i]);
      root.classList.add('has-thumbs');
    }
    function cloneThumb(node){
      if(!node) return null;
      if(node.tagName === 'CANVAS'){
        const c = document.createElement('canvas');
        c.width = node.width; c.height = node.height;
        const ctx = c.getContext && c.getContext('2d');
        if(ctx){ try{ ctx.drawImage(node, 0, 0); }catch(e){} }
        return c;
      }
      if(typeof node === 'string'){
        const img = document.createElement('img');
        img.src = node; img.alt = '';
        return img;
      }
      return null;
    }

    const api = {
      el: root,
      setDuration(d){
        const old = duration;
        duration = Math.max(0, Number(d) || 0);
        /* Trecho que ia até o fim continua até o fim quando a
           duração real chega (metadados) e difere da estimada. */
        if(duration > 0 && (old <= 0 || end >= old - 0.001)) end = duration;
        render();
      },
      setRange(s, e, fire){
        start = Number(s) || 0;
        end = Number(e) || 0;
        render();
        if(fire) emit('set', 'set');
      },
      getRange(){ return {start:start, end:end, duration:duration}; },
      setPoint(p, fire){
        point = Number(p) || 0;
        render();
        if(fire) emit('set', 'set');
      },
      getPoint(){ return point; },
      setPlayhead(t){
        if(t == null || !(duration > 0)){ playheadEl.style.display = 'none'; return; }
        playheadEl.style.display = '';
        playheadEl.style.left = pct(t) + '%';
      },
      loadThumbs(src){
        const token = ++thumbToken;
        api.clearThumbs(true);
        root.classList.add('loading');
        return generateThumbs(src, duration, thumbCount, (i, c) => {
          if(token === thumbToken && !destroyed) placeThumb(i, cloneThumb(c) || c);
        }, () => token !== thumbToken || destroyed).then(list => {
          if(token === thumbToken){
            root.classList.remove('loading');
            /* Casas que nunca chegaram saem; as que chegaram esticam. */
            Array.from(thumbsEl.querySelectorAll('.ltl-thumb-ph')).forEach(ph => ph.remove());
            if(!thumbsEl.children.length) root.classList.remove('has-thumbs');
          }
          return list;
        });
      },
      setThumbs(list){
        thumbToken++;
        api.clearThumbs(true);
        (list || []).forEach((node, i) => {
          const c = cloneThumb(node);
          if(c) placeThumb(i, c);
        });
        Array.from(thumbsEl.querySelectorAll('.ltl-thumb-ph')).forEach(ph => ph.remove());
        if(!thumbsEl.children.length) root.classList.remove('has-thumbs');
      },
      clearThumbs(keepToken){
        if(!keepToken) thumbToken++;
        thumbsEl.innerHTML = '';
        root.classList.remove('has-thumbs');
        root.classList.remove('loading');
      },
      destroy(){
        destroyed = true;
        thumbToken++;
        drag = null;
        container.innerHTML = '';
      }
    };
    render();
    return api;
  }

  return {create:create, generateThumbs:generateThumbs, fmtTime:fmtTime};
})();

/* ---------- Cortar vídeo (2.5.0, tela cheia estilo Google Fotos na 2.7.3) ----------
   Vídeo grande + linha do tempo com miniaturas e alças de início/fim;
   arrastar mostra o quadro daquele instante (scrubbing) e, ao soltar,
   toca em loop só o trecho escolhido. Salva CÓPIA via plugin nativo
   trimVideo (remux MediaExtractor/MediaMuxer, sem recodificar) em
   Movies/Lumina. Vídeo importado: sem caminho nativo seguro nesta
   versão — aviso claro. "Salvar quadro" grava o quadro atual da
   prévia como foto (cópia). O original nunca é alterado. */
let trimItem = null, trimBusy = false;
let trimTl = null;                 // componente LuminaTimeline
let trimDurSec = 0, trimStartSec = 0, trimEndSec = 0;
let trimWantsPlay = false;         // intenção do usuário (loop do trecho)
let trimRaf = null, trimLoopSeekAt = 0, trimPendingSeek = null;
function isTrimOpen(){ const m = $('#trimModal'); return !!(m && m.classList.contains('open')); }
function trimVideoEl(){ return $('#trimVideo'); }
function closeTrim(){
  const m = $('#trimModal'); if(m) m.classList.remove('open');
  if(trimRaf){ cancelAnimationFrame(trimRaf); trimRaf = null; }
  trimWantsPlay = false;
  trimPendingSeek = null;
  if(trimTl){ trimTl.clearThumbs(); trimTl.setPlayhead(null); }
  const v = trimVideoEl();
  if(v){ try{ v.pause(); }catch(e){} v.removeAttribute('src'); try{ v.load(); }catch(e){} }
  trimItem = null;
  syncTrimPlayUi();
}
function trimFmt(s, tenths){ return window.LuminaTimeline.fmtTime(s, tenths); }
function syncTrimLabels(){
  const trecho = Math.max(0, trimEndSec - trimStartSec);
  const tenths = trecho < 15; /* trecho curto: décimos ajudam a precisão */
  const a = $('#trimStartLabel'), b = $('#trimEndLabel'), d = $('#trimDurLabel');
  if(a) a.textContent = trimFmt(trimStartSec, tenths);
  if(b) b.textContent = trimFmt(trimEndSec, tenths);
  if(d){
    d.textContent = 'trecho de ' + (trecho < 60
      ? (tenths ? trecho.toFixed(1).replace('.', ',') : String(Math.round(trecho))) + 's'
      : trimFmt(trecho));
  }
}
function syncTrimPlayUi(){
  const v = trimVideoEl();
  const playing = !!(v && !v.paused && !v.ended);
  const overlay = $('#trimPlayOverlay');
  if(overlay) overlay.classList.toggle('show', !playing && isTrimOpen());
  const btn = $('#btnTrimPlay');
  if(btn){
    btn.textContent = playing ? '⏸' : '▶';
    btn.setAttribute('aria-label', playing ? 'Pausar prévia' : 'Tocar trecho');
  }
}
/* Seek com fila: arrastar rápido não empilha seeks no WebView —
   guarda só o último destino e aplica quando o anterior termina. */
function trimSeek(t){
  const v = trimVideoEl();
  if(!v || v.readyState < 1) return;
  t = Math.max(0, Math.min(t, trimDurSec || t));
  if(v.seeking){ trimPendingSeek = t; return; }
  if(Math.abs((v.currentTime || 0) - t) < 0.01) return;
  try{ v.currentTime = t; }catch(e){}
}
function trimPlayLoopTick(){
  trimRaf = null;
  if(!isTrimOpen()) return;
  const v = trimVideoEl();
  if(v && !v.paused && !v.ended){
    const now = Date.now();
    if(v.currentTime >= trimEndSec - 0.02 && now - trimLoopSeekAt > 300){
      trimLoopSeekAt = now;
      trimSeek(trimStartSec); /* loop: volta ao início do trecho */
    }
    if(trimTl) trimTl.setPlayhead(v.currentTime);
    trimRaf = requestAnimationFrame(trimPlayLoopTick);
  }
}
function trimStartLoopWatch(){
  if(trimRaf) cancelAnimationFrame(trimRaf);
  trimRaf = requestAnimationFrame(trimPlayLoopTick);
}
function trimPlay(){
  const v = trimVideoEl();
  if(!v) return;
  trimWantsPlay = true;
  if(v.currentTime < trimStartSec - 0.05 || v.currentTime >= trimEndSec - 0.02)
    trimSeek(trimStartSec);
  const p = v.play();
  if(p && p.catch) p.catch(() => { trimWantsPlay = false; syncTrimPlayUi(); });
  syncTrimPlayUi();
}
function trimPause(){
  const v = trimVideoEl();
  trimWantsPlay = false;
  if(v){ try{ v.pause(); }catch(e){} }
  syncTrimPlayUi();
}
function toggleTrimPlay(){
  const v = trimVideoEl();
  if(!v) return;
  if(v.paused || v.ended) trimPlay(); else trimPause();
}
async function openTrim(it){
  if(!it || it.type !== 'video'){ toast('O corte é só para vídeos.'); return; }
  trimItem = it;
  const m = $('#trimModal'); if(!m) return;
  /* Se veio do visualizador, o vídeo de lá para (não toca atrás). */
  const stageVideo = document.querySelector('#stage video');
  if(stageVideo){ try{ stageVideo.pause(); }catch(e){} }
  $('#trimName').textContent = it.name;
  trimDurSec = Number(it.duration) || 0;
  trimStartSec = 0;
  trimEndSec = trimDurSec;
  trimWantsPlay = false;
  trimPendingSeek = null;
  if(trimTl){
    trimTl.clearThumbs();
    trimTl.setDuration(trimDurSec);
    trimTl.setRange(0, trimDurSec);
    trimTl.setPlayhead(0);
  }
  syncTrimLabels();
  m.classList.add('open');
  syncTrimPlayUi();
  const v = trimVideoEl();
  try{
    const src = await fullSrc(it);
    if(trimItem !== it || !isTrimOpen()) return;
    if(src && v){
      v.src = src;
      /* Miniaturas em segundo plano: a tela já está usável. */
      if(trimTl) trimTl.loadThumbs(src);
    }
    if(v){
      v.onloadedmetadata = () => {
        if(trimItem !== it) return;
        const d = isFinite(v.duration) && v.duration > 0 ? v.duration : trimDurSec;
        if(d > 0){
          trimDurSec = d;
          if(trimTl){
            trimTl.setDuration(d); /* fim no máximo acompanha a duração real */
            const r = trimTl.getRange();
            trimStartSec = r.start; trimEndSec = r.end;
          } else if(trimEndSec <= 0){
            trimEndSec = d;
          }
          syncTrimLabels();
        }
        trimSeek(trimStartSec);
        trimPlay(); /* abre tocando o trecho em loop, como no Google Fotos */
      };
    }
  }catch(err){ toast('Não foi possível abrir este vídeo para cortar.'); }
}
async function saveTrim(){
  const it = trimItem; if(!it || trimBusy) return;
  const start = trimStartSec, end = trimEndSec;
  if(end - start < 0.3){ toast('Escolha um trecho de pelo menos 0,3 segundo.'); return; }
  if(it.source !== 'mediastore' || !it.uri){
    toast('O corte funciona em vídeos da galeria do aparelho. Este é importado — importe de novo pela galeria para cortar.');
    return;
  }
  const plugin = LuminaMedia();
  if(!plugin || !plugin.trimVideo){ toast('Corte de vídeo indisponível neste aparelho.'); return; }
  trimBusy = true;
  trimPause();
  const btn = $('#btnTrimSave');
  if(btn){ btn.disabled = true; btn.textContent = 'Cortando…'; }
  try{
    const base = String(it.name || 'video').replace(/\.[^.]+$/, '') || 'video';
    const r = await plugin.trimVideo({
      uri: it.uri,
      startMs: Math.round(start * 1000),
      endMs: Math.round(end * 1000),
      keepAudio: !!($('#trimKeepAudio') && $('#trimKeepAudio').checked),
      name: base + ' cortado.mp4'
    });
    closeTrim();
    toast('Vídeo cortado salvo em Movies/Lumina' + (r && r.name ? ' (' + r.name + ')' : '') + '.');
    if(isNative()) ensurePermissionsAndScan();
    if(currentTab === 'editar') setTimeout(renderEditTab, 800);
  }catch(err){
    toast('Não foi possível cortar o vídeo: ' + shareErrMsg(err));
  } finally {
    trimBusy = false;
    if(btn){ btn.disabled = false; btn.textContent = 'Salvar cópia'; }
  }
}
async function saveTrimFrame(){
  const it = trimItem, v = trimVideoEl();
  if(!it || !v || !v.videoWidth){ toast('Espere o vídeo carregar para salvar o quadro.'); return; }
  try{
    const c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const dataUrl = c.toDataURL('image/jpeg', 0.92);
    const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
    const base = String(it.name || 'video').replace(/\.[^.]+$/, '') || 'video';
    const plugin = LuminaMedia();
    if(plugin && plugin.saveEditedImage){
      await plugin.saveEditedImage({base64, name: base + ' quadro.jpg'});
      toast('Quadro salvo como foto em Pictures/Lumina.');
      if(isNative()) ensurePermissionsAndScan();
    } else {
      const a = document.createElement('a'); a.href = dataUrl; a.download = base + ' quadro.jpg'; a.click();
      toast('Quadro baixado como foto.');
    }
  }catch(err){ toast('Não foi possível salvar o quadro: ' + shareErrMsg(err)); }
}
function setupTrim(){
  const v = trimVideoEl();
  const mount = $('#trimTimeline');
  if(mount && !trimTl){
    trimTl = window.LuminaTimeline.create(mount, {
      mode:'range', variant:'keep', minDuration:0.5, allowMove:true, thumbCount:10,
      onChange: st => {
        trimStartSec = st.start;
        trimEndSec = st.end;
        syncTrimLabels();
        if(st.phase === 'drag'){
          /* Arrastando: pausa e mostra o quadro daquele instante. */
          const vid = trimVideoEl();
          if(vid && !vid.paused){ try{ vid.pause(); }catch(e){} }
          const t = st.handle === 'end'
            ? Math.max(st.start, st.end - 0.05) /* último quadro do trecho */
            : st.start;
          trimSeek(t);
          if(trimTl) trimTl.setPlayhead(t);
          syncTrimPlayUi();
        } else if(st.phase === 'end'){
          /* Soltou: toca em loop só o trecho escolhido. */
          trimSeek(st.start);
          if(trimTl) trimTl.setPlayhead(st.start);
          trimPlay();
        }
      }
    });
  }
  if(v){
    v.addEventListener('play', () => { syncTrimPlayUi(); trimStartLoopWatch(); });
    v.addEventListener('pause', syncTrimPlayUi);
    v.addEventListener('ended', () => {
      /* Trecho até o fim do arquivo: 'ended' dispara antes do loop. */
      if(isTrimOpen() && trimWantsPlay){
        trimSeek(trimStartSec);
        const p = v.play();
        if(p && p.catch) p.catch(() => {});
      }
      syncTrimPlayUi();
    });
    v.addEventListener('seeked', () => {
      if(trimPendingSeek != null){
        const t = trimPendingSeek;
        trimPendingSeek = null;
        trimSeek(t);
      }
    });
    v.addEventListener('timeupdate', () => {
      if(!isTrimOpen() || v.paused) return;
      if(trimTl) trimTl.setPlayhead(v.currentTime);
      const now = Date.now();
      if(v.currentTime >= trimEndSec - 0.02 && now - trimLoopSeekAt > 300){
        trimLoopSeekAt = now;
        trimSeek(trimStartSec);
      }
    });
    v.addEventListener('click', toggleTrimPlay);
  }
  const overlay = $('#trimPlayOverlay');
  if(overlay) overlay.onclick = toggleTrimPlay;
  const playBtn = $('#btnTrimPlay');
  if(playBtn) playBtn.onclick = toggleTrimPlay;
  const cancel = $('#btnTrimCancel'); if(cancel) cancel.onclick = () => { if(!trimBusy) closeTrim(); };
  const close = $('#btnTrimClose'); if(close) close.onclick = () => { if(!trimBusy) closeTrim(); };
  const save = $('#btnTrimSave'); if(save) save.onclick = saveTrim;
  const frame = $('#btnTrimFrame'); if(frame) frame.onclick = saveTrimFrame;
  const m = $('#trimModal'); if(m) m.onclick = (ev)=>{ if(ev.target.id === 'trimModal' && !trimBusy) closeTrim(); };
}

/* ---------- Visualizador ---------- */
/* Tela limpa (2.5.2): um toque simples na foto/vídeo esconde TODA a
   interface do visualizador (ícones do topo, menu ⋮ e a barra do
   vídeo) deixando só a mídia; outro toque traz tudo de volta. O toque
   simples espera 300ms para não brigar com o toque duplo de favoritar:
   se o segundo toque chega dentro da janela, o pendente é cancelado e
   só o favorito acontece, sem a interface piscar. Trocar de mídia,
   fechar e reabrir sempre voltam com a interface visível. */
let viewerChromeHidden = false, pendingTapTimer = null;
function setViewerChrome(hidden){
  viewerChromeHidden = !!hidden;
  const ve = $('#viewer');
  if(ve) ve.classList.toggle('chrome-hidden', viewerChromeHidden);
  if(viewerChromeHidden) closeViewerMenu();
  // Esconder a interface não pausa o vídeo; os controles são os da
  // barra própria (#videoBar), que some junto via .chrome-hidden.
}
function cancelPendingTap(){
  if(pendingTapTimer){ clearTimeout(pendingTapTimer); pendingTapTimer = null; }
}
function resetViewerChrome(){
  cancelPendingTap(); lastTap = 0; setViewerChrome(false);
}

/* ---------- Vídeo completo (2.6.0): velocidade, loop, retomar ----------
   Velocidade e loop valem para a sessão (passam de um vídeo para o
   outro) e NÃO resetam ao limpar a tela. A posição fica salva por
   vídeo: reabrir no meio continua de onde parou; perto do fim (ou ao
   terminar) a posição é apagada e o vídeo começa do início. */
let videoRate = 1, videoLoop = false;
const VIDEO_POS_KEY = 'lumina:videoPos';
function loadVideoPos(){
  try{ return JSON.parse(localStorage.getItem(VIDEO_POS_KEY) || '{}') || {}; }catch(e){ return {}; }
}
function saveVideoPos(id, t, dur){
  if(!id) return;
  try{
    const all = loadVideoPos();
    if(!t || t < 3 || (dur && t > dur - 5)) delete all[id];
    else all[id] = {t: Math.round(t * 10) / 10, d: Math.round(dur || 0), at: Date.now()};
    // Não deixa a lista crescer sem fim: guarda os 200 mais recentes.
    const keys = Object.keys(all).sort((a,b)=>(all[b].at||0)-(all[a].at||0));
    for(const k of keys.slice(200)) delete all[k];
    localStorage.setItem(VIDEO_POS_KEY, JSON.stringify(all));
  }catch(e){}
}
function savedVideoPos(id){
  const rec = loadVideoPos()[id];
  return rec && rec.t > 3 ? rec.t : 0;
}
function persistCurrentVideoPos(){
  const ve = $('#viewer');
  if(!ve || !ve.classList.contains('open')) return; // elemento velho de abertura anterior
  const v = $('#stage video');
  const it = currentItem();
  if(v && it && it.type === 'video') saveVideoPos(it.id, v.currentTime || 0, v.duration || it.duration || 0);
}
/* Barra própria do vídeo (2.7.0, no lugar dos controles nativos):
   play/pause, velocidade e repetir discretos acima de uma barrinha
   fina de progresso com tempo atual/total; tocar/arrastar na barrinha
   faz seek. O contêiner tem pointer-events:none (só botões e barrinha
   recebem toque), então tocar no degradê em volta continua sendo toque
   na mídia (tela limpa/deslize), e tocar nos controles nunca alterna. */
function fmtVideoTime(s){
  if(!isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? h + ':' + String(m).padStart(2,'0') + ':' + String(sec).padStart(2,'0')
           : m + ':' + String(sec).padStart(2,'0');
}
function syncVideoProgress(v, previewTime){
  const bar = $('#videoBar'); if(!bar) return;
  v = v || $('#stage video');
  if(v && $('#stage video') && $('#stage video') !== v) return; // vídeo trocado
  const dur = v && isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
  const cur = previewTime != null ? previewTime : (v ? (v.currentTime || 0) : 0);
  const pct = dur ? Math.min(100, Math.max(0, cur / dur * 100)) : 0;
  const fill = bar.querySelector('#videoProgressFill');
  if(fill) fill.style.width = pct + '%';
  const knob = bar.querySelector('#videoProgressKnob');
  if(knob) knob.style.left = pct + '%';
  const time = bar.querySelector('#videoTime');
  if(time) time.textContent = fmtVideoTime(cur) + ' / ' + fmtVideoTime(dur);
  const prog = bar.querySelector('#videoProgress');
  if(prog){
    prog.setAttribute('aria-valuenow', String(Math.round(pct)));
    prog.setAttribute('aria-valuetext', fmtVideoTime(cur) + ' de ' + fmtVideoTime(dur));
  }
  const playBtn = bar.querySelector('#btnVideoPlayPause');
  if(playBtn){
    const paused = !v || v.paused || v.ended;
    const state = paused ? 'play' : 'pause';
    if(playBtn.dataset.state !== state){
      playBtn.dataset.state = state;
      playBtn.innerHTML = paused
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5Z"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7Z"/><path d="M13.4 5H17v14h-3.6Z"/></svg>';
      playBtn.setAttribute('aria-label', paused ? 'Reproduzir' : 'Pausar');
    }
  }
  const muteBtn = bar.querySelector('#btnVideoMute');
  if(muteBtn){
    const muted = !v || v.muted || v.volume === 0;
    const state = muted ? 'muted' : 'sound';
    if(muteBtn.dataset.state !== state){
      muteBtn.dataset.state = state;
      muteBtn.innerHTML = muted
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5H4Z"/><path d="m16 9.5 5 5m0-5-5 5"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5H4Z"/><path d="M15.5 9.2a4 4 0 0 1 0 5.6"/><path d="M18 6.8a7.4 7.4 0 0 1 0 10.4"/></svg>';
      muteBtn.setAttribute('aria-label', muted ? 'Ativar som' : 'Silenciar');
      muteBtn.setAttribute('aria-pressed', muted ? 'true' : 'false');
    }
  }
}
function ensureVideoBar(){
  let bar = $('#videoBar');
  if(bar) return bar;
  bar = document.createElement('div');
  bar.id = 'videoBar'; bar.hidden = true;
  bar.innerHTML =
    '<div class="v-video-tools">' +
      '<button class="v-bar-btn v-play-btn" id="btnVideoPlayPause" aria-label="Pausar"></button>' +
      '<button class="v-bar-btn v-play-btn v-mute-btn" id="btnVideoMute" aria-label="Silenciar" aria-pressed="false"></button>' +
      '<span class="v-bar-note" id="videoResumeNote"></span>' +
      '<span class="v-tools-sp"></span>' +
      '<button class="v-bar-btn" id="btnVideoRate" aria-label="Velocidade do vídeo">1x</button>' +
      '<button class="v-bar-btn" id="btnVideoLoop" aria-label="Repetir vídeo" aria-pressed="false">🔁 Repetir</button>' +
    '</div>' +
    '<div class="v-progress" id="videoProgress" role="slider" tabindex="0" aria-label="Posição do vídeo" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
      '<div class="v-progress-track"><div class="v-progress-fill" id="videoProgressFill"></div><div class="v-progress-knob" id="videoProgressKnob"></div></div>' +
    '</div>' +
    '<div class="v-video-time"><span id="videoTime">0:00 / 0:00</span></div>';
  const viewer = $('#viewer');
  if(viewer) viewer.appendChild(bar);
  // Toque nos controles nunca alterna a tela limpa.
  bar.addEventListener('pointerdown', (e)=>{ e.stopPropagation(); cancelPendingTap(); lastTap = 0; });
  bar.querySelector('#btnVideoPlayPause').onclick = ()=>{
    const v = $('#stage video'); if(!v) return;
    if(v.paused || v.ended){
      if(v.ended) { try{ v.currentTime = 0; }catch(e){} }
      const pr = v.play(); if(pr && pr.catch) pr.catch(()=>{});
    } else v.pause();
    syncVideoProgress(v);
  };
  bar.querySelector('#btnVideoMute').onclick = ()=>{
    const v = $('#stage video'); if(!v) return;
    v.muted = !(v.muted || v.volume === 0);
    if(!v.muted && v.volume === 0) v.volume = 1;
    syncVideoProgress(v);
  };
  // Seek: tocar ou arrastar na barrinha (o estado play/pause não muda).
  const prog = bar.querySelector('#videoProgress');
  let scrubbing = false;
  const seekTo = (e)=>{
    const v = $('#stage video');
    if(!v || !isFinite(v.duration) || v.duration <= 0) return;
    const r = prog.getBoundingClientRect();
    if(!r.width) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const t = ratio * v.duration;
    try{ v.currentTime = t; }catch(err){}
    syncVideoProgress(v, t);
  };
  prog.addEventListener('pointerdown', (e)=>{
    scrubbing = true;
    try{ prog.setPointerCapture(e.pointerId); }catch(err){}
    seekTo(e);
  });
  prog.addEventListener('pointermove', (e)=>{ if(scrubbing) seekTo(e); });
  const endScrub = ()=>{ scrubbing = false; syncVideoProgress(); };
  prog.addEventListener('pointerup', endScrub);
  prog.addEventListener('pointercancel', endScrub);
  prog.addEventListener('keydown', (e)=>{
    const v = $('#stage video'); if(!v) return;
    if(e.key === 'ArrowRight' || e.key === 'ArrowLeft'){
      e.preventDefault();
      const d = isFinite(v.duration) ? v.duration : 0;
      try{ v.currentTime = Math.min(d || 1e9, Math.max(0, (v.currentTime || 0) + (e.key === 'ArrowRight' ? 5 : -5))); }catch(err){}
      syncVideoProgress(v);
    }
  });
  bar.querySelector('#btnVideoRate').onclick = ()=>{
    const rates = [0.5, 1, 1.5, 2];
    videoRate = rates[(rates.indexOf(videoRate) + 1) % rates.length];
    const v = $('#stage video'); if(v) v.playbackRate = videoRate;
    syncVideoBar();
    toast('Velocidade: ' + String(videoRate).replace('.', ',') + 'x');
  };
  bar.querySelector('#btnVideoLoop').onclick = ()=>{
    videoLoop = !videoLoop;
    const v = $('#stage video'); if(v) v.loop = videoLoop;
    syncVideoBar();
    toast(videoLoop ? 'Repetir ligado.' : 'Repetir desligado.');
  };
  return bar;
}
function syncVideoBar(){
  const bar = $('#videoBar'); if(!bar) return;
  const rateBtn = bar.querySelector('#btnVideoRate');
  if(rateBtn) rateBtn.textContent = String(videoRate).replace('.', ',') + 'x';
  const loopBtn = bar.querySelector('#btnVideoLoop');
  if(loopBtn){
    loopBtn.classList.toggle('active', videoLoop);
    loopBtn.setAttribute('aria-pressed', videoLoop ? 'true' : 'false');
  }
}
function setupVideoExtras(v, it){
  const bar = ensureVideoBar();
  bar.hidden = false;
  syncVideoBar();
  syncVideoProgress(v);
  const note = bar.querySelector('#videoResumeNote');
  if(note) note.textContent = '';
  v.playbackRate = videoRate;
  v.loop = videoLoop;
  let lastSaved = 0;
  const resume = ()=>{
    const dur = v.duration || it.duration || 0;
    const pos = savedVideoPos(it.id);
    if(pos > 3 && (!dur || pos < dur - 5)){
      try{ v.currentTime = pos; }catch(e){}
      if(note) note.textContent = 'Continuando de ' + fmtDur(pos);
    } else if(pos){
      saveVideoPos(it.id, 0, dur); // perto do fim: começa do início
    }
    syncVideoProgress(v);
  };
  if(v.readyState >= 1) resume();
  else v.addEventListener('loadedmetadata', resume, {once:true});
  v.addEventListener('loadedmetadata', ()=>syncVideoProgress(v));
  v.addEventListener('durationchange', ()=>syncVideoProgress(v));
  v.addEventListener('play', ()=>syncVideoProgress(v));
  v.addEventListener('seeked', ()=>syncVideoProgress(v));
  v.addEventListener('timeupdate', ()=>{
    syncVideoProgress(v);
    const now = Date.now();
    if(now - lastSaved < 2000) return;
    lastSaved = now;
    saveVideoPos(it.id, v.currentTime || 0, v.duration || it.duration || 0);
  });
  v.addEventListener('pause', ()=>{ saveVideoPos(it.id, v.currentTime || 0, v.duration || it.duration || 0); syncVideoProgress(v); });
  v.addEventListener('ended', ()=>{ if(!v.loop) saveVideoPos(it.id, 0, v.duration || 0); syncVideoProgress(v); });
}
function hideVideoBar(){
  const bar = $('#videoBar');
  if(bar) bar.hidden = true;
}
function openViewer(idx, list, fromTrash){
  viewerList = list || null; viewerFromTrash = !!fromTrash;
  const l=currentList(); if(!l.length) return;
  viewerIndex=idx; zoom=1; panX=0; panY=0; rot=0; showViewerItem(l);
  const ve = $('#viewer'); ve.classList.remove('closing'); ve.classList.add('open'); document.body.style.overflow='hidden';
}
function showViewerItem(list){
  list = list || currentList();
  const it=list[viewerIndex]; if(!it) return;
  resetViewerChrome(); // mídia nova (abrir/trocar) sempre com a interface visível
  $('#btnFav').textContent = favs.has(it.id) ? '★ Favorito' : '☆ Favorito';
  updateFavHeart(it);
  const hideBtn=$('#btnHide'); if(hideBtn) hideBtn.textContent = hidden.has(it.id) ? '👁 Mostrar' : '🙈 Ocultar';
  // Item da Lixeira: sem "Ocultar" nem "Excluir" (já está na Lixeira);
  // aparece "Restaurar". Compartilhar e Favorito continuam valendo.
  const inTrash = trash.some(t=>t.id===it.id);
  if(hideBtn) hideBtn.style.display = inTrash ? 'none' : '';
  const delBtn=$('#btnDelete'); if(delBtn) delBtn.style.display = inTrash ? 'none' : '';
  const resBtn=$('#btnRestore'); if(resBtn) resBtn.style.display = inTrash ? '' : 'none';
  const editBtn=$('#btnEdit'); if(editBtn) editBtn.style.display = (it.type==='video' || inTrash) ? 'none' : '';
  const trimBtn=$('#btnTrim'); if(trimBtn) trimBtn.style.display = (it.type==='video' && !inTrash) ? '' : 'none';
  const vaultBtn=$('#btnVault'); if(vaultBtn) vaultBtn.style.display = (inTrash || (window.LuminaVault && LuminaVault.isVaulted(it.id))) ? 'none' : '';
  // Botões da 2.6.0: GIF só em vídeo; papel de parede e compartilhar
  // sem localização só em foto (e fora da Lixeira).
  const gifBtn=$('#btnGif'); if(gifBtn) gifBtn.style.display = (it.type==='video' && !inTrash) ? '' : 'none';
  const wpBtn=$('#btnWallpaper'); if(wpBtn) wpBtn.style.display = (it.type==='image' && !inTrash) ? '' : 'none';
  const cleanBtn=$('#btnShareClean'); if(cleanBtn) cleanBtn.style.display = (it.type==='image' && !inTrash) ? '' : 'none';
  if(it.type !== 'video') hideVideoBar();
  const stage=$('#stage');
  persistCurrentVideoPos(); // trocar de mídia guarda onde o vídeo parou
  const oldV=stage.querySelector('video'); if(oldV) oldV.pause();
  stage.innerHTML='';
  zoom=1; panX=0; panY=0; rot=0; lastTap=0;
  /* ---- Motor de zoom (v2.4.1) ----
     Origem da transformação FIXA no centro; a ancoragem no ponto focal
     (pinça/toque duplo/roda) é feita na matemática do pan. Recalcular
     transform-origin a cada movimento fazia a imagem pular e deslizar
     para longe dos dedos. Sem transição CSS durante gestos (a antiga
     transition de .12s brigava com cada atualização da pinça); a
     animação do toque duplo/botões é feita quadro a quadro aqui. */
  const ZMIN=1, ZMAX=5;
  /* Deslizar para baixo para fechar (2.5.0): deslocamento/escala extras
     somados à transformação enquanto o dedo arrasta em 1x. */
  let dismissY=0, dismissScale=1;
  const applyZoom=()=>{
    const el=stage.firstChild; if(!el || !el.style) return;
    el.style.transform=`translate(${panX}px, ${panY + dismissY}px) scale(${zoom * dismissScale}) rotate(${rot}deg)`;
  };
  stage._applyZoom=applyZoom;
  const clampPan=()=>{
    const el=stage.firstChild;
    if(zoom<=1 || !el || !el.offsetWidth){ if(zoom<=1){ panX=0; panY=0; } return; }
    const sr=stage.getBoundingClientRect();
    let w=el.offsetWidth*zoom, h=el.offsetHeight*zoom;
    if(rot%180!==0){ const t=w; w=h; h=t; }
    const maxX=Math.max(0,(w-sr.width)/2), maxY=Math.max(0,(h-sr.height)/2);
    panX=Math.max(-maxX,Math.min(maxX,panX)); panY=Math.max(-maxY,Math.min(maxY,panY));
  };
  // Atribuir DEPOIS da declaração: referenciar clampPan antes do const
  // lança ReferenceError (TDZ) e o visualizador nunca abria (v2.4.1).
  stage._clampPan=clampPan;
  /* Aplica novo zoom mantendo fixo na tela o ponto sob (cx,cy);
     sem cx/cy, ancora no centro da tela. */
  const setZoom=(z,cx,cy)=>{
    const nz=Math.min(ZMAX,Math.max(ZMIN,z));
    if(nz!==zoom){
      const sr=stage.getBoundingClientRect();
      const fx=(cx!=null?cx:sr.left+sr.width/2)-(sr.left+sr.width/2);
      const fy=(cy!=null?cy:sr.top+sr.height/2)-(sr.top+sr.height/2);
      panX=fx-(fx-panX)*(nz/zoom);
      panY=fy-(fy-panY)*(nz/zoom);
      zoom=nz;
    }
    clampPan(); applyZoom();
  };
  stage._setZoom=setZoom;
  /* Animação suave do zoom (ex.: voltar a 1x): interpola o zoom em
     escala logarítmica, ancorado no ponto focal, sem transição CSS. */
  let zoomAnim=null;
  const animateZoom=(target,cx,cy)=>{
    if(zoomAnim) cancelAnimationFrame(zoomAnim);
    const z0=zoom, t0=performance.now(), dur=220;
    const step=(now)=>{
      const k=Math.min(1,(now-t0)/dur), e=1-Math.pow(1-k,3);
      setZoom(z0*Math.pow(target/z0,e),cx,cy);
      zoomAnim = k<1 ? requestAnimationFrame(step) : null;
    };
    zoomAnim=requestAnimationFrame(step);
  };
  stage._animateZoom=animateZoom;
  fullSrc(it).then(src=>{
    if(it.type==='video'){
      const v=document.createElement('video'); v.controls=false; v.playsInline=true; v.src=src||''; v.style.maxHeight='100%';
      if(!src) v.outerHTML='';
      stage.appendChild(v); if(!src) stage.innerHTML='<p style="color:#94A3B8;padding:20px">Não foi possível abrir este vídeo. Verifique a permissão de mídia.</p>';
      else {
        setupVideoExtras(v, it);
        // Autoplay com som (a abertura veio de um toque); se o WebView
        // recusar, tenta mudo; se ainda recusar, o play da barra própria
        // fica para o usuário tocar — nunca trava a tela.
        const p=v.play(); if(p && p.catch) p.catch(()=>{ v.muted=true; syncVideoProgress(v); const q=v.play(); if(q && q.catch) q.catch(()=>{}); });
      }
    } else {
      const img=document.createElement('img'); img.src=src||''; img.alt=it.name; stage.appendChild(img);
      if(!src) stage.innerHTML='<p style="color:#94A3B8;padding:20px">Não foi possível abrir esta foto. Verifique a permissão de mídia.</p>';
    }
    applyZoom();
  });
  // Gestos (Pointer Events, um sistema só): pinça amplia ancorada no
  // ponto entre os dedos e arrasta junto; 1 dedo arrasta quando
  // ampliado; em 1x, deslize horizontal troca de item e deslize para
  // BAIXO fecha o visualizador (a mídia acompanha o dedo e o fundo
  // clareia); toque duplo favorita com coração (2.5.0 — o zoom é só na
  // pinça). Segundo dedo cancela deslize/fechar; sair um dedo da pinça
  // reancora o arrasto sem salto; pointercancel é tratado igual a
  // soltar, nada fica preso. Os controles do vídeo (barra própria) têm
  // pointer-events só nos botões/barrinha e param a propagação, então
  // gestos neles nunca chegam aqui; no degradê em volta, valem como
  // gesto na mídia.
  const pointers=new Map();
  let sx=0, sy=0, lx=0, ly=0, moved=0, downAt=0, hadPinch=false;
  let pinchD0=0, pinchZoom0=1, pinchMid=null;
  let axisLock=null; // null | 'h' (trocar item) | 'dismiss' (fechar)
  const viewerEl=$('#viewer');
  const resetDismiss=(animate)=>{
    dismissY=0; dismissScale=1;
    if(viewerEl) viewerEl.style.background='';
    const el=stage.firstChild;
    if(el && el.style && animate){
      el.style.transition='transform .3s cubic-bezier(.34,1.3,.44,1)';
      if(viewerEl){ viewerEl.style.transition='background .3s ease'; setTimeout(()=>{ viewerEl.style.transition=''; }, 320); }
      applyZoom();
      setTimeout(()=>{ if(el.style) el.style.transition=''; }, 320);
    } else applyZoom();
  };
  const midOf=()=>{ const p=[...pointers.values()]; return {x:(p[0].x+p[1].x)/2, y:(p[0].y+p[1].y)/2}; };
  const distOf=()=>{ const p=[...pointers.values()]; return Math.hypot(p[0].x-p[1].x, p[0].y-p[1].y); };
  stage.onpointerdown=(e)=>{
    if(zoomAnim){ cancelAnimationFrame(zoomAnim); zoomAnim=null; }
    try{ stage.setPointerCapture(e.pointerId); }catch(_){}
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.size===1){
      sx=lx=e.clientX; sy=ly=e.clientY; moved=0; downAt=Date.now(); hadPinch=false; axisLock=null;
    }
    else if(pointers.size===2){
      cancelPendingTap(); lastTap=0; // pinça nunca alterna a interface
      hadPinch=true; pinchD0=distOf(); pinchZoom0=zoom; pinchMid=midOf();
      if(axisLock==='dismiss') resetDismiss(false);
      axisLock=null;
    }
  };
  stage.onpointermove=(e)=>{
    if(!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.size===2 && pinchD0>0){
      e.preventDefault();
      const mid=midOf();
      panX+=mid.x-pinchMid.x; panY+=mid.y-pinchMid.y; pinchMid=mid;
      setZoom(pinchZoom0*distOf()/pinchD0, mid.x, mid.y);
    } else if(pointers.size===1){
      const dx=e.clientX-lx, dy=e.clientY-ly; lx=e.clientX; ly=e.clientY;
      moved=Math.max(moved, Math.abs(e.clientX-sx)+Math.abs(e.clientY-sy));
      if(moved>12){ cancelPendingTap(); lastTap=0; } // arrasto/pan/deslize não é toque
      if(zoom>1){ e.preventDefault(); panX+=dx; panY+=dy; clampPan(); applyZoom(); }
      else {
        const tx=e.clientX-sx, ty=e.clientY-sy;
        if(!axisLock && Math.max(Math.abs(tx),Math.abs(ty))>14){
          axisLock = (ty>0 && Math.abs(ty)>Math.abs(tx)) ? 'dismiss' : 'h';
        }
        if(axisLock==='dismiss'){
          e.preventDefault();
          dismissY=Math.max(0, ty);
          dismissScale=Math.max(.82, 1 - dismissY/1400);
          if(viewerEl) viewerEl.style.background='rgba(0,0,0,'+Math.max(.25, 1 - dismissY/420)+')';
          applyZoom();
        }
      }
    }
  };
  const endPointer=(e,cancelled)=>{
    if(!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if(pointers.size===1){ // saiu um dedo da pinça: reancora sem salto
      const p=[...pointers.values()][0]; sx=lx=p.x; sy=ly=p.y; moved=0; pinchD0=0; axisLock=null; return;
    }
    if(pointers.size>0) return;
    pinchD0=0; pinchMid=null;
    const wasDismiss = axisLock==='dismiss';
    axisLock=null;
    if(wasDismiss){
      const dy=e.clientY-sy;
      const vel = dy / Math.max(1, Date.now()-downAt);
      if(!cancelled && (dy>110 || (dy>48 && vel>0.55))){
        closeViewer();
      } else resetDismiss(true);
      return;
    }
    if(zoom<1.05 && zoom>1){ animateZoom(1); return; }
    if(cancelled || hadPinch) return;
    if(moved<12 && Date.now()-downAt<350){
      if(isViewerMenuOpen()){ cancelPendingTap(); lastTap=0; return; } // toque só fecha o menu ⋮
      const now=Date.now();
      if(now-lastTap<300){
        // Toque duplo: favorita e cancela o toque simples pendente,
        // para a interface não piscar nem mudar de estado.
        lastTap=0; cancelPendingTap(); toggleFavCurrent(true);
      } else {
        lastTap=now; cancelPendingTap();
        pendingTapTimer=setTimeout(()=>{
          pendingTapTimer=null; lastTap=0;
          const ve=$('#viewer');
          if(ve && ve.classList.contains('open')) setViewerChrome(!viewerChromeHidden);
        }, 300);
      }
    } else if(zoom===1){
      const dx=e.clientX-sx, dy=e.clientY-sy;
      if(Math.abs(dx)>60 && Math.abs(dx)>Math.abs(dy)) navViewer(dx<0?1:-1);
    }
  };
  stage.onpointerup=(e)=>endPointer(e,false);
  stage.onpointercancel=(e)=>endPointer(e,true);
  // Roda do mouse (navegador/desktop): zoom centrado no cursor.
  stage.onwheel=(e)=>{ e.preventDefault(); setZoom(zoom*(e.deltaY<0?1.15:1/1.15), e.clientX, e.clientY); };
}
function navViewer(dir){ const list=currentList(); if(!list.length) return; viewerIndex=(viewerIndex+dir+list.length)%list.length; zoom=1; panX=0; panY=0; rot=0; showViewerItem(list); }
/* Menu ⋮ do visualizador: as ações da antiga barra de baixo vivem nele. */
function isViewerMenuOpen(){ const m=$('#viewerMenu'); return !!(m && m.classList.contains('open')); }
function closeViewerMenu(){ const m=$('#viewerMenu'); if(m) m.classList.remove('open'); }
function toggleViewerMenu(e){ if(e) e.stopPropagation(); const m=$('#viewerMenu'); if(m) m.classList.toggle('open'); }
let viewerClosing=false;
function closeViewer(){
  if(viewerClosing) return;
  cancelPendingTap(); lastTap=0;
  closeViewerMenu(); stopSlideshow();
  const ve=$('#viewer');
  persistCurrentVideoPos();
  hideVideoBar();
  const v=$('#stage video'); if(v) v.pause();
  const fromTrash=viewerFromTrash; viewerFromTrash=false; viewerList=null;
  const finish=()=>{ viewerClosing=false; ve.classList.remove('open','closing'); setViewerChrome(false); ve.style.background=''; document.body.style.overflow=''; const st=$('#stage'); if(st) st.innerHTML=''; if(fromTrash){ renderTrashList(); const m=$('#trashModal'); if(m) m.classList.add('open'); } };
  if(!ve.classList.contains('open')){ finish(); return; }
  viewerClosing=true; ve.classList.add('closing');
  setTimeout(finish, 190);
}
/* ---------- Apresentação de slides ---------- */
function stopSlideshow(){ if(slideTimer){ clearInterval(slideTimer); slideTimer=null; } const b=$('#btnSlides'); if(b) b.textContent='▶ Slides'; }
function toggleSlideshow(){
  const b=$('#btnSlides');
  if(slideTimer){ stopSlideshow(); return; }
  slideTimer=setInterval(()=>{ if(!$('#viewer').classList.contains('open')){ stopSlideshow(); return; } navViewer(1); },3000);
  if(b) b.textContent='⏸ Slides';
}
/* Ocultar/mostrar na grade (só a exibição — o arquivo continua no aparelho). */
function toggleHideCurrent(){
  const it=currentItem(); if(!it) return;
  if(hidden.has(it.id)){ hidden.delete(it.id); toast('Mostrando "'+it.name+'" na grade novamente.'); }
  else { hidden.add(it.id); toast('"'+it.name+'" ocultado. Veja em Biblioteca → Ocultos.'); }
  saveHidden(); closeViewer(); render();
}
function currentItem(){ return currentList()[viewerIndex]; }

/* ---------- Ações ---------- */
/* Compartilhar: 1) plugin nativo shareMedia (Intent do Android via FileProvider —
   abre o seletor do sistema); 2) plugin Capacitor Share com CAMINHOS reais de
   arquivo; 3) Web Share API com arquivos (só no navegador). O download só
   acontece se tudo falhar — e só aí aparece o aviso de indisponível. */
const MAX_SHARE_BASE64 = 25 * 1024 * 1024; // importados: base64 só até 25 MB
function blobToBase64(blob){
  return new Promise((res, rej)=>{
    const r = new FileReader();
    r.onload = ()=>{ const s = String(r.result || ''); res(s.includes(',') ? s.split(',')[1] : s); };
    r.onerror = ()=>rej(r.error || new Error('leitura do arquivo'));
    r.readAsDataURL(blob);
  });
}
/* Trava contra toque duplo: enquanto um compartilhamento está em andamento
   (seletor aberto), outro toque não dispara um segundo shareItems — o
   plugin Capacitor rejeitaria com "Can't share while sharing is in
   progress" e o fluxo cairia no aviso falso. */
let shareInFlight = false;
async function shareItems(list){
  if(!list.length) return;
  if(shareInFlight) return;
  shareInFlight = true;
  /* "O seletor abriu": se QUALQUER tentativa abrir o compartilhamento do
     sistema, o trabalho está feito — não há toast nem download, mesmo que
     a promessa daquele passo depois rejeite. O plugin Capacitor Share, por
     exemplo, rejeita com "Share canceled" quando o usuário compartilha e
     volta: o seletor devolve RESULT_CANCELED mesmo com o arquivo enviado.
     Só chega ao download + aviso se NENHUM seletor abriu. */
  let shareOpened = false;
  try{
    const plugin = LuminaMedia();
    lastShareError = '';
    // 1) Nativo: URIs do MediaStore vão direto; importados vão em base64 (até 25 MB).
    if(plugin && plugin.shareMedia){
      try{
        const items = [];
        for(const it of list){
          if(it.source==='mediastore' && it.uri){
            items.push({uri: it.uri, name: it.name, mime: it.mime || ''});
          } else if(it.blobUrl){
            const blob = await fetch(it.blobUrl).then(r=>r.blob()).catch(()=>null);
            if(!blob || blob.size > MAX_SHARE_BASE64) continue;
            items.push({name: it.name, mime: blob.type || it.mime || '', base64: await blobToBase64(blob)});
          }
        }
        if(items.length){ await plugin.shareMedia({items}); shareOpened = true; updateFooter(); return; }
        if(!lastShareError) lastShareError = 'nativo: nenhum item válido para compartilhar';
      }catch(e){ lastShareError = 'nativo: ' + shareErrMsg(e); console.warn('Lumina: shareMedia nativo falhou', e); }
    } else if(!lastShareError) {
      lastShareError = 'nativo: plugin LuminaMedia ausente';
    }
    // 2) Capacitor Share com 'file://' + CAMINHO real de arquivo (nunca só o
    // nome e nunca o caminho absoluto puro — o plugin espera URLs file://).
    const sp = SharePlugin();
    if(sp){
      try{
        const paths = [];
        for(const it of list){
          if(it.source==='mediastore' && plugin && plugin.getFile){
            try{ const r = await plugin.getFile({uri: it.uri}); const p = r.path || r.filePath || ''; if(p) paths.push('file://' + p); }catch(e){}
          }
        }
        if(paths.length){
          await sp.share({title:'Lumina Galeria', text:'Compartilhado da Lumina Galeria', files: paths});
          shareOpened = true; lastShareError = ''; updateFooter(); return;
        }
        // Sem caminhos não chegou a tentar: mantém o erro do passo anterior.
        if(!lastShareError) lastShareError = 'Share: nenhum caminho de arquivo obtido';
      }catch(e){
        const msg = shareErrMsg(e);
        if(/cancel/i.test(msg)){
          // O seletor ABRIU e o usuário compartilhou (ou dispensou): o
          // plugin Capacitor devolve o RESULT_CANCELED do seletor como
          // "Share canceled" mesmo quando o arquivo foi enviado. Não é
          // falha — não há download nem aviso.
          shareOpened = true; lastShareError = ''; updateFooter(); return;
        }
        lastShareError = 'Share: ' + msg; console.warn('Lumina: Share do Capacitor falhou', e);
      }
    } else if(!lastShareError) {
      lastShareError = 'Share: plugin Share ausente';
    }
    // 3) Web Share API com arquivos (navegador — no WebView do Android não existe).
    try{
      const files = [];
      for(const it of list){
        let blob = null;
        if(it.blobUrl){ blob = await fetch(it.blobUrl).then(r=>r.blob()).catch(()=>null); }
        else if(it.source==='mediastore'){ const src = await fullSrc(it); if(src) blob = await fetch(src).then(r=>r.blob()).catch(()=>null); }
        if(blob) files.push(new File([blob], it.name, {type: blob.type || it.mime || 'application/octet-stream'}));
      }
      if(files.length && navigator.canShare && navigator.canShare({files})){ await navigator.share({files, title:'Lumina Galeria'}); shareOpened = true; lastShareError = ''; updateFooter(); return; }
      if(!lastShareError) lastShareError = 'Web Share: indisponível neste aparelho';
    }catch(e){
      if(String(e && (e.name || e.message || e)).includes('Abort')){ shareOpened = true; lastShareError = ''; updateFooter(); return; }
      lastShareError = 'Web Share: ' + shareErrMsg(e);
    }
    // 4) Só chega aqui se NENHUM seletor abriu: baixa o primeiro arquivo e
    // o toast diz o motivo real da falha.
    if(shareOpened) return;
    try{
      const it = list[0]; const src = await fullSrc(it);
      if(src){ const a = document.createElement('a'); a.href = src; a.download = it.name; a.click(); }
    }catch(e){}
    toast('Não foi possível compartilhar: ' + (lastShareError || 'erro desconhecido') + ' — arquivo baixado.');
    updateFooter();
  } finally {
    shareInFlight = false;
  }
}
/* Excluir move para a Lixeira (30 dias, com restauração) — não apaga de vez. */
async function deleteItems(list){
  if(!list.length) return;
  if(!confirm('Mover '+list.length+' item(ns) para a Lixeira? Dá para restaurar em até 30 dias.')) return;
  for(const it of list){
    if(!trashHas(it)) trash.push({id:it.id,name:it.name,type:it.type,mime:it.mime,size:it.size,date:it.date,width:it.width,height:it.height,duration:it.duration,album:it.album,source:it.source,uri:it.uri,path:it.path||'',deletedAt:Date.now()});
    if(it.source==='imported'){
      // Importado: mantém o arquivo no IndexedDB marcado como na Lixeira,
      // para poder restaurar depois.
      try{ const recs=await idbAll(); const rec=recs.find(r=>r.id===it.id); if(rec){ rec.trashed=true; await idbPut(rec); } }catch(e){}
      if(blobUrls.has(it.id)){ URL.revokeObjectURL(blobUrls.get(it.id)); blobUrls.delete(it.id); }
    }
    items=items.filter(x=>x.id!==it.id); favs.delete(it.id);
    if(window.LuminaVault) LuminaVault.removeFromVault([it.id]);
    albums.forEach(a=>a.itemIds=a.itemIds.filter(id=>id!==it.id));
  }
  saveTrash(); saveFavs(); saveAlbums(); saveCachedIndex(); selected.clear(); selecting=false; closeViewer(); render(); toast('Movido para a Lixeira.');
}

/* ---------- Lixeira (30 dias) ---------- */
function trashDaysLeft(t){
  if(!t || !t.deletedAt) return TRASH_DAYS;
  return Math.max(0, TRASH_DAYS - Math.floor((Date.now()-t.deletedAt)/(24*3600*1000)));
}
/* Rótulo honesto dos dias restantes (2.6.0): item antigo sem data de
   exclusão registrada não ganha data inventada — a contagem dele
   começa a ser registrada a partir de agora (ver purgeExpiredTrash). */
function trashDaysLabel(t){
  if(!t || !t.deletedAt) return 'apaga em até ' + TRASH_DAYS + ' dias (data não registrada)';
  const d = trashDaysLeft(t);
  const approx = t.deletedAtApprox ? '≈ ' : '';
  if(d <= 0) return approx + 'apaga hoje';
  if(d === 1) return approx + 'apaga amanhã';
  return approx + 'apaga em ' + d + ' dias';
}
/* Apaga de verdade do aparelho (MediaStore) ou do IndexedDB (importado).
   Devolve 'deleted' | 'canceled' | 'failed'. NÃO mostra toast: quem chama
   decide a mensagem (sempre uma só). Se o usuário cancelar a confirmação
   do sistema, o item continua na Lixeira. */
async function deletePermanently(entry){
  const plugin=LuminaMedia();
  if(entry.source==='mediastore' && plugin && plugin.deleteMedia){
    try{
      const r=await plugin.deleteMedia({uri:entry.uri});
      if(r && r.userCanceled) return 'canceled';
      if(r && r.needsConfirmation) return 'failed';
      // deleted:true, ou deleted:false porque o arquivo já não existia:
      // nos dois casos não há mais nada para excluir.
    }catch(e){ return 'failed'; }
  }
  if(entry.source==='imported'){ try{ await idbDel(entry.id); }catch(e){ return 'failed'; } if(blobUrls.has(entry.id)){ URL.revokeObjectURL(blobUrls.get(entry.id)); blobUrls.delete(entry.id); } }
  trash = trash.filter(t=>t.id!==entry.id);
  saveTrash();
  return 'deleted';
}
/* Exclui itens da galeria (MediaStore) em lotes de até 50 — pedir a
   exclusão de centenas de arquivos de uma vez (250 na Lixeira) fazia o
   pedido ao sistema falhar e nada era excluído. Se um lote falhar, tenta
   pedaços de 10 e, por último, um a um — assim um arquivo problemático
   não trava todos os outros. Devolve {canceled, error}: canceled=true se
   o usuário cancelou um diálogo do sistema (para tudo na hora); error é
   o motivo real da última falha, para o toast não ser genérico. Remove
   da Lixeira só o que foi excluído de fato. */
async function deleteSysItemsBatched(sysItems){
  const plugin=LuminaMedia();
  let lastError='';
  const removeGone=(goneUris)=>{
    const gone=new Set(Array.isArray(goneUris) ? goneUris : []);
    for(const t of sysItems){ if(gone.has(t.uri)) trash=trash.filter(x=>x.id!==t.id); }
  };
  async function tryBatch(chunk){
    const r=await plugin.deleteMediaBatch({uris: chunk.map(t=>t.uri)});
    if(r && r.canceled) return 'canceled';
    removeGone(r && r.deletedUris);
    return 'ok';
  }
  if(!plugin || !plugin.deleteMediaBatch){
    for(const t of [...sysItems]){
      const s=await deletePermanently(t);
      if(s==='canceled') return {canceled:true,error:''};
      if(s==='failed') lastError='exclusão individual falhou';
    }
    return {canceled:false,error:lastError};
  }
  for(let i=0;i<sysItems.length;i+=50){
    const chunk=sysItems.slice(i,i+50);
    try{
      if(await tryBatch(chunk)==='canceled') return {canceled:true,error:''};
    }catch(e){
      lastError=(e && e.message) ? e.message : String(e);
      for(let j=0;j<chunk.length;j+=10){
        const sub=chunk.slice(j,j+10);
        try{
          if(await tryBatch(sub)==='canceled') return {canceled:true,error:''};
        }catch(e2){
          lastError=(e2 && e2.message) ? e2.message : String(e2);
          for(const t of sub){
            if(!trash.some(x=>x.id===t.id)) continue;
            const s=await deletePermanently(t);
            if(s==='canceled') return {canceled:true,error:''};
          }
        }
      }
    }
  }
  return {canceled:false,error:lastError};
}
/* Na abertura, apaga de vez o que passou de 30 dias na Lixeira. */
async function purgeExpiredTrash(){
  const limit=TRASH_DAYS*24*3600*1000, now=Date.now();
  // Item antigo sem data registrada: a contagem de 30 dias começa
  // agora (marcado como aproximado), em vez de apagar sem aviso.
  let stamped = false;
  for(const t of trash){ if(!t.deletedAt){ t.deletedAt = now; t.deletedAtApprox = true; stamped = true; } }
  if(stamped) saveTrash();
  const expired = trash.filter(t=>now - t.deletedAt > limit);
  if(!expired.length) return;
  // Galeria: lotes com diálogo do sistema (limpeza automática, sem
  // toast). Importados: um a um no IndexedDB. Se o usuário cancelar,
  // os itens ficam na Lixeira — não somem sem ser excluídos.
  const sysItems=expired.filter(t=>t.source==='mediastore' && t.uri);
  await deleteSysItemsBatched(sysItems);
  for(const t of expired.filter(t=>t.source!=='mediastore' || !t.uri)){ await deletePermanently(t); }
  saveTrash();
}
async function restoreTrashItem(entry){
  trash = trash.filter(t=>t.id!==entry.id); saveTrash();
  if(entry.source==='imported'){
    try{ const recs=await idbAll(); const rec=recs.find(r=>r.id===entry.id); if(rec){ rec.trashed=false; await idbPut(rec); } }catch(e){}
    await loadImported();
  }
  render(); renderTrashList();
  if(entry.source==='mediastore') await ensurePermissionsAndScan();
  toast('"'+entry.name+'" restaurado.');
}
let emptyTrashInFlight=false;
async function emptyTrash(){
  if(!trash.length || emptyTrashInFlight) return;
  if(!confirm('Esvaziar a Lixeira? Os '+trash.length+' item(ns) serão excluídos de vez.')) return;
  emptyTrashInFlight=true;
  try{
    const sysItems=trash.filter(t=>t.source==='mediastore' && t.uri);
    const impItems=trash.filter(t=>t.source!=='mediastore' || !t.uri);
    // Lotes de até 50 por diálogo do sistema (250 de uma vez falhava).
    const {canceled,error}=await deleteSysItemsBatched(sysItems);
    if(!canceled){
      for(const t of [...impItems]){ await deletePermanently(t); }
    }
    saveTrash();
    renderTrashList(); render();
    // Um único toast, sempre: nunca um por arquivo. Se sobrar item, o
    // motivo real da falha vai junto para dar para diagnosticar.
    if(canceled) toast('Exclusão cancelada — os arquivos continuam na Lixeira.');
    else if(trash.length) toast('Não foi possível excluir '+trash.length+' item(ns)'+(error?(' ('+error+')'):'')+' — continuam na Lixeira.');
    else toast('Lixeira esvaziada.');
  } finally { emptyTrashInFlight=false; }
}
/* Importado na Lixeira: o blob vive no IndexedDB — recria o blobUrl em
   memória para ver o arquivo (nunca salvo: saveTrash tira o blobUrl). */
async function ensureTrashBlob(entry){
  if(entry.source!=='imported' || entry.blobUrl) return entry.blobUrl || '';
  try{
    const recs=await idbAll(); const rec=recs.find(r=>r.id===entry.id);
    if(rec && rec.blob){ const url=URL.createObjectURL(rec.blob); blobUrls.set(entry.id,url); entry.blobUrl=url; return url; }
  }catch(e){}
  return '';
}
/* Abre um item da Lixeira no visualizador, navegando só entre os itens
   da Lixeira (na mesma ordem da lista); ao fechar, volta para a Lixeira. */
async function openTrashItem(entry){
  const sorted=[...trash].sort((a,b)=>b.deletedAt-a.deletedAt);
  const idx=sorted.findIndex(x=>x.id===entry.id);
  if(idx<0) return;
  await ensureTrashBlob(entry);
  const m=$('#trashModal'); if(m) m.classList.remove('open');
  openViewer(idx, sorted, true);
}
function renderTrashList(){
  const el=$('#trashList'); if(!el) return;
  const cnt=$('#trashCount'); if(cnt) cnt.textContent = trash.length ? trash.length+' item(ns) — excluídos de vez após 30 dias.' : 'A Lixeira está vazia.';
  el.innerHTML='';
  if(!trash.length) return;
  for(const t of [...trash].sort((a,b)=>b.deletedAt-a.deletedAt)){
    const row=document.createElement('div'); row.className='trash-row';
    row.innerHTML=`<span class="t-thumb"><span class="t-ico">${t.type==='video'?'🎬':'🖼️'}</span></span><span class="t-info"><strong>${esc(t.name)}</strong><small>${t.deletedAt ? 'Excluído em ' + fmtDate(t.deletedAt) + ' • ' : ''}<span class="t-days">${esc(trashDaysLabel(t))}</span></small></span>`;
    // Miniatura do arquivo (ele ainda existe até a exclusão definitiva);
    // o emoji fica como fallback enquanto carrega ou se falhar.
    (async()=>{
      try{
        await ensureTrashBlob(t);
        const src=await thumbFor(t);
        if(src){ const im=document.createElement('img'); im.src=src; im.alt=t.name; const th=row.querySelector('.t-thumb'); if(th){ th.innerHTML=''; th.appendChild(im); } }
      }catch(e){}
    })();
    // Tocar na linha (fora dos botões) abre o arquivo no visualizador.
    row.onclick=(e)=>{ if(e.target.closest('button')) return; openTrashItem(t); };
    const rb=document.createElement('button'); rb.className='btn'; rb.textContent='Restaurar'; rb.onclick=()=>restoreTrashItem(t);
    const db=document.createElement('button'); db.className='btn danger'; db.textContent='Excluir de vez'; db.onclick=async()=>{ if(!confirm('Excluir "'+t.name+'" definitivamente?')) return; const s=await deletePermanently(t); renderTrashList(); render(); if(s==='canceled') toast('Exclusão cancelada.'); else if(s==='failed') toast('Não foi possível excluir "'+t.name+'".'); };
    row.appendChild(rb); row.appendChild(db);
    el.appendChild(row);
  }
}
function openTrash(){ renderTrashList(); const m=$('#trashModal'); if(m) m.classList.add('open'); }
function showDetails(it){
  if(!it) return;
  const rows=[['Nome',it.name],['Tipo',it.type==='video'?'Vídeo':'Foto'],['Álbum',it.album||'—'],['Data',fmtDate(it.date)],['Tamanho',fmtSize(it.size)],['Resolução',it.width&&it.height?it.width+' × '+it.height+' px':'—'],['Duração',it.duration?fmtDur(it.duration):'—'],['Origem',it.source==='mediastore'?'Galeria do sistema':it.source==='imported'?'Importado':'—'],['Formato',it.mime||'—']];
  $('#detailsBody').innerHTML=rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  $('#detailsModal').classList.add('open');
}

/* ---------- Menu ⋮ da tela inicial (2.4.0) ----------
   Configurações e ações secundárias no canto superior: atualizar a
   galeria, importar arquivos e Sobre (com a versão). As funções da
   Biblioteca continuam onde estavam. */
function isHomeMenuOpen(){ const m=$('#homeMenu'); return !!(m && m.classList.contains('open')); }
function closeHomeMenu(){ const m=$('#homeMenu'); if(m) m.classList.remove('open'); }
function setupHomeMenu(){
  const btn=$('#btnHomeMenu'), menu=$('#homeMenu');
  if(!btn || !menu) return;
  btn.onclick=(e)=>{ e.stopPropagation(); menu.classList.toggle('open'); };
  menu.addEventListener('click',(e)=>{ if(e.target.closest('.accent-dot')) return; if(e.target.closest('button')) closeHomeMenu(); });
  document.addEventListener('click',(e)=>{
    if(!isHomeMenuOpen()) return;
    if(e.target.closest('#homeMenu') || e.target.closest('#btnHomeMenu')) return;
    closeHomeMenu();
  });
  const refresh=$('#btnMenuRefresh');
  if(refresh) refresh.onclick=()=>{ if(isNative()) ensurePermissionsAndScan(); else toast('Atualização automática só no app Android.'); };
  const imp=$('#btnMenuImport');
  if(imp) imp.onclick=()=>{ const fi=$('#fileInput'); if(fi) fi.click(); };
  const about=$('#btnMenuAbout');
  if(about) about.onclick=()=>toast('Lumina Galeria v' + APP_VERSION);
}
/* ---------- Inicialização ---------- */
async function init(){
  // Importar continua só pelo botão "Importar arquivos" do estado vazio;
  // Atualizar não precisa de botão (o app reescaneia sozinho ao abrir e ao
  // voltar ao primeiro plano); selecionar é só segurando na imagem
  // (toque longo) na grade.
  const fileInput=$('#fileInput'); if(fileInput) fileInput.onchange=(e)=>{ importFiles(e.target.files); e.target.value=''; };
  $$('.filter-chip[data-filter]').forEach(c=>c.addEventListener('click',()=>{ setFilter(c.dataset.filter); pageTarget=PAGE_SIZE; render(); }));
  $('#btnCancelSel').onclick=()=>{ selecting=false; selected.clear(); render(); };
  // Navegação inferior (Fotos / Coleções / Pesquisa / Biblioteca) e a
  // pílula de busca do topo, que abre a aba Pesquisa com o campo focado.
  $$('.nav-item').forEach(b=>b.addEventListener('click',()=>switchTab(b.dataset.tab)));
  const pill=$('#searchPill'); if(pill) pill.onclick=()=>switchTab('pesquisa',{focus:true});
  setupHomeMenu();
  renderAccentDots();
  applyAccent(accentId);
  setupScrubber();
  moveNavPill();
  window.addEventListener('resize', moveNavPill);
  setTimeout(moveNavPill, 60);
  setupTrim();
  $$('.edit-chip').forEach(c=>c.addEventListener('click',()=>{ editFilter=c.dataset.editfilter; renderEditTab(); }));
  $$('.search-chip').forEach(c=>c.addEventListener('click',()=>applySearchChip(c)));
  const closeTrash=$('#btnCloseTrash'); if(closeTrash) closeTrash.onclick=()=>{ const m=$('#trashModal'); if(m) m.classList.remove('open'); };
  const trashModal=$('#trashModal'); if(trashModal) trashModal.onclick=(e)=>{ if(e.target.id==='trashModal') e.target.classList.remove('open'); };
  const emptyBtn=$('#btnEmptyTrash'); if(emptyBtn) emptyBtn.onclick=()=>emptyTrash();
  $('#btnShareSel').onclick=()=>shareItems(items.filter(x=>selected.has(x.id)));
  $('#btnFavSel').onclick=()=>{ const ids=[...selected]; ids.forEach(id=>favs.has(id)?favs.delete(id):favs.add(id)); saveFavs(); selected.clear(); selecting=false; if(filter==='fav') render(); else ids.forEach(updateTileState); updateSelectBar(); toast('Favoritos atualizados.'); };
  $('#btnVaultSel').onclick=()=>{ if(window.LuminaVault) LuminaVault.moveSelectedToVault(); };
  $('#btnDelSel').onclick=()=>deleteItems(items.filter(x=>selected.has(x.id)));
  let searchTimer=null;
  $('#search').oninput=(e)=>{
    const v=e.target.value;
    clearTimeout(searchTimer);
    searchTimer=setTimeout(()=>{ query=v; pageTarget=PAGE_SIZE; render(); }, 180);
  };
  $('#search').addEventListener('keydown',(e)=>{ if(e.key==='Enter'){ e.preventDefault(); switchTab('fotos'); } });
  $('#sort').onchange=(e)=>{ sortKey=e.target.value; pageTarget=PAGE_SIZE; render(); };
  $('#btnCancelAlbum').onclick=()=>$('#albumModal').classList.remove('open');
  $('#btnSaveAlbum').onclick=()=>{ const name=$('#albumName').value.trim(); if(!name){ toast('Digite um nome para o álbum.'); return; } albums.push({id:'al:'+Date.now(), name, itemIds:[...selected]}); saveAlbums(); $('#albumName').value=''; $('#albumModal').classList.remove('open'); selected.clear(); selecting=false; render(); toast('Álbum "'+name+'" criado.'); };
  $('#btnCloseDetails').onclick=()=>$('#detailsModal').classList.remove('open');
  $('#detailsModal').onclick=(e)=>{ if(e.target.id==='detailsModal') e.target.classList.remove('open'); };
  $('#albumModal').onclick=(e)=>{ if(e.target.id==='albumModal') e.target.classList.remove('open'); };
  $('#btnCloseViewer').onclick=closeViewer;
  // Menu ⋮ do visualizador: abre/fecha, fecha ao escolher uma ação ou
  // ao tocar fora dele (o botão ⋮ para a propagação do clique).
  const menuBtn=$('#btnViewerMenu'); if(menuBtn) menuBtn.onclick=(e)=>toggleViewerMenu(e);
  const viewerMenu=$('#viewerMenu');
  if(viewerMenu) viewerMenu.addEventListener('click',(e)=>{ if(e.target.closest('button')) closeViewerMenu(); });
  // Toque em botão/menu do visualizador nunca alterna a tela limpa —
  // e cancela um toque simples pendente na mídia.
  const vTop=document.querySelector('.v-top');
  if(vTop) vTop.addEventListener('pointerdown',()=>{ cancelPendingTap(); lastTap=0; });
  if(viewerMenu) viewerMenu.addEventListener('pointerdown',()=>{ cancelPendingTap(); lastTap=0; });
  document.addEventListener('click',(e)=>{
    if(!isViewerMenuOpen()) return;
    if(e.target.closest('#viewerMenu') || e.target.closest('#btnViewerMenu')) return;
    closeViewerMenu();
  });
  $('#btnPrev').onclick=()=>navViewer(-1);
  $('#btnNext').onclick=()=>navViewer(1);
  const rotBtn=$('#btnRotate'); if(rotBtn) rotBtn.onclick=()=>{ rot=(rot+90)%360; const st=$('#stage'); if(st._clampPan) st._clampPan(); if(st._applyZoom) st._applyZoom(); };
  const hideBtn=$('#btnHide'); if(hideBtn) hideBtn.onclick=()=>toggleHideCurrent();
  const vaultBtn=$('#btnVault'); if(vaultBtn) vaultBtn.onclick=()=>{ if(window.LuminaVault) LuminaVault.moveCurrentToVault(); };
  const slidesBtn=$('#btnSlides'); if(slidesBtn) slidesBtn.onclick=()=>toggleSlideshow();
  $('#btnFav').onclick=()=>toggleFavCurrent(true);
  const heartBtn=$('#btnFavHeart'); if(heartBtn) heartBtn.onclick=()=>toggleFavCurrent(true);
  const trimBtn=$('#btnTrim'); if(trimBtn) trimBtn.onclick=()=>{ const it=currentItem(); if(it) openTrim(it); };
  $('#btnShare').onclick=()=>{ const it=currentItem(); if(it) shareItems([it]); };
  // Compartilhar do topo (2.7.0): mesma função do item do menu ⋮.
  const shareTopBtn=$('#btnShareTop'); if(shareTopBtn) shareTopBtn.onclick=()=>{ const it=currentItem(); if(it) shareItems([it]); };
  $('#btnDetails').onclick=()=>showDetails(currentItem());
  $('#btnDelete').onclick=()=>{ const it=currentItem(); if(it) deleteItems([it]); };
  const resBtn=$('#btnRestore'); if(resBtn) resBtn.onclick=()=>{ const it=currentItem(); if(!it) return; closeViewer(); restoreTrashItem(it); };
  const editBtn=$('#btnEdit'); if(editBtn) editBtn.onclick=()=>{ const it=currentItem(); if(it) LuminaEditor.openEditor(it); };
  // Botões da 2.6.0 (features/v260.js): GIF, papel de parede e
  // compartilhar sem localização. Sem o módulo, avisa em vez de
  // toque morto.
  const gifBtn=$('#btnGif'); if(gifBtn) gifBtn.onclick=()=>{ const it=currentItem(); if(!it) return; if(window.LuminaV260) LuminaV260.openGif(it); else toast('GIF indisponível nesta versão.'); };
  const wpBtn=$('#btnWallpaper'); if(wpBtn) wpBtn.onclick=()=>{ const it=currentItem(); if(!it) return; if(window.LuminaV260) LuminaV260.openWallpaper(it); else toast('Papel de parede indisponível nesta versão.'); };
  const cleanBtn=$('#btnShareClean'); if(cleanBtn) cleanBtn.onclick=()=>{ const it=currentItem(); if(!it) return; if(window.LuminaV260) LuminaV260.shareClean(it); else toast('Compartilhar sem localização indisponível nesta versão.'); };
  // Enquanto espia ou arrasta selecionando, a grade não rola junto:
  // o primeiro touchmove após segurar é cancelado (não-passivo).
  document.addEventListener('touchmove', (e)=>{
    if(isPeekOpen() || dragSel) e.preventDefault();
  }, {passive:false});
  document.addEventListener('keydown',(e)=>{ if(!$('#viewer').classList.contains('open')) return; if(e.key==='Escape') closeViewer(); if(e.key==='ArrowLeft') navViewer(-1); if(e.key==='ArrowRight') navViewer(1); });
  if('serviceWorker' in navigator){ try{ navigator.serviceWorker.register('./sw.js'); }catch(e){} }
  // Filtro padrão: tudo (fotos + vídeos), sem álbum pré-selecionado, mais recentes primeiro.
  setFilter('all'); albumFilter = 'all'; sortKey = 'date-desc';
  $('#sort').value = 'date-desc';
  // Banner de acesso total: re-pede a permissão ou abre as configurações.
  const allowBtn = $('#btnAllowAll'); if(allowBtn) allowBtn.onclick=async()=>{ await ensurePermissionsAndScan(); };
  const settingsBtn = $('#btnOpenSettings'); if(settingsBtn) settingsBtn.onclick=()=>openAppSettings();
  // Re-escaneia quando o app volta ao primeiro plano.
  document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) onAppResume(); });
  window.addEventListener('focus', ()=>{ onAppResume(); });
  try{
    const App = getAppPlugin();
    if(App && App.addListener) App.addListener('resume', ()=>{ onAppResume(); });
  }catch(e){}
  // VOLTAR do Android: volta para a tela anterior em vez de fechar o app.
  setupBackButton();
  // Abertura instantânea: grade do índice em cache enquanto o scan novo
  // roda em segundo plano e reconcilia com o aparelho. UMA pintura só
  // (2.5.2): sem cache, render normal; com cache, importados entram por
  // diff e o scan idêntico não repinta nada.
  const cachedCount = isNative() ? loadCachedIndex() : 0;
  if(cachedCount) render();
  await purgeExpiredTrash();
  const importedAdded = await loadImported();
  if(!cachedCount) render();
  else if(importedAdded) renderDataUpdate();
  // Carrega TODAS as fotos e vídeos do aparelho automaticamente na abertura,
  // pedindo a permissão sozinho quando preciso — sem o usuário selecionar nada.
  if(isNative()){
    if(!items.length){ hintEl.hidden = false; hintEl.textContent = 'Carregando todas as fotos e vídeos do aparelho automaticamente…'; }
    await ensurePermissionsAndScan();
  }
}
document.addEventListener('DOMContentLoaded', init);

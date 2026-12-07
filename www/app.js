/* Lumina Galeria 2.1.1 — app offline, sem CDN.
   Fontes de mídia, nesta ordem:
   1) Plugin nativo LuminaMedia (MediaStore do Android) quando presente;
   2) Arquivos importados pelo seletor do sistema, persistidos em IndexedDB;
   3) Nada de fotos de demonstração: sem mídia, mostra o estado vazio. */
'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const grid = $('#grid'), albumsEl = $('#albums'), countEl = $('#count'), hintEl = $('#sourceHint');
const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
const LuminaMedia = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LuminaMedia) || null;
const SharePlugin = () => (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share) || null;

let items = [];            // {id,name,type,mime,size,date,width,height,duration,album,source,uri,path,blobUrl}
let favs = new Set(JSON.parse(localStorage.getItem('lumina:favs') || '[]'));
let albums = JSON.parse(localStorage.getItem('lumina:albums') || '[]'); // {id,name,itemIds:[]}
let filter = 'all', albumFilter = 'all', query = '', sortKey = 'date-desc';
let selecting = false, selected = new Set();
let viewerIndex = -1, zoom = 1, lastTap = 0;
// Estado do acesso automático à galeria do sistema:
let permState = 'unknown';   // 'granted' | 'limited' | 'denied' | 'unknown'
let loadingMedia = false, mediaScanned = false, scanning = false, lastScanAt = 0;
// Diagnóstico do último scan — exibido no app quando volta 0 itens, para
// sabermos o que aconteceu no aparelho sem adivinhar.
let lastScan = {total:0, images:0, videos:0, files:0, fallbackUsed:false, errors:[], pluginFound:false};
let lastScanError = '';
const thumbCache = new Map();
const blobUrls = new Map();

function toast(msg){ const t=document.createElement('div'); t.className='toast'; t.textContent=msg; $('#toasts').appendChild(t); setTimeout(()=>t.remove(), 3800); }
function saveFavs(){ localStorage.setItem('lumina:favs', JSON.stringify([...favs])); }
function saveAlbums(){ localStorage.setItem('lumina:albums', JSON.stringify(albums)); }
function fmtSize(b){ if(!b && b!==0) return '—'; if(b<1024) return b+' B'; if(b<1048576) return (b/1024).toFixed(1)+' KB'; if(b<1073741824) return (b/1048576).toFixed(1)+' MB'; return (b/1073741824).toFixed(2)+' GB'; }
function fmtDate(ms){ if(!ms) return '—'; return new Date(ms).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}); }
function fmtDur(s){ if(!s && s!==0) return ''; s=Math.round(s); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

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
    + ' • Erro: ' + (lastScanError || errs);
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
/* Lê o MediaStore e SUBSTITUI a lista do sistema (não soma): assim a grade
   sempre reflete o aparelho — fotos novas e mudança de permissão. */
async function scanDeviceMedia(){
  const plugin = LuminaMedia();
  lastScan.pluginFound = !!plugin;
  if(!plugin || !plugin.listMedia){ lastScanError = 'plugin ausente'; return {ok:false, reason:'plugin ausente', total:0}; }
  try{
    const r = await plugin.listMedia({limit: 2000});
    const list = r.items || r.media || r || [];
    if(!Array.isArray(list)){ lastScanError = 'resposta inválida'; return {ok:false, reason:'resposta inválida', total:0}; }
    lastScan = {
      total: list.length,
      images: Number(r.imagesCount) || list.filter(x=>x.type==='image' || String(x.mimeType||'').startsWith('image')).length,
      videos: Number(r.videosCount) || list.filter(x=>x.type==='video' || String(x.mimeType||'').startsWith('video')).length,
      files: Number(r.filesCount) || 0,
      fallbackUsed: !!r.fallbackUsed,
      errors: Array.isArray(r.errors) ? r.errors : [],
      pluginFound: true
    };
    lastScanError = '';
    items = items.filter(x=>x.source!=='mediastore');
    let added = 0;
    for(const m of list){
      const uri = m.uri || m.contentUri || '';
      const id = 'ms:' + (m.id || uri);
      const type = (m.type || (String(m.mimeType||'').startsWith('video')?'video':'image'));
      items.push({id, name:m.name||m.displayName||('Mídia '+(added+1)), type, mime:m.mimeType||'', size:Number(m.size)||0, date:Number(m.dateTaken||m.dateAdded||m.dateModified||0)* (Number(m.dateTaken||0)>1e12?1:1000) || Date.now(), width:Number(m.width)||0, height:Number(m.height)||0, duration:Number(m.duration)||0, album:m.album||m.bucket||'Câmera', source:'mediastore', uri, path:m.path||''});
      added++;
    }
    return {ok:true, added, total:list.length};
  }catch(e){
    const reason = String(e && e.message || e);
    lastScanError = reason;
    console.error('Lumina: scanDeviceMedia falhou', e);
    return {ok:false, reason, total:0};
  }
}
/* Fluxo automático: verifica a permissão real, pede sozinho se preciso,
   escaneia tudo e, se voltar 0 com permissão total, tenta de novo. */
async function ensurePermissionsAndScan(){
  if(!isNative() || scanning) return;
  scanning = true; loadingMedia = true;
  hintEl.textContent = 'Carregando todas as fotos e vídeos do aparelho automaticamente…';
  render();
  try{
    let st = await getPermState();
    if(st.state !== 'granted'){
      // Pede automaticamente, sem o usuário ter que tocar em nada.
      await requestMediaPerms();
      st = await getPermState();
    }
    permState = st.state;
    updatePermBanner();
    let r = await scanDeviceMedia();
    if(r.ok && r.total===0 && permState==='granted'){
      // MediaStore pode demorar a responder na primeira abertura: tenta de novo.
      await new Promise(res=>setTimeout(res, 1500));
      r = await scanDeviceMedia();
    }
    lastScanAt = Date.now();
    mediaScanned = true;
    if(r.ok){
      hintEl.textContent = items.filter(x=>x.source==='mediastore').length
        ? 'Todas as fotos e vídeos do aparelho carregados automaticamente.'
        : (permState==='granted' ? 'Nenhuma foto ou vídeo encontrado no aparelho. (' + diagLine() + ')' : 'Mostrando só as mídias permitidas. Libere o acesso total para ver tudo automaticamente. (' + diagLine() + ')');
    } else {
      console.error('Lumina: scan falhou', r.reason, diagLine());
      hintEl.textContent = 'Não foi possível ler a galeria do sistema ('+r.reason+'). ' + diagLine();
      toast('Não foi possível ler a galeria: ' + r.reason);
    }
  } finally {
    scanning = false; loadingMedia = false;
    updatePermBanner();
    render();
  }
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
async function thumbFor(item){
  if(item.blobUrl) return item.blobUrl;
  if(item.source==='mediastore'){
    if(thumbCache.has(item.id)) return thumbCache.get(item.id);
    const plugin = LuminaMedia();
    if(plugin && plugin.getThumbnail){
      try{ const r = await plugin.getThumbnail({uri:item.uri, width:360}); if(r && r.base64){ const url='data:image/jpeg;base64,'+r.base64; thumbCache.set(item.id,url); return url; } }catch(e){}
    }
    // Fallback: tentar a própria URI de conteúdo no WebView
    return item.uri || '';
  }
  return '';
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
  try{
    const recs = await idbAll();
    for(const r of recs){
      if(items.some(x=>x.id===r.id)) continue;
      const url = URL.createObjectURL(r.blob); blobUrls.set(r.id,url);
      items.push({id:r.id,name:r.name,type:r.type,mime:r.mime,size:r.size,date:r.date,width:r.width||0,height:r.height||0,duration:r.duration||0,album:r.album||'Importados',source:'imported',uri:'',path:'',blobUrl:url});
    }
  }catch(e){ console.warn('Não foi possível carregar importados', e); }
}

/* ---------- Filtragem / ordenação / render ---------- */
function visibleItems(){
  let list = items.slice();
  if(filter==='image') list=list.filter(x=>x.type==='image');
  if(filter==='video') list=list.filter(x=>x.type==='video');
  if(filter==='fav') list=list.filter(x=>favs.has(x.id));
  if(albumFilter!=='all'){
    if(albumFilter.startsWith('sys:')) list=list.filter(x=>x.album===albumFilter.slice(4));
    else { const al=albums.find(a=>a.id===albumFilter); list = al ? list.filter(x=>al.itemIds.includes(x.id)) : list; }
  }
  if(query){ const q=query.toLowerCase(); list=list.filter(x=>(x.name||'').toLowerCase().includes(q) || fmtDate(x.date).toLowerCase().includes(q) || (x.album||'').toLowerCase().includes(q)); }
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
      if(item.type==='video'){ const v=el.querySelector('video'); if(v && !v.src) v.src=src; }
      else { const img=document.createElement('img'); img.loading='lazy'; img.alt=item.name; img.src=src; el.prepend(img); }
    });
  }
},{rootMargin:'400px'});
function render(){
  const list = visibleItems();
  countEl.textContent = list.length + (list.length===1?' item':' itens') + ' • ' + items.filter(x=>x.type==='image').length + ' fotos • ' + items.filter(x=>x.type==='video').length + ' vídeos';
  // álbuns
  const sysAlbums = [...new Set(items.map(x=>x.album||'Outros'))].sort();
  let html = `<button class="chip ${albumFilter==='all'?'active':''}" data-album="all">Todos <small>${items.length}</small></button>`;
  for(const a of sysAlbums) html += `<button class="chip ${albumFilter==='sys:'+a?'active':''}" data-album="sys:${esc(a)}">${esc(a)} <small>${items.filter(x=>x.album===a).length}</small></button>`;
  for(const a of albums) html += `<button class="chip ${albumFilter===a.id?'active':''}" data-album="${esc(a.id)}">📁 ${esc(a.name)} <small>${a.itemIds.length}</small></button>`;
  albumsEl.innerHTML = html;
  albumsEl.querySelectorAll('.chip').forEach(c=>c.onclick=()=>{ albumFilter=c.dataset.album; render(); });
  // grade
  grid.innerHTML='';
  if(!items.length){
    if(loadingMedia){
      grid.innerHTML = `<div class="empty"><div class="big">🖼️</div><h2>Carregando todas as fotos e vídeos…</h2><p>Buscando as mídias do aparelho automaticamente — não precisa selecionar nada.</p></div>`;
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
    grid.innerHTML = `<div class="empty"><div class="big">🔍</div><h2>Nada encontrado</h2><p>Ajuste a busca, o filtro ou o álbum selecionado.</p></div>`;
  }
  for(const it of list){
    const btn=document.createElement('button');
    btn.className='tile'+(selected.has(it.id)?' selected':''); btn.dataset.id=it.id;
    btn.setAttribute('aria-label', it.name);
    btn.innerHTML = `<span class="ph">${it.type==='video'?'🎬':'🖼️'}</span>` +
      (it.type==='video' && it.duration ? `<span class="badge">▶ ${fmtDur(it.duration)}</span>` : it.type==='video' ? `<span class="badge">▶ Vídeo</span>` : '') +
      `<span class="fav" style="display:${favs.has(it.id)?'flex':'none'}">★</span><span class="check">✓</span>`;
    btn.onclick=()=>{ if(selecting){ toggleSelect(it.id); } else { openViewer(list.indexOf(it)); } };
    grid.appendChild(btn); io.observe(btn);
  }
  updateSelectBar();
}
function updateSelectBar(){
  const bar=$('#selectBar');
  if(selecting && selected.size){ bar.classList.add('show'); $('#selCount').textContent = selected.size+' selecionado(s)'; }
  else bar.classList.remove('show');
  $('#btnSelect').textContent = selecting ? 'Concluir' : 'Selecionar';
}
function toggleSelect(id){ selected.has(id)?selected.delete(id):selected.add(id); render(); }

/* ---------- Visualizador ---------- */
function openViewer(idx){
  const list=visibleItems(); if(!list.length) return;
  viewerIndex=idx; zoom=1; showViewerItem(list);
  $('#viewer').classList.add('open'); document.body.style.overflow='hidden';
}
function showViewerItem(list){
  list = list || visibleItems();
  const it=list[viewerIndex]; if(!it) return;
  $('#viewerTitle').textContent = it.name + ' • ' + fmtDate(it.date);
  $('#btnFav').textContent = favs.has(it.id) ? '★ Favorito' : '☆ Favorito';
  const stage=$('#stage'); stage.innerHTML='';
  const applyZoom=()=>{ const el=stage.firstChild; if(el) el.style.transform=`scale(${zoom})`; };
  stage._applyZoom=applyZoom;
  fullSrc(it).then(src=>{
    if(it.type==='video'){
      const v=document.createElement('video'); v.controls=true; v.playsInline=true; v.src=src||''; v.style.maxHeight='100%';
      if(!src) v.outerHTML='';
      stage.appendChild(v); if(!src) stage.innerHTML='<p style="color:#94A3B8;padding:20px">Não foi possível abrir este vídeo. Verifique a permissão de mídia.</p>';
    } else {
      const img=document.createElement('img'); img.src=src||''; img.alt=it.name; stage.appendChild(img);
      if(!src) stage.innerHTML='<p style="color:#94A3B8;padding:20px">Não foi possível abrir esta foto. Verifique a permissão de mídia.</p>';
    }
    applyZoom();
  });
  // gestos: deslizar e pinça
  let sx=0, sy=0, pinch=0;
  stage.ontouchstart=(e)=>{ if(e.touches.length===1){ sx=e.touches[0].clientX; sy=e.touches[0].clientY; } if(e.touches.length===2){ pinch=Math.hypot(e.touches[0].clientX-e.touches[1].clientX, e.touches[0].clientY-e.touches[1].clientY); } };
  stage.ontouchmove=(e)=>{ if(e.touches.length===2 && pinch){ const d=Math.hypot(e.touches[0].clientX-e.touches[1].clientX, e.touches[0].clientY-e.touches[1].clientY); zoom=Math.min(4,Math.max(1, zoom*d/pinch)); pinch=d; applyZoom(); } };
  stage.ontouchend=(e)=>{
    if(e.changedTouches.length===1 && pinch===0){
      const dx=e.changedTouches[0].clientX-sx, dy=e.changedTouches[0].clientY-sy;
      if(Math.abs(dx)>60 && Math.abs(dx)>Math.abs(dy)){ navViewer(dx<0?1:-1); }
    }
    pinch=0;
    const now=Date.now(); if(now-lastTap<300){ zoom = zoom>1?1:2; applyZoom(); } lastTap=now;
  };
}
function navViewer(dir){ const list=visibleItems(); viewerIndex=(viewerIndex+dir+list.length)%list.length; zoom=1; showViewerItem(list); }
function closeViewer(){ $('#viewer').classList.remove('open'); document.body.style.overflow=''; const v=$('#stage video'); if(v) v.pause(); }
function currentItem(){ return visibleItems()[viewerIndex]; }

/* ---------- Ações ---------- */
async function shareItems(list){
  if(!list.length) return;
  try{
    const files=[];
    for(const it of list){
      let blob=null;
      if(it.blobUrl){ blob=await fetch(it.blobUrl).then(r=>r.blob()); }
      else if(it.source==='mediastore'){ const src=await fullSrc(it); if(src) blob=await fetch(src).then(r=>r.blob()).catch(()=>null); }
      if(blob) files.push(new File([blob], it.name, {type: blob.type || it.mime || 'application/octet-stream'}));
    }
    const sp=SharePlugin();
    if(sp && files.length){ await sp.share({title:'Lumina Galeria', text:'Compartilhado da Lumina Galeria', files: files.map(f=>f.name), url:''}).catch(()=>{}); }
    if(navigator.canShare && files.length && navigator.canShare({files})){ await navigator.share({files, title:'Lumina Galeria'}); toast('Compartilhado.'); return; }
    if(navigator.share){ await navigator.share({title:'Lumina Galeria', text:list.map(x=>x.name).join(', ')}); return; }
    // fallback: baixar o primeiro
    const it=list[0]; const src=await fullSrc(it); const a=document.createElement('a'); a.href=src; a.download=it.name; a.click(); toast('Compartilhamento do sistema indisponível — arquivo baixado.');
  }catch(e){ if(String(e).includes('Abort')) return; toast('Não foi possível compartilhar: '+String(e.message||e)); }
}
async function deleteItems(list){
  if(!list.length) return;
  if(!confirm('Excluir '+list.length+' item(ns)? Esta ação não pode ser desfeita.')) return;
  const plugin=LuminaMedia();
  for(const it of list){
    if(it.source==='mediastore' && plugin && plugin.deleteMedia){
      try{ const r=await plugin.deleteMedia({uri:it.uri}); if(r && r.needsConfirmation){ toast('O Android pediu confirmação para excluir "'+it.name+'". Confirme no sistema e atualize a galeria.'); continue; } }catch(e){ toast('Não foi possível excluir "'+it.name+'" no sistema: '+(e.message||e)); continue; }
    }
    if(it.source==='imported'){ try{ await idbDel(it.id); }catch(e){} if(blobUrls.has(it.id)){ URL.revokeObjectURL(blobUrls.get(it.id)); blobUrls.delete(it.id); } }
    items=items.filter(x=>x.id!==it.id); favs.delete(it.id);
    albums.forEach(a=>a.itemIds=a.itemIds.filter(id=>id!==it.id));
  }
  saveFavs(); saveAlbums(); selected.clear(); selecting=false; closeViewer(); render(); toast('Excluído(s).');
}
function showDetails(it){
  if(!it) return;
  const rows=[['Nome',it.name],['Tipo',it.type==='video'?'Vídeo':'Foto'],['Álbum',it.album||'—'],['Data',fmtDate(it.date)],['Tamanho',fmtSize(it.size)],['Resolução',it.width&&it.height?it.width+' × '+it.height+' px':'—'],['Duração',it.duration?fmtDur(it.duration):'—'],['Origem',it.source==='mediastore'?'Galeria do sistema':it.source==='imported'?'Importado':'—'],['Formato',it.mime||'—']];
  $('#detailsBody').innerHTML=rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  $('#detailsModal').classList.add('open');
}

/* ---------- Inicialização ---------- */
async function init(){
  $('#btnImport').onclick=()=>$('#fileInput').click();
  $('#fileInput').onchange=(e)=>{ importFiles(e.target.files); e.target.value=''; };
  $('#btnRefresh').onclick=async()=>{
    hintEl.textContent='Atualizando galeria do sistema…';
    await ensurePermissionsAndScan();
    if(mediaScanned) toast('Galeria atualizada.');
  };
  $('#btnSelect').onclick=()=>{ selecting=!selecting; if(!selecting) selected.clear(); render(); };
  $('#btnCancelSel').onclick=()=>{ selecting=false; selected.clear(); render(); };
  $('#btnShareSel').onclick=()=>shareItems(items.filter(x=>selected.has(x.id)));
  $('#btnFavSel').onclick=()=>{ selected.forEach(id=>favs.has(id)?favs.delete(id):favs.add(id)); saveFavs(); selected.clear(); selecting=false; render(); toast('Favoritos atualizados.'); };
  $('#btnDelSel').onclick=()=>deleteItems(items.filter(x=>selected.has(x.id)));
  $('#search').oninput=(e)=>{ query=e.target.value; render(); };
  $('#sort').onchange=(e)=>{ sortKey=e.target.value; render(); };
  $$('.tab').forEach(t=>t.onclick=()=>{ $$('.tab').forEach(x=>x.classList.remove('active')); t.classList.add('active'); filter=t.dataset.filter; render(); });
  $('#btnAlbum').onclick=()=>{ $('#albumModal').classList.add('open'); $('#albumName').focus(); };
  $('#btnCancelAlbum').onclick=()=>$('#albumModal').classList.remove('open');
  $('#btnSaveAlbum').onclick=()=>{ const name=$('#albumName').value.trim(); if(!name){ toast('Digite um nome para o álbum.'); return; } albums.push({id:'al:'+Date.now(), name, itemIds:[...selected]}); saveAlbums(); $('#albumName').value=''; $('#albumModal').classList.remove('open'); selected.clear(); selecting=false; render(); toast('Álbum "'+name+'" criado.'); };
  $('#btnCloseDetails').onclick=()=>$('#detailsModal').classList.remove('open');
  $('#detailsModal').onclick=(e)=>{ if(e.target.id==='detailsModal') e.target.classList.remove('open'); };
  $('#albumModal').onclick=(e)=>{ if(e.target.id==='albumModal') e.target.classList.remove('open'); };
  $('#btnCloseViewer').onclick=closeViewer;
  $('#btnPrev').onclick=()=>navViewer(-1);
  $('#btnNext').onclick=()=>navViewer(1);
  $('#btnZoomIn').onclick=()=>{ zoom=Math.min(4,zoom+0.5); $('#stage')._applyZoom && $('#stage')._applyZoom(); };
  $('#btnZoomOut').onclick=()=>{ zoom=Math.max(1,zoom-0.5); $('#stage')._applyZoom && $('#stage')._applyZoom(); };
  $('#btnFav').onclick=()=>{ const it=currentItem(); if(!it) return; favs.has(it.id)?favs.delete(it.id):favs.add(it.id); saveFavs(); showViewerItem(); render(); };
  $('#btnShare').onclick=()=>{ const it=currentItem(); if(it) shareItems([it]); };
  $('#btnDetails').onclick=()=>showDetails(currentItem());
  $('#btnDelete').onclick=()=>{ const it=currentItem(); if(it) deleteItems([it]); };
  document.addEventListener('keydown',(e)=>{ if(!$('#viewer').classList.contains('open')) return; if(e.key==='Escape') closeViewer(); if(e.key==='ArrowLeft') navViewer(-1); if(e.key==='ArrowRight') navViewer(1); });
  if('serviceWorker' in navigator){ try{ navigator.serviceWorker.register('./sw.js'); }catch(e){} }
  // Filtro padrão: tudo (fotos + vídeos), sem álbum pré-selecionado, mais recentes primeiro.
  filter = 'all'; albumFilter = 'all'; sortKey = 'date-desc';
  $$('.tab').forEach(x=>x.classList.toggle('active', x.dataset.filter==='all'));
  $('#sort').value = 'date-desc';
  // Banner de acesso total: re-pede a permissão ou abre as configurações.
  const allowBtn = $('#btnAllowAll'); if(allowBtn) allowBtn.onclick=async()=>{ await ensurePermissionsAndScan(); };
  const settingsBtn = $('#btnOpenSettings'); if(settingsBtn) settingsBtn.onclick=()=>openAppSettings();
  // Re-escaneia quando o app volta ao primeiro plano.
  document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) onAppResume(); });
  window.addEventListener('focus', ()=>{ onAppResume(); });
  try{
    const AppPlugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if(AppPlugin && AppPlugin.addListener) AppPlugin.addListener('resume', ()=>{ onAppResume(); });
  }catch(e){}
  await loadImported();
  render();
  // Carrega TODAS as fotos e vídeos do aparelho automaticamente na abertura,
  // pedindo a permissão sozinho quando preciso — sem o usuário selecionar nada.
  if(isNative()){
    hintEl.textContent = 'Carregando todas as fotos e vídeos do aparelho automaticamente…';
    await ensurePermissionsAndScan();
  }
}
document.addEventListener('DOMContentLoaded', init);

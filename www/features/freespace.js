/* Lumina Galeria — Liberar espaço (v2.3.0, feature 4/6)
   Tela "Biblioteca → Liberar espaço": sugere o que pode ir para a
   Lixeira — capturas de tela antigas (>30 dias), os 20 maiores vídeos —
   e mostra a Lixeira com o botão de esvaziar.
   Script clássico, sem import/export. Define UM único global:
   window.LuminaFreeSpace = { openFreeSpace, closeFreeSpace, isOpen,
   liberatableSummary }.
   Regras de segurança:
   - Tudo é calculado SÓ dos metadados (nome, álbum, tipo, tamanho, data),
     sem hash e sem abrir arquivos, e SÓ quando o usuário abre a tela.
   - Nada é excluído de vez por aqui: os itens escolhidos vão para a
     Lixeira via deleteItems() do app.js. Só a seção Lixeira usa
     emptyTrash() (que abre o diálogo do sistema).
   - Itens já na Lixeira e itens do Cofre (window.LuminaVault.isVaulted)
     nunca aparecem nas listas.
   - Se qualquer global necessário não existir, falha com console.warn +
     toast e nunca quebra o app na carga. */
(function(){
'use strict';

var root = (typeof window !== 'undefined') ? window : globalThis;
var DAY_MS = 24 * 3600 * 1000;
var SCREENSHOT_MAX_AGE_DAYS = 30;
var TOP_VIDEOS = 20;
var TRASH_LIST_LIMIT = 50;

/* ---------- utilidades próprias (não dependem do app.js) ---------- */
function escHtml(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}
function fmtSizeSafe(b){
  try{
    if(typeof fmtSize === 'function') return fmtSize(b);
  }catch(e){}
  if(!b && b !== 0) return '—';
  if(b < 1024) return b + ' B';
  if(b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  if(b < 1073741824) return (b / 1048576).toFixed(1) + ' MB';
  return (b / 1073741824).toFixed(2) + ' GB';
}
function fmtDurSafe(s){
  try{
    if(typeof fmtDur === 'function') return fmtDur(s);
  }catch(e){}
  if(!s && s !== 0) return '';
  s = Math.round(s);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function fmtDateSafe(ms){
  try{
    if(typeof fmtDate === 'function') return fmtDate(ms);
  }catch(e){}
  if(!ms) return '—';
  return new Date(ms).toLocaleString('pt-BR', {day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit'});
}
function showToast(msg){
  try{
    if(typeof toast === 'function'){ toast(msg); return; }
  }catch(e){}
  if(root.console && root.console.warn) root.console.warn('LuminaFreeSpace: ' + msg);
}
function warn(msg){
  if(root.console && root.console.warn) root.console.warn('LuminaFreeSpace: ' + msg);
}

/* ---------- lógica pura (só metadados; testável sem DOM) ---------- */
/* Captura de tela: o app.js não marca capturas de forma alguma — o único
   sinal é o nome ("Screenshot_..." no Android) ou o álbum/bucket
   ("Screenshots"). A busca do app usa o mesmo critério (chip "Capturas
   de tela" busca por "screenshot" em nome/álbum). */
function isScreenshot(item){
  var name = String((item && item.name) || '').toLowerCase();
  if(name.indexOf('screenshot') === 0) return true;
  var album = String((item && item.album) || '').toLowerCase();
  if(album.indexOf('screenshot') !== -1) return true;
  return false;
}
function isOldScreenshot(item, now){
  if(!item || item.type !== 'image') return false;
  if(!isScreenshot(item)) return false;
  if(!item.date) return false; // sem data, não dá para saber a idade
  return item.date < now - SCREENSHOT_MAX_AGE_DAYS * DAY_MS;
}
function sumSize(list){
  var total = 0;
  for(var i = 0; i < list.length; i++) total += Number(list[i].size) || 0;
  return total;
}
function countSizeLabel(n, bytes){
  return n + (n === 1 ? ' item' : ' itens') + ' • ' + fmtSizeSafe(bytes);
}
/* Monta as três seções a partir dos metadados. vaultCheck(id) é opcional:
   devolve true para ids do Cofre (que ficam de fora). trashItems é o
   array da Lixeira do app.js (ids/uris a excluir das outras seções). */
function computeSections(allItems, trashItems, vaultCheck, now){
  now = now || Date.now();
  var trashIds = {}, trashUris = {};
  (trashItems || []).forEach(function(t){
    if(t.id) trashIds[t.id] = true;
    if(t.uri) trashUris[t.uri] = true;
  });
  function excluded(it){
    if(!it) return true;
    if(trashIds[it.id]) return true;
    if(it.uri && trashUris[it.uri]) return true;
    if(vaultCheck){
      try{ if(vaultCheck(it.id)) return true; }catch(e){}
    }
    return false;
  }
  var screenshots = [], videos = [];
  (allItems || []).forEach(function(it){
    if(excluded(it)) return;
    if(isOldScreenshot(it, now)) screenshots.push(it);
    else if(it.type === 'video') videos.push(it);
  });
  screenshots.sort(function(a, b){ return (b.date || 0) - (a.date || 0); });
  videos.sort(function(a, b){ return (Number(b.size) || 0) - (Number(a.size) || 0); });
  var topVideos = videos.slice(0, TOP_VIDEOS);
  var trashList = (trashItems || []).slice();
  return {
    screenshots: screenshots,
    videos: topVideos,
    videosTotal: videos.length,
    trash: trashList,
    totals: {
      screenshots: sumSize(screenshots),
      videos: sumSize(topVideos),
      trash: sumSize(trashList)
    }
  };
}
/* Resumo barato para o subtítulo da linha na Biblioteca (sem abrir a tela).
   Devolve '' quando não há nada liberável. Lê os globais do app.js. */
function liberatableSummary(){
  try{
    if(typeof items === 'undefined' || typeof trash === 'undefined') return '';
    var v = null;
    try{
      if(root.LuminaVault && typeof root.LuminaVault.isVaulted === 'function') v = root.LuminaVault.isVaulted;
    }catch(e){}
    var sec = computeSections(items, trash, v, Date.now());
    var parts = [];
    if(sec.screenshots.length) parts.push(sec.screenshots.length + ' captura(s) antiga(s)');
    if(sec.videos.length) parts.push(sec.videos.length + ' vídeo(s) grande(s)');
    if(!parts.length) return '';
    var total = sec.totals.screenshots + sec.totals.videos;
    return parts.join(' • ') + ' — ' + fmtSizeSafe(total) + ' liberáveis';
  }catch(e){
    return '';
  }
}

/* ---------- tela (DOM criado dinamicamente) ---------- */
var modalEl = null;
var selected = null;   // Set de ids selecionados (só seções capturas/vídeos)
var currentSections = null;
var byId = null;       // id -> item (só itens selecionáveis)
var footerTotalEl = null, footerBtnEl = null, sectionsBodyEl = null;

function getVaultCheck(){
  try{
    if(root.LuminaVault && typeof root.LuminaVault.isVaulted === 'function') return root.LuminaVault.isVaulted;
  }catch(e){}
  return null;
}
function thumbInto(holder, item){
  try{
    if(typeof thumbFor !== 'function') return;
    thumbFor(item).then(function(src){
      if(!src || !holder || !holder.parentNode) return;
      var img = document.createElement('img');
      img.src = src; img.alt = item.name || '';
      holder.innerHTML = '';
      holder.appendChild(img);
    }).catch(function(){});
  }catch(e){}
}
function makeRow(item, sub){
  var row = document.createElement('button');
  row.type = 'button';
  row.className = 'fs-row';
  row.setAttribute('aria-pressed', 'false');
  var check = document.createElement('span');
  check.className = 'fs-check';
  check.textContent = '✓';
  var thumb = document.createElement('span');
  thumb.className = 'fs-thumb';
  thumb.textContent = item.type === 'video' ? '🎬' : '🖼️';
  var info = document.createElement('span');
  info.className = 'fs-info';
  var nameEl = document.createElement('strong');
  nameEl.textContent = item.name || 'Sem nome';
  var subEl = document.createElement('small');
  subEl.textContent = sub;
  info.appendChild(nameEl);
  info.appendChild(subEl);
  row.appendChild(check);
  row.appendChild(thumb);
  row.appendChild(info);
  thumbInto(thumb, item);
  row.addEventListener('click', function(){
    toggleSelect(item.id, row);
  });
  return row;
}
function toggleSelect(id, row){
  if(!selected) return;
  if(selected.has(id)) selected.delete(id);
  else selected.add(id);
  if(row){
    row.classList.toggle('selected', selected.has(id));
    row.setAttribute('aria-pressed', selected.has(id) ? 'true' : 'false');
  }
  if(sectionsBodyEl){
    sectionsBodyEl.querySelectorAll('.fs-select-all').forEach(function(b){
      if(b._refreshLabel) b._refreshLabel();
    });
  }
  updateFooter();
}
function updateFooter(){
  if(!footerTotalEl || !footerBtnEl || !selected) return;
  var total = 0, n = 0;
  selected.forEach(function(id){
    var it = byId && byId[id];
    if(it){ n++; total += Number(it.size) || 0; }
  });
  footerTotalEl.textContent = n ? countSizeLabel(n, total) : 'Nada selecionado';
  footerBtnEl.disabled = n === 0;
}
function makeSectionHead(title, summaryText, selectAllBtn){
  var head = document.createElement('div');
  head.className = 'fs-sec-head';
  var h = document.createElement('h3');
  h.textContent = title;
  head.appendChild(h);
  if(summaryText){
    var s = document.createElement('span');
    s.className = 'fs-sec-summary';
    s.textContent = summaryText;
    head.appendChild(s);
  }
  if(selectAllBtn) head.appendChild(selectAllBtn);
  return head;
}
function makeSelectAllButton(list, sectionEl){
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'fs-select-all';
  function refreshLabel(){
    var all = list.length > 0 && list.every(function(it){ return selected.has(it.id); });
    btn.textContent = all ? 'Desmarcar tudo' : 'Selecionar tudo da seção';
  }
  btn.addEventListener('click', function(){
    var all = list.length > 0 && list.every(function(it){ return selected.has(it.id); });
    list.forEach(function(it){
      if(all) selected.delete(it.id);
      else selected.add(it.id);
    });
    sectionEl.querySelectorAll('.fs-row').forEach(function(row){
      var id = row.getAttribute('data-id');
      var on = selected.has(id);
      row.classList.toggle('selected', on);
      row.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    refreshLabel();
    updateFooter();
  });
  btn._refreshLabel = refreshLabel;
  refreshLabel();
  return btn;
}
function makeEmptyNote(){
  var p = document.createElement('p');
  p.className = 'fs-empty';
  p.textContent = 'Nada por aqui.';
  return p;
}
function renderSections(){
  if(!sectionsBodyEl || !currentSections) return;
  sectionsBodyEl.innerHTML = '';
  byId = {};
  var sec = currentSections;

  /* a. Capturas de tela antigas (>30 dias) */
  var secA = document.createElement('section');
  secA.className = 'fs-section';
  var btnA = sec.screenshots.length ? makeSelectAllButton(sec.screenshots, secA) : null;
  secA.appendChild(makeSectionHead('Capturas de tela antigas', sec.screenshots.length ? countSizeLabel(sec.screenshots.length, sec.totals.screenshots) : '', btnA));
  if(!sec.screenshots.length){
    secA.appendChild(makeEmptyNote());
  } else {
    sec.screenshots.forEach(function(it){
      byId[it.id] = it;
      var row = makeRow(it, fmtSizeSafe(it.size) + ' • ' + fmtDateSafe(it.date));
      row.setAttribute('data-id', it.id);
      if(selected.has(it.id)) row.classList.add('selected');
      secA.appendChild(row);
    });
  }
  sectionsBodyEl.appendChild(secA);

  /* b. Vídeos grandes (20 maiores) */
  var secB = document.createElement('section');
  secB.className = 'fs-section';
  var bSummary = sec.videos.length
    ? countSizeLabel(sec.videos.length, sec.totals.videos) + (sec.videosTotal > sec.videos.length ? ' • mostrando os ' + sec.videos.length + ' maiores de ' + sec.videosTotal : '')
    : '';
  var btnB = sec.videos.length ? makeSelectAllButton(sec.videos, secB) : null;
  secB.appendChild(makeSectionHead('Vídeos grandes', bSummary, btnB));
  if(!sec.videos.length){
    secB.appendChild(makeEmptyNote());
  } else {
    sec.videos.forEach(function(it){
      byId[it.id] = it;
      var dur = it.duration ? ' • ' + fmtDurSafe(it.duration) : '';
      var row = makeRow(it, fmtSizeSafe(it.size) + dur);
      row.setAttribute('data-id', it.id);
      if(selected.has(it.id)) row.classList.add('selected');
      secB.appendChild(row);
    });
  }
  sectionsBodyEl.appendChild(secB);

  /* c. Lixeira (só resumo + esvaziar; nada aqui vai para a seleção) */
  var secC = document.createElement('section');
  secC.className = 'fs-section';
  secC.appendChild(makeSectionHead('Lixeira', sec.trash.length ? countSizeLabel(sec.trash.length, sec.totals.trash) : ''));
  if(!sec.trash.length){
    secC.appendChild(makeEmptyNote());
  } else {
    sec.trash.slice(0, TRASH_LIST_LIMIT).forEach(function(t){
      var row = document.createElement('div');
      row.className = 'fs-row fs-trash-row';
      var thumb = document.createElement('span');
      thumb.className = 'fs-thumb';
      thumb.textContent = t.type === 'video' ? '🎬' : '🖼️';
      var info = document.createElement('span');
      info.className = 'fs-info';
      var nameEl = document.createElement('strong');
      nameEl.textContent = t.name || 'Sem nome';
      var subEl = document.createElement('small');
      subEl.textContent = fmtSizeSafe(t.size) + ' • excluído em ' + fmtDateSafe(t.deletedAt);
      info.appendChild(nameEl);
      info.appendChild(subEl);
      row.appendChild(thumb);
      row.appendChild(info);
      thumbInto(thumb, t);
      secC.appendChild(row);
    });
    if(sec.trash.length > TRASH_LIST_LIMIT){
      var more = document.createElement('p');
      more.className = 'fs-more';
      more.textContent = 'E mais ' + (sec.trash.length - TRASH_LIST_LIMIT) + ' item(ns) na Lixeira.';
      secC.appendChild(more);
    }
    var emptyBtn = document.createElement('button');
    emptyBtn.type = 'button';
    emptyBtn.className = 'fs-empty-trash';
    emptyBtn.textContent = 'Esvaziar lixeira';
    emptyBtn.addEventListener('click', function(){
      if(typeof emptyTrash !== 'function'){ showToast('Não foi possível esvaziar a Lixeira.'); return; }
      emptyBtn.disabled = true;
      Promise.resolve()
        .then(function(){ return emptyTrash(); })
        .then(function(){ refresh(); })
        .catch(function(e){ warn('emptyTrash falhou: ' + e); showToast('Não foi possível esvaziar a Lixeira.'); })
        .finally(function(){ emptyBtn.disabled = false; });
    });
    secC.appendChild(emptyBtn);
  }
  sectionsBodyEl.appendChild(secC);

  // Atualiza os rótulos "Selecionar tudo" conforme a seleção atual.
  sectionsBodyEl.querySelectorAll('.fs-select-all').forEach(function(b){
    if(b._refreshLabel) b._refreshLabel();
  });
  updateFooter();
}
/* Recalcula as seções a partir dos globais atuais (depois de mover ou
   esvaziar, a lista muda) e redesenha, mantendo a seleção que sobrou. */
function refresh(){
  try{
    if(typeof items === 'undefined' || typeof trash === 'undefined') return;
    currentSections = computeSections(items, trash, getVaultCheck(), Date.now());
    if(selected){
      // Itens que já foram movidos somem da seleção.
      var keep = {};
      currentSections.screenshots.forEach(function(it){ keep[it.id] = true; });
      currentSections.videos.forEach(function(it){ keep[it.id] = true; });
      selected.forEach(function(id){ if(!keep[id]) selected.delete(id); });
    }
    renderSections();
  }catch(e){
    warn('refresh falhou: ' + e);
  }
}
function openFreeSpace(){
  /* Guarda de entrada: sem os globais do app.js, avisa e não abre nada. */
  var missing = [];
  try{
    if(typeof items === 'undefined') missing.push('items');
    if(typeof trash === 'undefined') missing.push('trash');
    if(typeof deleteItems !== 'function') missing.push('deleteItems');
    if(typeof emptyTrash !== 'function') missing.push('emptyTrash');
    if(typeof fmtSize !== 'function') missing.push('fmtSize');
    if(typeof thumbFor !== 'function') missing.push('thumbFor');
  }catch(e){
    missing.push('acesso aos globais do app (' + e + ')');
  }
  if(missing.length){
    warn('não foi possível abrir Liberar espaço — faltando: ' + missing.join(', '));
    showToast('Não foi possível abrir "Liberar espaço".');
    return false;
  }
  if(modalEl){ closeFreeSpace(); }
  selected = new Set();
  byId = {};
  currentSections = computeSections(items, trash, getVaultCheck(), Date.now());

  modalEl = document.createElement('div');
  modalEl.className = 'fs-modal';
  modalEl.setAttribute('role', 'dialog');
  modalEl.setAttribute('aria-modal', 'true');
  modalEl.setAttribute('aria-label', 'Liberar espaço');

  var top = document.createElement('div');
  top.className = 'fs-top';
  var backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'fs-back';
  backBtn.setAttribute('aria-label', 'Voltar');
  backBtn.textContent = '‹';
  backBtn.addEventListener('click', closeFreeSpace);
  var title = document.createElement('h2');
  title.className = 'fs-title';
  title.textContent = 'Liberar espaço';
  top.appendChild(backBtn);
  top.appendChild(title);

  var intro = document.createElement('p');
  intro.className = 'fs-intro';
  intro.textContent = 'Escolha o que mandar para a Lixeira. Nada é excluído de vez por aqui — dá para restaurar em até 30 dias.';

  sectionsBodyEl = document.createElement('div');
  sectionsBodyEl.className = 'fs-body';

  var footer = document.createElement('div');
  footer.className = 'fs-footer';
  footerTotalEl = document.createElement('span');
  footerTotalEl.className = 'fs-total';
  footerTotalEl.textContent = 'Nada selecionado';
  footerBtnEl = document.createElement('button');
  footerBtnEl.type = 'button';
  footerBtnEl.className = 'fs-move-btn';
  footerBtnEl.textContent = 'Mover para a Lixeira';
  footerBtnEl.disabled = true;
  footerBtnEl.addEventListener('click', function(){
    if(!selected || !selected.size) return;
    var list = [];
    selected.forEach(function(id){ if(byId[id]) list.push(byId[id]); });
    if(!list.length) return;
    footerBtnEl.disabled = true;
    Promise.resolve()
      .then(function(){ return deleteItems(list); })
      .then(function(){
        // deleteItems confirma, move e já avisa com toast. Só recalcula:
        // se o usuário cancelou a confirmação, nada mudou.
        selected.clear();
        refresh();
      })
      .catch(function(e){ warn('deleteItems falhou: ' + e); showToast('Não foi possível mover para a Lixeira.'); })
      .finally(function(){ updateFooter(); });
  });
  footer.appendChild(footerTotalEl);
  footer.appendChild(footerBtnEl);

  modalEl.appendChild(top);
  modalEl.appendChild(intro);
  modalEl.appendChild(sectionsBodyEl);
  modalEl.appendChild(footer);
  document.body.appendChild(modalEl);
  document.body.style.overflow = 'hidden';
  renderSections();
  return true;
}
function closeFreeSpace(){
  if(!modalEl) return;
  if(modalEl.parentNode) modalEl.parentNode.removeChild(modalEl);
  modalEl = null;
  sectionsBodyEl = null;
  footerTotalEl = null;
  footerBtnEl = null;
  selected = null;
  currentSections = null;
  byId = null;
  if(typeof document !== 'undefined' && document.body) document.body.style.overflow = '';
}
function isOpen(){
  return !!modalEl;
}

root.LuminaFreeSpace = {
  openFreeSpace: openFreeSpace,
  closeFreeSpace: closeFreeSpace,
  isOpen: isOpen,
  liberatableSummary: liberatableSummary,
  /* Internos expostos só para testes (não usar no app). */
  _test: {
    isScreenshot: isScreenshot,
    isOldScreenshot: isOldScreenshot,
    computeSections: computeSections,
    sumSize: sumSize,
    countSizeLabel: countSizeLabel
  }
};
})();

/* Lumina Galeria — Fotos duplicadas (v2.3.0, feature 3/6).
   Script clássico, sem import/export. Expõe um único global:
   window.LuminaDuplicates = { openDuplicates, closeDuplicates }.
   A análise SÓ roda quando o usuário abre a tela (nunca na abertura do
   app), em lotes com progresso visível e botão de cancelamento.
   Detecção:
   - Fotos: hash médio (average hash) 16x16 em tons de cinza da miniatura
     (via thumbFor) + mesmo tamanho em bytes. Só agrupa com MESMO hash
     E MESMO tamanho, para reduzir falsos positivos.
   - Vídeos: mesmo tamanho + mesma duração arredondada (em segundos).
   Excluir NUNCA apaga de vez: manda para a Lixeira via deleteItems().
   Fonte: o array global `items` direto (não visibleItems, que respeita
   o filtro/ocultos atuais — ver INTEGRATION-duplicates.md). Exclui itens
   já na Lixeira (trashHas) e do Cofre (window.LuminaVault.isVaulted,
   quando existir — ainda não existe na v2.2.1).
   Tudo protegido: se um global necessário não existir, falha com
   console.warn + toast e nunca quebra o app na carga. */
(function(){
'use strict';

/* ---------- Funções puras (testáveis em node via _test) ---------- */

/* Hash médio a partir de 256 valores de cinza (0-255), na ordem de
   leitura do canvas 16x16. Média dos pixels -> 1 bit por pixel
   (1 quando >= média). Devolve 64 caracteres hex (256 bits). */
function averageHashFromGray(gray){
  var sum = 0, i;
  for(i = 0; i < gray.length; i++) sum += gray[i];
  var avg = gray.length ? sum / gray.length : 0;
  var hex = '';
  for(i = 0; i < gray.length; i += 4){
    var nib = 0, b;
    for(b = 0; b < 4; b++) nib = (nib << 1) | (gray[i + b] >= avg ? 1 : 0);
    hex += nib.toString(16);
  }
  return hex;
}

/* Chaves de agrupamento. Fotos: hash + tamanho. Vídeos: tamanho +
   duração arredondada (segundos). */
function photoKey(hashHex, size){ return 'p|' + hashHex + '|' + (size || 0); }
function videoKey(size, duration){ return 'v|' + (size || 0) + '|' + Math.round(duration || 0); }

/* Agrupa entradas {item, key, thumb} por chave. key null = não
   analisado (sem miniatura/hash). Só grupos com 2+ itens viram
   duplicadas; o mantido é o MAIS RECENTE do grupo (maior date).
   Devolve {groups:[{keep, others, members}], skipped}. */
function buildGroups(entries){
  var map = new Map(), skipped = 0, i, e;
  for(i = 0; i < entries.length; i++){
    e = entries[i];
    if(!e || !e.key){ skipped++; continue; }
    if(!map.has(e.key)) map.set(e.key, []);
    map.get(e.key).push(e);
  }
  var groups = [];
  map.forEach(function(list){
    if(list.length < 2) return;
    var sorted = list.slice().sort(function(a, b){
      return (b.item.date || 0) - (a.item.date || 0);
    });
    groups.push({keep: sorted[0], others: sorted.slice(1), members: sorted});
  });
  groups.sort(function(a, b){ return (b.keep.item.date || 0) - (a.keep.item.date || 0); });
  return {groups: groups, skipped: skipped};
}

/* ---------- Acesso seguro aos globais do app.js ---------- */
/* `items`, `trash`, `thumbFor`, `deleteItems`, `toast` etc. são
   declarações top-level de app.js (let/function): NÃO vivem em
   window.*, mas são visíveis de scripts clássicos carregados DEPOIS
   de app.js. O try/catch cobre o caso de duplicates.js ser carregado
   antes ou sozinho (TDZ/ReferenceError). */
function getItems(){
  try{ return (typeof items !== 'undefined' && Array.isArray(items)) ? items : null; }
  catch(e){ return null; }
}
function isInTrash(it){
  try{
    if(typeof trashHas === 'function') return !!trashHas(it);
    if(typeof trash !== 'undefined' && Array.isArray(trash)){
      return trash.some(function(t){ return t.id === it.id || (it.uri && t.uri && t.uri === it.uri); });
    }
  }catch(e){}
  return false;
}
function isVaultedId(id){
  try{
    var v = (typeof window !== 'undefined') ? window.LuminaVault : null;
    if(v && typeof v.isVaulted === 'function'){
      try{ return !!v.isVaulted(id); }catch(e){ return false; }
    }
  }catch(e){}
  return false;
}
function callToast(msg){
  try{ if(typeof toast === 'function'){ toast(msg); return true; } }catch(e){}
  return false;
}
function fail(msg){
  try{ console.warn('[LuminaDuplicates] ' + msg); }catch(e){}
  callToast(msg);
  return false;
}
function fmtDateSafe(ms){
  try{ if(typeof fmtDate === 'function') return fmtDate(ms); }catch(e){}
  if(!ms) return '—';
  try{ return new Date(ms).toLocaleString('pt-BR', {day:'2-digit', month:'2-digit', year:'numeric', hour:'2-digit', minute:'2-digit'}); }
  catch(e){ return String(ms); }
}
function fmtSizeSafe(b){
  try{ if(typeof fmtSize === 'function') return fmtSize(b); }catch(e){}
  if(b == null) return '—';
  if(b < 1024) return b + ' B';
  if(b < 1048576) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1048576).toFixed(1) + ' MB';
}
function escHtml(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
    return {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c];
  });
}
function withTimeout(promise, ms, fallback){
  return Promise.race([
    promise,
    new Promise(function(res){ setTimeout(function(){ res(fallback); }, ms); })
  ]);
}
function tick(){
  return new Promise(function(res){ setTimeout(res, 0); });
}

/* ---------- Hash a partir de uma imagem (miniatura) ---------- */
function hashFromImage(img){
  var c = document.createElement('canvas');
  c.width = 16; c.height = 16;
  var ctx = c.getContext('2d');
  if(!ctx) return null;
  ctx.drawImage(img, 0, 0, 16, 16);
  /* getImageData lança se o canvas estiver "tainted" (ex.: miniatura
     vinda de content:// sem CORS) — quem chama trata null como
     "não analisado". */
  var d = ctx.getImageData(0, 0, 16, 16).data;
  var gray = new Array(256), i, o;
  for(i = 0; i < 256; i++){
    o = i * 4;
    gray[i] = Math.round(0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2]);
  }
  return averageHashFromGray(gray);
}
function hashFromSrc(src){
  return new Promise(function(resolve){
    if(!src){ resolve(null); return; }
    var img = new Image(), done = false;
    var timer = setTimeout(function(){ finish(null); }, 5000);
    function finish(v){
      if(done) return;
      done = true;
      clearTimeout(timer);
      img.onload = img.onerror = null;
      resolve(v);
    }
    img.onload = function(){
      try{ finish(hashFromImage(img)); }
      catch(e){ finish(null); }
    };
    img.onerror = function(){ finish(null); };
    try{ img.src = src; }catch(e){ finish(null); }
  });
}

/* ---------- Estado da tela ---------- */
var CHUNK = 20;            /* itens por lote (não trava a tela) */
var THUMB_TIMEOUT_MS = 8000;
var currentRun = 0;        /* invalida análises antigas ao reabrir */
var cancelled = false;
var analysing = false;
var lastResult = null;     /* {groups, skipped, total, analysed} */
var els = null;            /* referências ao DOM da tela */

function hasDom(){
  return (typeof document !== 'undefined') && !!document.createElement;
}

function buildDom(){
  if(els) return els;
  var root = document.createElement('div');
  root.id = 'dupScreen';
  root.className = 'dup-screen';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Fotos duplicadas');
  root.hidden = true;
  root.innerHTML =
    '<div class="dup-top">' +
      '<button class="dup-back" type="button" aria-label="Voltar">‹</button>' +
      '<div class="dup-title"><span class="dup-crumb">Biblioteca</span><h2>Fotos duplicadas</h2></div>' +
      '<button class="dup-cancel btn" type="button" hidden>Cancelar</button>' +
    '</div>' +
    '<div class="dup-body">' +
      '<div class="dup-progress" hidden>' +
        '<p class="dup-progress-text"></p>' +
        '<div class="dup-bar"><div class="dup-bar-fill"></div></div>' +
      '</div>' +
      '<p class="dup-summary" hidden></p>' +
      '<div class="dup-actions-top" hidden>' +
        '<button class="btn danger dup-delete-all" type="button">Apagar todas as duplicadas</button>' +
      '</div>' +
      '<div class="dup-groups"></div>' +
      '<div class="dup-empty" hidden>' +
        '<div class="dup-empty-ico">🖼️</div>' +
        '<p class="dup-empty-text">Nenhuma foto duplicada encontrada.</p>' +
        '<p class="dup-empty-sub"></p>' +
      '</div>' +
    '</div>';
  document.body.appendChild(root);
  els = {
    root: root,
    back: root.querySelector('.dup-back'),
    cancel: root.querySelector('.dup-cancel'),
    progress: root.querySelector('.dup-progress'),
    progressText: root.querySelector('.dup-progress-text'),
    barFill: root.querySelector('.dup-bar-fill'),
    summary: root.querySelector('.dup-summary'),
    actionsTop: root.querySelector('.dup-actions-top'),
    deleteAll: root.querySelector('.dup-delete-all'),
    groups: root.querySelector('.dup-groups'),
    empty: root.querySelector('.dup-empty'),
    emptySub: root.querySelector('.dup-empty-sub')
  };
  els.back.addEventListener('click', closeDuplicates);
  els.cancel.addEventListener('click', function(){
    cancelled = true;
    els.cancel.hidden = true;
    setProgressText('Cancelando…');
  });
  els.deleteAll.addEventListener('click', deleteAllDuplicates);
  return els;
}

function setProgressText(t){ if(els) els.progressText.textContent = t; }
function setProgress(done, total){
  if(!els) return;
  setProgressText('Analisando ' + done + ' de ' + total + '…');
  els.barFill.style.width = (total ? Math.round(done / total * 100) : 0) + '%';
}

/* ---------- Coleta da fonte ---------- */
function collectSource(){
  var all = getItems();
  if(!all) return null;
  var out = [], i, it;
  for(i = 0; i < all.length; i++){
    it = all[i];
    if(!it || !it.id) continue;
    if(isInTrash(it)) continue;      /* já está na Lixeira */
    if(isVaultedId(it.id)) continue; /* Cofre (quando existir) */
    out.push(it);
  }
  return out;
}

/* ---------- Análise em lotes ---------- */
async function analyse(runId, source){
  var total = source.length, done = 0;
  var entries = [];
  var i, j, it, key, thumb, hash;
  for(i = 0; i < source.length; i += CHUNK){
    if(cancelled || runId !== currentRun) return null;
    var chunk = source.slice(i, i + CHUNK);
    for(j = 0; j < chunk.length; j++){
      if(cancelled || runId !== currentRun) return null;
      it = chunk[j];
      key = null; thumb = '';
      try{
        if(it.type === 'video'){
          /* Vídeo: agrupa por tamanho + duração; a miniatura é só
             para exibir — se falhar, o vídeo continua agrupado. */
          if(it.size > 0) key = videoKey(it.size, it.duration);
          try{ thumb = await withTimeout(thumbFor(it), THUMB_TIMEOUT_MS, ''); }
          catch(e){ thumb = ''; }
          if(!thumb) thumb = '';
        } else {
          /* Foto: precisa da miniatura para o hash médio. Sem
             miniatura (ou canvas tainted) = não analisada. */
          try{ thumb = await withTimeout(thumbFor(it), THUMB_TIMEOUT_MS, ''); }
          catch(e){ thumb = ''; }
          if(thumb){
            try{ hash = await hashFromSrc(thumb); }
            catch(e){ hash = null; }
            if(hash) key = photoKey(hash, it.size);
          }
        }
      }catch(e){ key = null; }
      entries.push({item: it, key: key, thumb: thumb || ''});
      done++;
      setProgress(done, total);
    }
    await tick(); /* devolve o controle à tela entre lotes */
  }
  if(cancelled || runId !== currentRun) return null;
  var res = buildGroups(entries);
  res.total = total;
  res.analysed = total - res.skipped;
  return res;
}

/* ---------- Render ---------- */
function thumbHtml(entry, badge){
  var it = entry.item;
  var media = entry.thumb
    ? '<img src="' + escHtml(entry.thumb) + '" alt="" loading="lazy" />'
    : '<span class="dup-ph">' + (it.type === 'video' ? '🎬' : '🖼️') + '</span>';
  return '<figure class="dup-thumb' + (badge === 'keep' ? ' keep' : ' del') + '">' +
    media +
    '<figcaption>' +
      (badge === 'keep'
        ? '<span class="dup-badge keep">✓ Manter</span>'
        : '<span class="dup-badge del">Será apagada</span>') +
      '<span class="dup-meta">' + escHtml(it.name || '') + '</span>' +
      '<span class="dup-meta dim">' + escHtml(fmtDateSafe(it.date)) + ' · ' + escHtml(fmtSizeSafe(it.size)) + '</span>' +
    '</figcaption></figure>';
}

function dupSummaryText(res){
  var dupCount = 0, g;
  for(g = 0; g < res.groups.length; g++) dupCount += res.groups[g].others.length;
  return res.analysed + ' item(ns) analisado(s) · ' +
    res.groups.length + ' grupo(s) de duplicadas · ' +
    dupCount + ' item(ns) duplicado(s)' +
    (res.skipped ? ' · ' + res.skipped + ' não analisado(s) (sem miniatura)' : '');
}
function dupCountOf(res){
  var n = 0, g;
  for(g = 0; g < res.groups.length; g++) n += res.groups[g].others.length;
  return n;
}

function renderResults(res){
  lastResult = res;
  els.progress.hidden = true;
  els.cancel.hidden = true;
  var dupCount = dupCountOf(res);
  els.summary.textContent = dupSummaryText(res);
  els.summary.hidden = false;
  els.groups.innerHTML = '';
  if(!res.groups.length){
    els.actionsTop.hidden = true;
    els.empty.hidden = false;
    var emptyText = els.root.querySelector('.dup-empty-text');
    if(emptyText) emptyText.textContent = res.emptyMessage || 'Nenhuma foto duplicada encontrada.';
    els.emptySub.textContent = res.analysed + ' item(ns) analisado(s)' +
      (res.skipped ? ' · ' + res.skipped + ' sem miniatura (não analisados).' : '.');
    return;
  }
  els.empty.hidden = true;
  els.actionsTop.hidden = false;
  els.deleteAll.textContent = 'Apagar todas as duplicadas (' + dupCount + ')';
  res.groups.forEach(function(group, gi){
    var card = document.createElement('section');
    card.className = 'dup-group';
    card.dataset.group = String(gi);
    var thumbs = thumbHtml(group.keep, 'keep') +
      group.others.map(function(o){ return thumbHtml(o, 'del'); }).join('');
    card.innerHTML =
      '<header class="dup-group-head">Grupo ' + (gi + 1) + ' · ' + group.members.length +
      ' itens · ' + group.others.length + ' será(ão) apagada(s)</header>' +
      '<div class="dup-thumbs">' + thumbs + '</div>' +
      '<button class="btn danger dup-del-group" type="button">Apagar duplicadas</button>';
    card.querySelector('.dup-del-group').addEventListener('click', function(){
      deleteGroup(card, group);
    });
    els.groups.appendChild(card);
  });
}

/* ---------- Exclusão (sempre para a Lixeira, via deleteItems) ---------- */
/* deleteItems() já pede confirmação (confirm) e mostra o toast; por
   isso NÃO pedimos outro confirm aqui — um por ação basta. Depois de
   excluir, conferimos no array `items` se os itens sumiram (se o
   usuário cancelou o confirm, nada muda) e atualizamos a tela. */
function stillInItems(id){
  var all = getItems();
  return !!all && all.some(function(x){ return x.id === id; });
}
function pruneGroups(){
  if(!lastResult) return;
  /* Mantém só os grupos que ainda têm duplicadas no array `items`
     (o resto foi movido para a Lixeira) e re-renderiza a lista. */
  lastResult.groups = lastResult.groups.filter(function(group){
    group.others = group.others.filter(function(o){ return stillInItems(o.item.id); });
    group.members = [group.keep].concat(group.others);
    return group.others.length > 0;
  });
  renderResults(lastResult);
}
async function deleteGroup(card, group){
  if(typeof deleteItems !== 'function') return fail('Não foi possível excluir: função de exclusão indisponível.');
  try{
    await deleteItems(group.others.map(function(o){ return o.item; }));
  }catch(e){
    return fail('Não foi possível mover para a Lixeira.');
  }
  if(group.others.every(function(o){ return !stillInItems(o.item.id); })){
    if(card && card.remove) card.remove();
    lastResult.groups = lastResult.groups.filter(function(g){ return g !== group; });
    if(!lastResult.groups.length){
      renderResults(lastResult);
    } else {
      els.summary.textContent = dupSummaryText(lastResult);
      els.deleteAll.textContent = 'Apagar todas as duplicadas (' + dupCountOf(lastResult) + ')';
    }
  }
  /* Se nada sumiu, o usuário cancelou o confirm — a tela fica igual. */
}
async function deleteAllDuplicates(){
  if(!lastResult || !lastResult.groups.length) return;
  if(typeof deleteItems !== 'function') return fail('Não foi possível excluir: função de exclusão indisponível.');
  var all = [];
  lastResult.groups.forEach(function(g){
    g.others.forEach(function(o){ all.push(o.item); });
  });
  if(!all.length) return;
  try{
    /* Um único confirm (dentro de deleteItems) para todos os grupos. */
    await deleteItems(all);
  }catch(e){
    return fail('Não foi possível mover para a Lixeira.');
  }
  if(lastResult) lastResult.emptyMessage = 'Duplicadas movidas para a Lixeira.';
  pruneGroups();
}

/* ---------- Abrir / fechar ---------- */
function openDuplicates(){
  if(!hasDom()) return fail('Fotos duplicadas indisponível neste ambiente.');
  if(typeof thumbFor !== 'function') return fail('Fotos duplicadas indisponível: miniaturas indisponíveis.');
  if(typeof deleteItems !== 'function') return fail('Fotos duplicadas indisponível: exclusão indisponível.');
  var source = collectSource();
  if(source === null) return fail('Fotos duplicadas indisponível: lista de mídias indisponível.');
  buildDom();
  currentRun++;
  var runId = currentRun;
  cancelled = false;
  analysing = true;
  lastResult = null;
  els.root.hidden = false;
  els.groups.innerHTML = '';
  els.summary.hidden = true;
  els.empty.hidden = true;
  els.actionsTop.hidden = true;
  els.progress.hidden = false;
  els.cancel.hidden = false;
  setProgress(0, source.length);
  if(!source.length){
    analysing = false;
    els.progress.hidden = true;
    els.cancel.hidden = true;
    renderResults({groups: [], skipped: 0, total: 0, analysed: 0});
    return true;
  }
  analyse(runId, source).then(function(res){
    analysing = false;
    if(!res) return; /* cancelado ou tela reaberta */
    if(runId !== currentRun) return;
    renderResults(res);
  }).catch(function(e){
    analysing = false;
    try{ console.warn('[LuminaDuplicates] análise falhou', e); }catch(err){}
    if(runId !== currentRun) return;
    els.progress.hidden = true;
    els.cancel.hidden = true;
    callToast('Não foi possível analisar as duplicadas.');
  });
  return true;
}

function closeDuplicates(){
  cancelled = true; /* interrompe a análise em andamento, se houver */
  currentRun++;     /* invalida lotes/awaits pendentes */
  analysing = false;
  if(els){
    els.root.hidden = true;
    els.cancel.hidden = true;
  }
}

/* ---------- Export ---------- */
var api = {openDuplicates: openDuplicates, closeDuplicates: closeDuplicates, version: '2.3.0'};
/* Funções puras expostas só para testes (node): não fazem parte da API. */
api._test = {
  averageHashFromGray: averageHashFromGray,
  photoKey: photoKey,
  videoKey: videoKey,
  buildGroups: buildGroups
};
if(typeof window !== 'undefined'){
  window.LuminaDuplicates = api;
} else if(typeof globalThis !== 'undefined'){
  globalThis.LuminaDuplicates = api;
}

})();

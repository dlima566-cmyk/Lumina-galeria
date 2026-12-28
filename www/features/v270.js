/* Lumina Galeria 2.7.0 — edição de vídeo (itens 7–13):
   7 filtros/ajustes · 8 texto · 9 formato/girar/espelhar · 10 áudio ·
   11 juntar/dividir/remover trecho · 12 comprimir · 13 fotos→vídeo.
   Script clássico, sem CDN/rede. Carregar DEPOIS de app.js e v260.js.
   Injeta a própria UI no body; só liga cliques nos botões que o HTML
   já traz (#btnEditVideo, #btnVideoEditCard, #btnMergeCard,
   #btnSlideshowCard) e controla a visibilidade do #btnEditVideo.
   O original NUNCA é alterado: tudo exporta uma cópia nova pelo
   plugin nativo LuminaMedia (contrato exportVideo/cancelVideoExport/
   extractAudio/getVideoInfo + evento videoExportProgress).
   Expõe window.LuminaVideoEdit. */
(function(){
'use strict';

/* ---------- utilidades / pontes com o app.js ---------- */
function safeToast(msg){
  try{ if(typeof toast === 'function'){ toast(msg); return; } }catch(e){}
  try{ if(typeof window.toast === 'function') window.toast(msg); }catch(e){}
}
function plugin(){
  try{ if(typeof LuminaMedia === 'function'){ var p = LuminaMedia(); if(p) return p; } }catch(e){}
  try{
    if(window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LuminaMedia)
      return window.Capacitor.Plugins.LuminaMedia;
  }catch(e){}
  return null;
}
function allItems(){
  try{ if(typeof items !== 'undefined' && Array.isArray(items)) return items; }catch(e){}
  return [];
}
function visiblePool(){
  return allItems().filter(function(x){
    if(window.LuminaVault && LuminaVault.isVaulted(x.id)) return false;
    try{ if(typeof hidden !== 'undefined' && hidden.has(x.id)) return false; }catch(e){}
    try{ if(typeof trashHas === 'function' && trashHas(x)) return false; }catch(e){}
    return true;
  }).sort(function(a,b){ return (b.date||0) - (a.date||0); });
}
function getSrc(item){
  try{ if(typeof fullSrc === 'function') return fullSrc(item); }catch(e){}
  return Promise.resolve(item && (item.blobUrl || item.uri || ''));
}
function getThumb(item){
  try{ if(typeof thumbFor === 'function') return thumbFor(item); }catch(e){}
  return getSrc(item);
}
function currentItemSafe(){
  try{ if(typeof currentItem === 'function') return currentItem() || null; }catch(e){}
  return null;
}
function isTrashItem(item){
  try{ if(typeof trashHas === 'function') return !!trashHas(item); }catch(e){}
  return false;
}
function refreshGallery(){
  try{ if(typeof ensurePermissionsAndScan === 'function') ensurePermissionsAndScan(); }catch(e){}
  try{ if(typeof render === 'function') render(); }catch(e){}
}
function escHtml(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}
function clamp(v, lo, hi){
  v = Number(v);
  if(!isFinite(v)) v = lo;
  return Math.min(hi, Math.max(lo, v));
}
function fmtT(sec){
  try{ if(typeof fmtDur === 'function'){ var s = fmtDur(sec); if(s) return s; } }catch(e){}
  sec = Math.max(0, Math.round(sec || 0));
  return Math.floor(sec/60) + ':' + String(sec%60).padStart(2,'0');
}
function fmtSizeSafe(b){
  try{ if(typeof fmtSize === 'function') return fmtSize(b); }catch(e){}
  b = Number(b) || 0;
  if(b < 1024) return b + ' B';
  if(b < 1048576) return (b/1024).toFixed(1) + ' KB';
  if(b < 1073741824) return (b/1048576).toFixed(1) + ' MB';
  return (b/1073741824).toFixed(2) + ' GB';
}
function errMsg(e){
  if(!e) return 'erro desconhecido';
  return String(e.message || e.errorMessage || e.code || e);
}
function isCancelError(e){
  return /cancel/i.test(errMsg(e)) || (e && /abort/i.test(String(e.name || '')));
}

/* ================================================================
   Estado + payload (funções puras, testáveis pelo coordenador)

   state = {
     item: item do app (ou uri: 'content://…')     — vídeo único
     items: [item|{uri,clipStartMs,clipEndMs,imageDurationMs}, …]
                                                    — juntar / fotos
     durationSec, width, height,
     brightness -1..1, contrast -1..1, saturation 0..2,
     temperature -1..1, filter ''|vivid|warm|cool|mono|sepia,
     text, textColor, textPosition top|center|bottom,
     textWhole bool, textStartSec, textEndSec,
     cropRatio ''|'9:16'|'1:1'|'16:9'|'4:5',
     cropCenterX 0..1, cropCenterY 0..1,
     rotation 0|90|180|270, mirror bool,
     removeAudio bool, volume 0..2,
     quality 'original'|'alta'|'media'|'leve'
       (ou maxHeight/bitrateKbps explícitos, que têm prioridade),
     removeStartSec/removeEndSec — remover trecho do meio (item único),
     secondsPerPhoto — fotos→vídeo, format 'mp4', jobId opcional
   }
   buildExportOptions(state) → payload pronto p/ plugin.exportVideo:
     { jobId?, items:[{uri, clipStartMs?, clipEndMs?, imageDurationMs?}],
       options:{…contrato nativo…} }
   ================================================================ */
var QUALITY_PRESETS = {
  original: {label:'Original',        maxHeight:0,    bitrateKbps:0},
  alta:     {label:'Alta · até 1080p', maxHeight:1080, bitrateKbps:8000},
  media:    {label:'Média · até 720p', maxHeight:720,  bitrateKbps:4000},
  leve:     {label:'Leve · até 480p',  maxHeight:480,  bitrateKbps:1800}
};
var FILTERS = [
  {id:'',      label:'Nenhum'},
  {id:'vivid', label:'Vívido'},
  {id:'warm',  label:'Quente'},
  {id:'cool',  label:'Frio'},
  {id:'mono',  label:'Preto e branco'},
  {id:'sepia', label:'Sépia'}
];
function defaultState(item){
  item = item || {};
  return {
    item: item, uri: item.uri || '',
    durationSec: Number(item.duration) || 0,
    width: Number(item.width) || 0, height: Number(item.height) || 0,
    hasAudio: null,
    brightness:0, contrast:0, saturation:1, temperature:0, filter:'',
    text:'', textColor:'#FFFFFF', textPosition:'bottom',
    textWhole:true, textStartSec:0, textEndSec:Number(item.duration) || 0,
    cropRatio:'', cropCenterX:0.5, cropCenterY:0.5,
    rotation:0, mirror:false,
    removeAudio:false, volume:1,
    quality:'original',
    cutMode:'none',            // 'none' | 'remove' | 'split'
    removeStartSec:0, removeEndSec:0, splitAtSec:0,
    secondsPerPhoto:3, format:'mp4'
  };
}
function uriOf(x){
  if(!x) return '';
  if(typeof x === 'string') return x;
  return x.uri || '';
}
function payloadItem(x, secondsPerPhoto){
  var out = {uri: uriOf(x)};
  if(x && typeof x === 'object'){
    if(x.clipStartMs != null) out.clipStartMs = Math.max(0, Math.round(x.clipStartMs));
    else if(x.clipStartSec != null) out.clipStartMs = Math.max(0, Math.round(x.clipStartSec * 1000));
    if(x.clipEndMs != null) out.clipEndMs = Math.max(0, Math.round(x.clipEndMs));
    else if(x.clipEndSec != null) out.clipEndMs = Math.max(0, Math.round(x.clipEndSec * 1000));
    if(x.imageDurationMs != null) out.imageDurationMs = Math.max(0, Math.round(x.imageDurationMs));
    else if(secondsPerPhoto) out.imageDurationMs = Math.round(secondsPerPhoto * 1000);
  }
  return out;
}
function buildOptions(state){
  var durMs = Math.round((Number(state.durationSec) || 0) * 1000);
  var text = String(state.text || '').trim();
  var options = {
    brightness: clamp(state.brightness, -1, 1),
    contrast: clamp(state.contrast, -1, 1),
    saturation: clamp(state.saturation == null ? 1 : state.saturation, 0, 2),
    temperature: clamp(state.temperature, -1, 1),
    filter: FILTERS.some(function(f){ return f.id === state.filter; }) ? state.filter : '',
    text: text,
    textPosition: ['top','center','bottom'].indexOf(state.textPosition) >= 0 ? state.textPosition : 'bottom',
    textColor: /^#[0-9a-fA-F]{6}$/.test(state.textColor || '') ? state.textColor : '#FFFFFF',
    cropRatio: ['9:16','1:1','16:9','4:5'].indexOf(state.cropRatio) >= 0 ? state.cropRatio : '',
    cropCenterX: clamp(state.cropCenterX == null ? 0.5 : state.cropCenterX, 0, 1),
    cropCenterY: clamp(state.cropCenterY == null ? 0.5 : state.cropCenterY, 0, 1),
    rotation: [0,90,180,270].indexOf(Number(state.rotation)) >= 0 ? Number(state.rotation) : 0,
    mirror: !!state.mirror,
    removeAudio: !!state.removeAudio,
    volume: state.removeAudio ? 0 : clamp(state.volume == null ? 1 : state.volume, 0, 2),
    format: state.format || 'mp4'
  };
  if(text){
    if(state.textWhole){
      options.textStartMs = 0;
      if(durMs > 0) options.textEndMs = durMs;
    } else {
      var ts = Math.max(0, Math.round((Number(state.textStartSec) || 0) * 1000));
      var te = Math.round((Number(state.textEndSec) || 0) * 1000);
      options.textStartMs = ts;
      if(te > ts) options.textEndMs = te;
      else if(durMs > ts) options.textEndMs = durMs;
    }
  }
  var preset = QUALITY_PRESETS[state.quality] || QUALITY_PRESETS.original;
  var maxHeight = state.maxHeight != null ? Number(state.maxHeight) : preset.maxHeight;
  var bitrateKbps = state.bitrateKbps != null ? Number(state.bitrateKbps) : preset.bitrateKbps;
  if(maxHeight > 0) options.maxHeight = Math.round(maxHeight);
  if(bitrateKbps > 0) options.bitrateKbps = Math.round(bitrateKbps);
  if(state.secondsPerPhoto) options.secondsPerPhoto = clamp(state.secondsPerPhoto, 0.5, 30);
  return options;
}
function buildExportOptions(state){
  state = state || {};
  var items;
  if(Array.isArray(state.items) && state.items.length){
    items = state.items.map(function(x){ return payloadItem(x, state.secondsPerPhoto); });
  } else {
    var uri = state.uri || uriOf(state.item);
    var dur = Number(state.durationSec) || 0;
    var rs = Number(state.removeStartSec) || 0;
    var re = Number(state.removeEndSec) || 0;
    var removeValid = state.cutMode === 'remove' && dur > 0 &&
      rs >= 0 && re > rs + 0.05 && rs < dur - 0.05;
    if(removeValid){
      // Remover o trecho do meio = exportar os dois pedaços que sobram.
      items = [];
      if(rs > 0.05) items.push({uri:uri, clipStartMs:0, clipEndMs:Math.round(rs * 1000)});
      if(re < dur - 0.05) items.push({uri:uri, clipStartMs:Math.round(re * 1000), clipEndMs:Math.round(dur * 1000)});
      if(!items.length) items = [{uri:uri}];
    } else {
      items = [{uri:uri}];
    }
  }
  var payload = {items: items, options: buildOptions(state)};
  if(state.jobId) payload.jobId = state.jobId;
  return payload;
}
/* Dividir em 2 arquivos: dois payloads (parte 1 e parte 2).
   O texto não vai nas partes (os tempos dele são do vídeo inteiro). */
function buildSplitPayloads(state){
  state = state || {};
  var uri = state.uri || uriOf(state.item);
  var dur = Number(state.durationSec) || 0;
  var at = clamp(state.splitAtSec, 0, dur || 0);
  var opts = buildOptions(state);
  opts.text = ''; delete opts.textStartMs; delete opts.textEndMs;
  return [
    {items:[{uri:uri, clipStartMs:0, clipEndMs:Math.round(at * 1000)}], options:Object.assign({}, opts)},
    {items:[{uri:uri, clipStartMs:Math.round(at * 1000), clipEndMs:Math.round(dur * 1000)}], options:Object.assign({}, opts)}
  ];
}
/* Estimativa de tamanho: duração × (bitrate do vídeo + ~128 kbps de
   áudio, se houver). Devolve bytes ou 0 quando não dá para estimar. */
function estimateSizeBytes(state){
  state = state || {};
  var dur = Number(state.durationSec) || 0;
  if(state.items && state.items.length && state.secondsPerPhoto)
    dur = state.items.length * Number(state.secondsPerPhoto);
  if(!(dur > 0)) return 0;
  var preset = QUALITY_PRESETS[state.quality] || QUALITY_PRESETS.original;
  var kbps = state.bitrateKbps != null ? Number(state.bitrateKbps) : preset.bitrateKbps;
  if(!(kbps > 0)) return 0; // qualidade original: sem alvo, sem estimativa
  var audioKbps = state.removeAudio ? 0 : 128;
  return Math.round(dur * (kbps + audioKbps) * 1000 / 8);
}
function summarizeChanges(state){
  var parts = [];
  if(state.filter) parts.push('filtro ' + (FILTERS.filter(function(f){ return f.id === state.filter; })[0] || {}).label);
  if(state.brightness || state.contrast || state.saturation !== 1 || state.temperature) parts.push('ajustes de cor');
  if(String(state.text || '').trim()) parts.push('texto');
  if(state.cropRatio) parts.push('formato ' + state.cropRatio);
  if(state.rotation) parts.push('girado ' + state.rotation + '°');
  if(state.mirror) parts.push('espelhado');
  if(state.removeAudio) parts.push('sem áudio');
  else if(state.volume !== 1) parts.push('volume ' + Math.round(state.volume * 100) + '%');
  if(state.cutMode === 'remove') parts.push('trecho removido');
  if(state.quality && state.quality !== 'original') parts.push('qualidade ' + (QUALITY_PRESETS[state.quality] || {}).label);
  return parts;
}

/* ---------- folha/modal genérico (picker, configurações) ---------- */
function openSheet(title){
  closeSheet();
  var ov = document.createElement('div');
  ov.className = 'v270-sheet'; ov.id = 'v270Sheet';
  ov.setAttribute('role','dialog'); ov.setAttribute('aria-modal','true');
  ov.setAttribute('aria-label', title);
  ov.innerHTML = '<div class="v270-sheet-card"><div class="v270-head"><h3></h3>' +
    '<button class="v270-x" type="button" aria-label="Fechar">✕</button></div>' +
    '<div class="v270-sheet-body"></div></div>';
  ov.querySelector('h3').textContent = title;
  ov.querySelector('.v270-x').onclick = closeSheet;
  ov.addEventListener('click', function(e){ if(e.target === ov) closeSheet(); });
  document.body.appendChild(ov);
  return ov.querySelector('.v270-sheet-body');
}
function closeSheet(){
  var ov = document.getElementById('v270Sheet');
  if(ov) ov.remove();
}

/* Picker ordenado (mesmo padrão da colagem da 2.6.0): toque marca com
   o número da ordem, toque de novo desmarca. Só entram mídias da
   galeria do aparelho (com uri), pois a exportação nativa lê o uri. */
function pickerGrid(body, list, onPick){
  var gridEl = document.createElement('div');
  gridEl.className = 'v270-picker';
  list.slice(0, 160).forEach(function(it){
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'v270-pick'; b.dataset.id = it.id;
    b.setAttribute('aria-label', it.name || 'Mídia');
    b.innerHTML = '<span class="v270-ph">' + (it.type === 'video' ? '🎬' : '🖼️') + '</span>' +
      '<span class="v270-order"></span>' +
      (it.type === 'video' && it.duration ? '<span class="v270-pick-dur">' + escHtml(fmtT(it.duration)) + '</span>' : '');
    b.onclick = function(){ onPick(it, b); };
    gridEl.appendChild(b);
    getThumb(it).then(function(src){
      if(!src || !b.isConnected) return;
      var img = document.createElement('img');
      img.src = src; img.alt = it.name || ''; img.loading = 'lazy';
      var ph = b.querySelector('.v270-ph'); if(ph) ph.remove();
      b.prepend(img);
    }).catch(function(){});
  });
  body.appendChild(gridEl);
  return gridEl;
}
function openOrderedPicker(cfg){
  // cfg: {title, sub, type:'video'|'image', min, max, confirmLabel, onConfirm}
  var pool = visiblePool().filter(function(x){ return x.type === cfg.type && x.uri; });
  var body = openSheet(cfg.title);
  if(pool.length < cfg.min){
    body.innerHTML = '<p class="v270-sub">' + escHtml(cfg.emptyMsg ||
      'Nenhuma mídia da galeria do aparelho encontrada para isso.') + '</p>';
    return;
  }
  body.innerHTML = '<p class="v270-sub">' + escHtml(cfg.sub) + '</p>' +
    '<p class="v270-status" role="status"></p>';
  var status = body.querySelector('.v270-status');
  var chosen = [];
  function sync(){
    body.querySelectorAll('.v270-pick').forEach(function(b){
      var idx = chosen.findIndex(function(x){ return x.id === b.dataset.id; });
      b.classList.toggle('chosen', idx >= 0);
      b.querySelector('.v270-order').textContent = idx >= 0 ? String(idx + 1) : '';
    });
    status.textContent = chosen.length + ' escolhido(s)' +
      (chosen.length < cfg.min ? ' — escolha pelo menos ' + cfg.min : '') +
      (cfg.max ? ' · máximo ' + cfg.max : '');
    nextBtn.disabled = chosen.length < cfg.min;
  }
  pickerGrid(body, pool, function(it){
    var at = chosen.findIndex(function(x){ return x.id === it.id; });
    if(at >= 0) chosen.splice(at, 1);
    else if(cfg.max && chosen.length >= cfg.max){ safeToast('Máximo de ' + cfg.max + ' itens.'); return; }
    else chosen.push(it);
    sync();
  });
  var row = document.createElement('div');
  row.className = 'v270-row';
  var cancelBtn = document.createElement('button');
  cancelBtn.className = 'v270-btn ghost'; cancelBtn.type = 'button'; cancelBtn.textContent = 'Cancelar';
  cancelBtn.onclick = closeSheet;
  var nextBtn = document.createElement('button');
  nextBtn.className = 'v270-btn primary'; nextBtn.type = 'button';
  nextBtn.textContent = cfg.confirmLabel; nextBtn.disabled = true;
  nextBtn.onclick = function(){ cfg.onConfirm(chosen.slice()); };
  row.appendChild(cancelBtn); row.appendChild(nextBtn);
  body.appendChild(row);
  sync();
}
function openSinglePicker(cfg){
  // cfg: {title, sub, onPick(item)}
  var pool = visiblePool().filter(function(x){ return x.type === 'video' && x.uri; });
  var body = openSheet(cfg.title);
  if(!pool.length){
    body.innerHTML = '<p class="v270-sub">Nenhum vídeo da galeria do aparelho encontrado.</p>';
    return;
  }
  body.innerHTML = '<p class="v270-sub">' + escHtml(cfg.sub) + '</p>';
  pickerGrid(body, pool, function(it){ cfg.onPick(it); });
}

/* ================================================================
   Exportação: um job por vez, progresso %, cancelar, erro na tela,
   sucesso com nome/tamanho + compartilhar/abrir. Serve para o editor,
   juntar, dividir (2 jobs em sequência) e fotos→vídeo.
   ================================================================ */
var exportBusy = false;
var jobCounter = 0;
function setExportButtonsDisabled(disabled){
  document.querySelectorAll('.v270-export-btn').forEach(function(b){
    b.disabled = !!disabled || !!b.dataset.v270Locked;
  });
}
function shareResult(result, mime){
  var p = plugin();
  if(!p || typeof p.shareMedia !== 'function' || !result || !result.uri)
    return Promise.reject(new Error('compartilhar indisponível aqui — o arquivo já está salvo na galeria'));
  return p.shareMedia({items:[{uri:result.uri, name:result.name || '', mime:mime || 'video/mp4'}]});
}
function showResults(body, results, mime, doneMsg){
  var html = '<p class="v270-sub">' + escHtml(doneMsg) + '</p>';
  results.forEach(function(r){
    html += '<div class="v270-result"><strong>' + escHtml(r.name || 'Arquivo exportado') + '</strong>' +
      '<small>' + escHtml(fmtSizeSafe(r.size)) +
      (r.path ? ' · ' + escHtml(r.path) : '') +
      (r.note ? ' · ' + escHtml(r.note) : '') + '</small></div>';
  });
  html += '<p class="v270-status" role="status"></p><div class="v270-row"></div>';
  body.innerHTML = html;
  var status = body.querySelector('.v270-status');
  var row = body.querySelector('.v270-row');
  var p = plugin();
  if(results.length && p && typeof p.shareMedia === 'function'){
    var shareBtn = document.createElement('button');
    shareBtn.className = 'v270-btn'; shareBtn.type = 'button'; shareBtn.textContent = 'Compartilhar';
    shareBtn.onclick = async function(){
      shareBtn.disabled = true;
      try{
        if(results.length === 1) await shareResult(results[0], mime);
        else await p.shareMedia({items: results.map(function(r){
          return {uri:r.uri, name:r.name || '', mime:mime || 'video/mp4'};
        })});
      }catch(e){
        if(!isCancelError(e)) status.textContent = 'Não foi possível compartilhar: ' + errMsg(e);
      }finally{ shareBtn.disabled = false; }
    };
    row.appendChild(shareBtn);
  }
  if(results.length === 1 && p && typeof p.openMedia === 'function'){
    var openBtn = document.createElement('button');
    openBtn.className = 'v270-btn'; openBtn.type = 'button'; openBtn.textContent = 'Abrir';
    openBtn.onclick = function(){
      Promise.resolve(p.openMedia({uri:results[0].uri})).catch(function(e){
        status.textContent = 'Não foi possível abrir: ' + errMsg(e);
      });
    };
    row.appendChild(openBtn);
  }
  var closeBtn = document.createElement('button');
  closeBtn.className = 'v270-btn primary'; closeBtn.type = 'button'; closeBtn.textContent = 'Fechar';
  closeBtn.onclick = function(){ closeProgress(); };
  row.appendChild(closeBtn);
}
var progressOverlay = null;
function closeProgress(){
  if(progressOverlay){ progressOverlay.remove(); progressOverlay = null; }
}
/* payloads: lista de payloads de buildExportOptions/buildSplitPayloads.
   opts: {title, workingMsg, doneMsg, mime} */
async function runExports(payloads, opts){
  opts = opts || {};
  if(exportBusy){ safeToast('Já tem uma exportação em andamento. Espere terminar.'); return null; }
  var p = plugin();
  closeProgress();
  var ov = document.createElement('div');
  ov.className = 'v270-sheet v270-progress-sheet';
  ov.setAttribute('role','dialog'); ov.setAttribute('aria-modal','true');
  ov.setAttribute('aria-label', opts.title || 'Exportando');
  ov.innerHTML = '<div class="v270-sheet-card"><div class="v270-head"><h3></h3></div>' +
    '<div class="v270-progress-body"></div></div>';
  ov.querySelector('h3').textContent = opts.title || 'Exportando vídeo';
  document.body.appendChild(ov);
  progressOverlay = ov;
  var body = ov.querySelector('.v270-progress-body');
  function fail(msg){
    body.innerHTML = '<p class="v270-status v270-error" role="alert"></p>' +
      '<div class="v270-row"><button class="v270-btn primary" type="button">Voltar</button></div>';
    body.querySelector('.v270-status').textContent = msg;
    body.querySelector('button').onclick = closeProgress;
  }
  if(!p || typeof p.exportVideo !== 'function'){
    fail('A exportação de vídeo não está disponível nesta versão do app ' +
      '(o método nativo exportVideo não foi encontrado). Atualize o Lumina e tente de novo.');
    return null;
  }
  var badUri = payloads.some(function(pl){
    return !pl.items || !pl.items.length || pl.items.some(function(i){ return !i.uri; });
  });
  if(badUri){
    fail('Este arquivo não está na galeria do aparelho (foi importado), ' +
      'então não dá para exportar. Abra o vídeo pela galeria do sistema e tente de novo.');
    return null;
  }
  exportBusy = true;
  setExportButtonsDisabled(true);
  body.innerHTML =
    '<p class="v270-sub">' + escHtml(opts.workingMsg || 'Exportando uma cópia nova… o original não é alterado.') + '</p>' +
    '<div class="v270-progress"><div class="v270-bar indeterminate"></div></div>' +
    '<p class="v270-status" role="status">Preparando…</p>' +
    '<div class="v270-row"><button class="v270-btn ghost" type="button" data-act="cancel">Cancelar exportação</button></div>';
  var bar = body.querySelector('.v270-bar');
  var status = body.querySelector('.v270-status');
  var cancelBtn = body.querySelector('[data-act="cancel"]');
  var current = {jobId:null, canceled:false};
  cancelBtn.onclick = function(){
    current.canceled = true;
    cancelBtn.disabled = true;
    status.textContent = 'Cancelando…';
    if(current.jobId && typeof p.cancelVideoExport === 'function'){
      try{ Promise.resolve(p.cancelVideoExport({jobId:current.jobId})).catch(function(){}); }catch(e){}
    }
  };
  var results = [];
  try{
    for(var i = 0; i < payloads.length; i++){
      if(current.canceled) throw new Error('cancelado pelo usuário');
      var jobId = 'v270-' + Date.now().toString(36) + '-' + (++jobCounter);
      current.jobId = jobId;
      var payload = Object.assign({}, payloads[i], {jobId:jobId});
      var partLabel = payloads.length > 1 ? 'Parte ' + (i + 1) + ' de ' + payloads.length + ' · ' : '';
      status.textContent = partLabel + 'Processando…';
      var listenerHandle = null;
      if(typeof p.addListener === 'function'){
        try{
          var maybe = p.addListener('videoExportProgress', function(e){
            if(!e || e.jobId !== jobId) return;
            var pct = clamp(e.percent, 0, 100);
            var overall = Math.round(((i + pct / 100) / payloads.length) * 100);
            bar.classList.remove('indeterminate');
            bar.style.width = overall + '%';
            status.textContent = partLabel + 'Exportando… ' + overall + '%' +
              (e.state ? ' (' + e.state + ')' : '');
          });
          if(maybe && typeof maybe.then === 'function')
            maybe.then(function(h){ listenerHandle = h; }).catch(function(){});
          else listenerHandle = maybe;
        }catch(e){ /* sem progresso: barra indeterminada */ }
      }
      try{
        var r = await p.exportVideo(payload);
        results.push(r || {});
      } finally {
        if(listenerHandle && typeof listenerHandle.remove === 'function'){
          try{ listenerHandle.remove(); }catch(e){}
        }
      }
      bar.classList.remove('indeterminate');
      bar.style.width = Math.round(((i + 1) / payloads.length) * 100) + '%';
    }
    if(current.canceled) throw new Error('cancelado pelo usuário');
    refreshGallery();
    showResults(body, results, opts.mime || 'video/mp4',
      opts.doneMsg || 'Pronto! A cópia foi salva na galeria. O original não foi alterado.');
    return results;
  }catch(e){
    if(current.canceled || isCancelError(e)){
      body.innerHTML = '<p class="v270-sub">Exportação cancelada. Nenhum arquivo novo foi salvo' +
        (results.length ? ' (a parte já concluída continua na galeria)' : '') + '.</p>' +
        '<div class="v270-row"><button class="v270-btn primary" type="button">Fechar</button></div>';
      body.querySelector('button').onclick = closeProgress;
    } else {
      fail('Não foi possível exportar: ' + errMsg(e));
    }
    return null;
  } finally {
    exportBusy = false;
    setExportButtonsDisabled(false);
  }
}

/* Extrair áudio (item 10): chama extractAudio e mostra onde salvou. */
async function extractAudioFlow(item){
  if(exportBusy){ safeToast('Já tem uma exportação em andamento. Espere terminar.'); return; }
  var p = plugin();
  var body = openSheet('🎧 Extrair áudio');
  if(!item || !item.uri){
    body.innerHTML = '<p class="v270-sub">Este vídeo foi importado e não está na galeria do aparelho, ' +
      'então não dá para extrair o áudio dele aqui.</p>';
    return;
  }
  if(!p || typeof p.extractAudio !== 'function'){
    body.innerHTML = '<p class="v270-status v270-error">Extrair áudio não está disponível nesta versão do app ' +
      '(o método nativo extractAudio não foi encontrado).</p>';
    return;
  }
  body.innerHTML = '<p class="v270-sub">Extraindo o áudio de <strong>' + escHtml(item.name || 'vídeo') + '</strong>…</p>' +
    '<div class="v270-progress"><div class="v270-bar indeterminate"></div></div>' +
    '<p class="v270-status" role="status">Processando…</p>';
  exportBusy = true;
  setExportButtonsDisabled(true);
  try{
    var r = await p.extractAudio({uri:item.uri});
    refreshGallery();
    var ext = String((r && r.name) || '').split('.').pop().toLowerCase();
    var mime = ext === 'mp3' ? 'audio/mpeg' : ext === 'wav' ? 'audio/wav' : 'audio/mp4';
    // Reaproveita a tela de resultado, fechando esta folha ao sair.
    showResults(body, [r || {}], mime, 'Áudio extraído e salvo. O vídeo original não foi alterado.');
    var closeBtn = body.querySelector('.v270-row .v270-btn.primary');
    if(closeBtn) closeBtn.onclick = closeSheet;
  }catch(e){
    body.innerHTML = '<p class="v270-status v270-error" role="alert"></p>' +
      '<div class="v270-row"><button class="v270-btn primary" type="button">Fechar</button></div>';
    body.querySelector('.v270-status').textContent = 'Não foi possível extrair o áudio: ' + errMsg(e);
    body.querySelector('button').onclick = closeSheet;
  } finally {
    exportBusy = false;
    setExportButtonsDisabled(false);
  }
}

/* ================================================================
   Editor de um vídeo (itens 7–10, 12 + dividir/remover do 11):
   prévia com filtro CSS ao vivo, moldura de formato arrastável e
   texto sobre o vídeo; abas Ajustes/Texto/Formato/Áudio/Qualidade/
   Cortes e UM botão Exportar que combina tudo que foi mexido.
   ================================================================ */
var editorRoot = null;
function closeEditor(){
  if(!editorRoot) return;
  if(editorRoot._cutTimelines){
    editorRoot._cutTimelines.forEach(function(tl){ try{ tl.destroy(); }catch(e){} });
    editorRoot._cutTimelines = null;
  }
  var v = editorRoot.querySelector('video');
  if(v){ try{ v.pause(); }catch(e){} v.removeAttribute('src'); try{ v.load(); }catch(e){} }
  if(editorRoot._onResize) window.removeEventListener('resize', editorRoot._onResize);
  editorRoot.remove();
  editorRoot = null;
}
function cssFilterFor(state){
  var parts = [];
  if(state.filter === 'vivid') parts.push('saturate(1.45) contrast(1.12)');
  else if(state.filter === 'warm') parts.push('sepia(0.35) saturate(1.2) hue-rotate(-8deg)');
  else if(state.filter === 'cool') parts.push('saturate(1.1) hue-rotate(14deg) brightness(1.03)');
  else if(state.filter === 'mono') parts.push('grayscale(1)');
  else if(state.filter === 'sepia') parts.push('sepia(0.85) contrast(0.95)');
  parts.push('brightness(' + (1 + state.brightness).toFixed(3) + ')');
  parts.push('contrast(' + (1 + state.contrast).toFixed(3) + ')');
  parts.push('saturate(' + state.saturation.toFixed(3) + ')');
  if(state.temperature > 0)
    parts.push('sepia(' + (state.temperature * 0.45).toFixed(3) + ') hue-rotate(' + (-state.temperature * 10).toFixed(1) + 'deg)');
  else if(state.temperature < 0)
    parts.push('hue-rotate(' + (-state.temperature * 18).toFixed(1) + 'deg) saturate(' + (1 + state.temperature * 0.15).toFixed(3) + ')');
  return parts.join(' ');
}
function sliderHtml(id, label, min, max, step, value){
  return '<label class="v270-slider">' + label + ' <span class="v270-val" data-val="' + id + '"></span>' +
    '<input type="range" data-slider="' + id + '" min="' + min + '" max="' + max +
    '" step="' + step + '" value="' + value + '"></label>';
}
function openEditor(item, opts){
  opts = opts || {};
  if(!item || item.type !== 'video'){ safeToast('Editar vídeo é só para vídeos.'); return; }
  closeSheet();
  closeEditor();
  var stageVideo = document.querySelector('#stage video');
  if(stageVideo){ try{ stageVideo.pause(); }catch(e){} }
  var state = defaultState(item);
  var noUri = !item.uri;
  var root = document.createElement('div');
  root.className = 'v270-editor';
  root.setAttribute('role','dialog'); root.setAttribute('aria-modal','true');
  root.setAttribute('aria-label','Editar vídeo');
  root.innerHTML =
    '<div class="v270-editor-head"><button class="v270-x" type="button" data-act="close" aria-label="Fechar">✕</button>' +
    '<h3>🎬 ' + escHtml(item.name || 'Editar vídeo') + '</h3></div>' +
    '<div class="v270-preview-zone"><div class="v270-preview-wrap">' +
    '<video controls playsinline preload="metadata"></video>' +
    '<div class="v270-crop-frame" aria-label="Moldura do formato — arraste para enquadrar"></div>' +
    '<div class="v270-text-overlay pos-bottom"></div>' +
    '</div></div>' +
    '<div class="v270-tabs" role="tablist">' +
    [['ajustes','🎨 Ajustes'],['texto','✍️ Texto'],['formato','📐 Formato'],
     ['audio','🔊 Áudio'],['qualidade','🗜️ Qualidade'],['cortes','✂️ Cortes']]
     .map(function(t){ return '<button class="v270-tab" type="button" role="tab" data-tab="' + t[0] + '">' + t[1] + '</button>'; }).join('') +
    '</div>' +
    '<div class="v270-panels">' +
    (noUri ? '<div class="v270-warn">Este vídeo foi importado e não está na galeria do aparelho, ' +
      'então a exportação fica indisponível. A prévia funciona; para editar de verdade, ' +
      'abra o vídeo pela galeria do sistema.</div>' : '') +

    '<section class="v270-panel" data-panel="ajustes">' +
    '<div class="v270-label">Filtro pronto</div><div class="v270-chips" data-chips="filter">' +
    FILTERS.map(function(f){ return '<button class="v270-chip" type="button" data-value="' + f.id + '">' + f.label + '</button>'; }).join('') +
    '</div>' +
    sliderHtml('brightness','Brilho',-100,100,1,0) +
    sliderHtml('contrast','Contraste',-100,100,1,0) +
    sliderHtml('saturation','Saturação',0,200,1,100) +
    sliderHtml('temperature','Temperatura (frio ↔ quente)',-100,100,1,0) +
    '<div class="v270-row"><button class="v270-btn ghost" type="button" data-act="resetAdjust">Zerar ajustes</button></div>' +
    '<p class="v270-note">A prévia mostra o efeito na hora. Ao exportar, salva uma cópia nova com o filtro aplicado.</p>' +
    '</section>' +

    '<section class="v270-panel" data-panel="texto" hidden>' +
    '<div class="v270-label">Texto sobre o vídeo</div>' +
    '<input class="v270-text-input" type="text" data-text maxlength="120" placeholder="Ex.: Aniversário do Theo 🎂">' +
    '<div class="v270-label">Cor do texto</div><div class="v270-swatches" data-swatches>' +
    ['#FFFFFF','#000000','#FDD663','#F28B82','#A8C7FA','#81C995'].map(function(c){
      return '<button class="v270-swatch" type="button" data-color="' + c + '" style="background:' + c + '" aria-label="Cor ' + c + '"></button>';
    }).join('') +
    '<input class="v270-color-input" type="color" data-color-input value="#FFFFFF" aria-label="Outra cor">' +
    '</div>' +
    '<div class="v270-label">Posição</div><div class="v270-chips" data-chips="textPosition">' +
    [['top','Topo'],['center','Centro'],['bottom','Baixo']].map(function(p){
      return '<button class="v270-chip" type="button" data-value="' + p[0] + '">' + p[1] + '</button>';
    }).join('') + '</div>' +
    '<label class="v270-check"><input type="checkbox" data-text-whole checked> Mostrar no vídeo todo</label>' +
    '<div data-text-range hidden>' +
    sliderHtml('textStartSec','Texto começa em',0,0,0.1,0) +
    sliderHtml('textEndSec','Texto some em',0,0,0.1,0) +
    '</div>' +
    '<p class="v270-note">O texto aparece na prévia do jeito que vai sair no vídeo exportado.</p>' +
    '</section>' +

    '<section class="v270-panel" data-panel="formato" hidden>' +
    '<div class="v270-label">Formato (corte)</div><div class="v270-chips" data-chips="cropRatio">' +
    [['','Original'],['9:16','9:16 · vertical'],['1:1','1:1 · quadrado'],['16:9','16:9 · horizontal'],['4:5','4:5 · retrato']]
      .map(function(r){ return '<button class="v270-chip" type="button" data-value="' + r[0] + '">' + r[1] + '</button>'; }).join('') +
    '</div>' +
    '<p class="v270-note">Com um formato escolhido, arraste a moldura sobre o vídeo para decidir o enquadramento. 9:16 é o formato de status/reels.</p>' +
    '<div class="v270-label">Girar e espelhar</div>' +
    '<div class="v270-chips">' +
    '<button class="v270-chip" type="button" data-act="rotate">⟳ Girar 90°</button>' +
    '<button class="v270-chip" type="button" data-act="mirror">🪞 Espelhar</button>' +
    '</div><p class="v270-status" data-rotate-label role="status"></p>' +
    '</section>' +

    '<section class="v270-panel" data-panel="audio" hidden>' +
    '<p class="v270-status" data-audio-info role="status"></p>' +
    '<label class="v270-check"><input type="checkbox" data-remove-audio> Exportar sem som (tirar o áudio)</label>' +
    sliderHtml('volume','Volume na cópia exportada',0,200,5,100) +
    '<div class="v270-label">Só o som</div>' +
    '<button class="v270-btn v270-export-btn" type="button" data-act="extract"' + (noUri ? ' disabled data-v270-locked="1"' : '') + '>🎧 Extrair áudio deste vídeo</button>' +
    '<p class="v270-note">Extrair salva o áudio como arquivo separado na galeria e mostra onde ficou. O vídeo original não muda.</p>' +
    '</section>' +

    '<section class="v270-panel" data-panel="qualidade" hidden>' +
    '<p class="v270-status" data-quality-info role="status"></p>' +
    '<div class="v270-quality" data-quality-list></div>' +
    '<p class="v270-note">Comprimir diminui o arquivo para mandar no WhatsApp ou economizar espaço. ' +
    'O tamanho é uma estimativa (duração × qualidade escolhida); o arquivo final pode variar um pouco.</p>' +
    '</section>' +

    '<section class="v270-panel" data-panel="cortes" hidden>' +
    '<div class="v270-chips" data-chips="cutMode">' +
    [['none','Sem corte'],['remove','Remover trecho do meio'],['split','Dividir em 2 arquivos']]
      .map(function(m){ return '<button class="v270-chip" type="button" data-value="' + m[0] + '">' + m[1] + '</button>'; }).join('') +
    '</div>' +
    '<div data-cut-remove hidden>' +
    '<div data-remove-timeline></div>' +
    '<p class="v270-cut-label" data-remove-label role="status"></p>' +
    '<p class="v270-note">Arraste as alças vermelhas: o trecho hachurado entre elas sai da cópia exportada (o botão Exportar já faz isso junto com os outros ajustes). Arrastar o meio move o trecho inteiro.</p>' +
    '</div>' +
    '<div data-cut-split hidden>' +
    '<div data-split-timeline></div>' +
    '<p class="v270-cut-label" data-split-label role="status"></p>' +
    '<p class="v270-note">Arraste o ponto na linha do tempo para escolher onde o vídeo se divide; a prévia mostra o quadro daquele instante.</p>' +
    '<button class="v270-btn primary v270-export-btn" type="button" data-act="split"' + (noUri ? ' disabled data-v270-locked="1"' : '') + '>✂️ Dividir em 2 arquivos</button>' +
    '<p class="v270-note">Gera dois vídeos novos (antes e depois do ponto), com os ajustes das outras abas. O texto não vai nas partes.</p>' +
    '</div>' +
    '</section>' +
    '</div>' +
    '<div class="v270-editor-foot"><p class="v270-summary" data-summary></p>' +
    '<div class="v270-foot-row">' +
    '<button class="v270-btn ghost" type="button" data-act="close">Cancelar</button>' +
    '<button class="v270-btn primary v270-export-btn" type="button" data-act="export"' + (noUri ? ' disabled data-v270-locked="1"' : '') + '>Exportar cópia</button>' +
    '</div></div>';
  document.body.appendChild(root);
  editorRoot = root;
  var video = root.querySelector('video');
  var wrap = root.querySelector('.v270-preview-wrap');
  var frame = root.querySelector('.v270-crop-frame');
  var overlay = root.querySelector('.v270-text-overlay');

  /* ----- prévia: filtro, texto, formato, rotação ----- */
  function applyPreview(){
    video.style.filter = cssFilterFor(state);
    video.muted = !!state.removeAudio;
    video.style.transform = 'rotate(' + state.rotation + 'deg)' + (state.mirror ? ' scaleX(-1)' : '');
    overlay.textContent = state.text;
    overlay.style.color = state.textColor;
    overlay.className = 'v270-text-overlay pos-' + state.textPosition;
    syncTextOverlayVisibility();
    layoutPreview();
    var rl = root.querySelector('[data-rotate-label]');
    if(rl) rl.textContent = (state.rotation ? 'Girado ' + state.rotation + '°' : 'Sem giro') +
      (state.mirror ? ' · espelhado' : '');
    var mirrorBtn = root.querySelector('[data-act="mirror"]');
    if(mirrorBtn) mirrorBtn.classList.toggle('active', state.mirror);
    syncSummary();
  }
  function syncTextOverlayVisibility(){
    var show = !!String(state.text || '').trim();
    if(show && !state.textWhole){
      var t = video.currentTime || 0;
      show = t >= state.textStartSec && t <= state.textEndSec;
    }
    overlay.style.display = show ? 'block' : 'none';
  }
  video.addEventListener('timeupdate', syncTextOverlayVisibility);
  function layoutPreview(){
    var vw = state.width || video.videoWidth || 16;
    var vh = state.height || video.videoHeight || 9;
    if(state.rotation === 90 || state.rotation === 270){ var tmp = vw; vw = vh; vh = tmp; }
    var availW = Math.min(root.clientWidth || window.innerWidth, 640) - 24;
    var availH = Math.max(160, Math.round((window.innerHeight || 640) * 0.36));
    var scale = Math.min(availW / vw, availH / vh);
    var w = Math.max(120, Math.round(vw * scale));
    var h = Math.max(90, Math.round(vh * scale));
    wrap.style.width = w + 'px';
    wrap.style.height = h + 'px';
    layoutCropFrame(w, h);
  }
  function layoutCropFrame(w, h){
    if(!state.cropRatio){ frame.style.display = 'none'; return; }
    var parts = state.cropRatio.split(':');
    var ratio = Number(parts[0]) / Number(parts[1]);
    var fw = Math.min(w, h * ratio);
    var fh = fw / ratio;
    var cx = clamp(state.cropCenterX * w, fw / 2, w - fw / 2);
    var cy = clamp(state.cropCenterY * h, fh / 2, h - fh / 2);
    frame.style.display = 'block';
    frame.style.width = Math.round(fw) + 'px';
    frame.style.height = Math.round(fh) + 'px';
    frame.style.left = Math.round(cx - fw / 2) + 'px';
    frame.style.top = Math.round(cy - fh / 2) + 'px';
  }
  var drag = null;
  frame.addEventListener('pointerdown', function(e){
    drag = {x:e.clientX, y:e.clientY, cx:state.cropCenterX, cy:state.cropCenterY};
    try{ frame.setPointerCapture(e.pointerId); }catch(err){}
    e.preventDefault();
  });
  frame.addEventListener('pointermove', function(e){
    if(!drag) return;
    var rect = wrap.getBoundingClientRect();
    if(!rect.width || !rect.height) return;
    state.cropCenterX = clamp(drag.cx + (e.clientX - drag.x) / rect.width, 0, 1);
    state.cropCenterY = clamp(drag.cy + (e.clientY - drag.y) / rect.height, 0, 1);
    layoutPreview();
  });
  frame.addEventListener('pointerup', function(e){
    // Toque sem arrastar na moldura = play/pause (ela cobre os controles).
    if(drag && Math.abs(e.clientX - drag.x) < 5 && Math.abs(e.clientY - drag.y) < 5){
      try{ if(video.paused) video.play(); else video.pause(); }catch(err){}
    }
    drag = null;
  });
  frame.addEventListener('pointercancel', function(){ drag = null; });
  root._onResize = layoutPreview;
  window.addEventListener('resize', layoutPreview);

  /* ----- abas ----- */
  var currentEditorTab = 'ajustes';
  function showTab(name){
    currentEditorTab = name;
    if(name === 'cortes' && typeof ensureCutThumbs === 'function') ensureCutThumbs();
    root.querySelectorAll('.v270-tab').forEach(function(t){
      t.classList.toggle('active', t.dataset.tab === name);
    });
    root.querySelectorAll('.v270-panel').forEach(function(pn){
      pn.hidden = pn.dataset.panel !== name;
    });
    layoutPreview();
  }
  root.querySelectorAll('.v270-tab').forEach(function(t){
    t.onclick = function(){ showTab(t.dataset.tab); };
  });

  /* ----- chips genéricos ligados ao estado ----- */
  function wireChips(group, key, onChange){
    var box = root.querySelector('[data-chips="' + group + '"]');
    if(!box) return;
    function sync(){
      box.querySelectorAll('.v270-chip').forEach(function(c){
        c.classList.toggle('active', c.dataset.value === String(state[key]));
      });
    }
    box.querySelectorAll('.v270-chip').forEach(function(c){
      c.onclick = function(){ state[key] = c.dataset.value; sync(); if(onChange) onChange(); applyPreview(); };
    });
    sync();
  }
  wireChips('filter', 'filter');
  wireChips('textPosition', 'textPosition');
  wireChips('cropRatio', 'cropRatio', function(){ state.cropCenterX = 0.5; state.cropCenterY = 0.5; });
  wireChips('cutMode', 'cutMode', function(){
    root.querySelector('[data-cut-remove]').hidden = state.cutMode !== 'remove';
    root.querySelector('[data-cut-split]').hidden = state.cutMode !== 'split';
    if(state.cutMode !== 'none' && typeof ensureCutThumbs === 'function') ensureCutThumbs();
    if(typeof syncCutTimelines === 'function') syncCutTimelines();
  });

  /* ----- sliders ----- */
  var sliderDefs = {
    brightness:     {get:function(){ return state.brightness * 100; }, set:function(v){ state.brightness = v / 100; }, fmt:function(v){ return (v > 0 ? '+' : '') + Math.round(v); }},
    contrast:       {get:function(){ return state.contrast * 100; }, set:function(v){ state.contrast = v / 100; }, fmt:function(v){ return (v > 0 ? '+' : '') + Math.round(v); }},
    saturation:     {get:function(){ return state.saturation * 100; }, set:function(v){ state.saturation = v / 100; }, fmt:function(v){ return Math.round(v) + '%'; }},
    temperature:    {get:function(){ return state.temperature * 100; }, set:function(v){ state.temperature = v / 100; }, fmt:function(v){ return (v > 0 ? '+' : '') + Math.round(v); }},
    volume:         {get:function(){ return state.volume * 100; }, set:function(v){ state.volume = v / 100; }, fmt:function(v){ return Math.round(v) + '%'; }},
    textStartSec:   {get:function(){ return state.textStartSec; }, set:function(v){ state.textStartSec = v; }, fmt:fmtT, time:true},
    textEndSec:     {get:function(){ return state.textEndSec; }, set:function(v){ state.textEndSec = v; }, fmt:fmtT, time:true}
  };
  function syncSlider(id){
    var input = root.querySelector('[data-slider="' + id + '"]');
    var val = root.querySelector('[data-val="' + id + '"]');
    if(!input) return;
    input.value = sliderDefs[id].get();
    if(val) val.textContent = sliderDefs[id].fmt(Number(input.value));
  }
  Object.keys(sliderDefs).forEach(function(id){
    var input = root.querySelector('[data-slider="' + id + '"]');
    if(!input) return;
    input.addEventListener('input', function(){
      sliderDefs[id].set(Number(input.value));
      // Pares de tempo não se cruzam.
      if(id === 'textStartSec' && state.textStartSec > state.textEndSec){ state.textEndSec = state.textStartSec; syncSlider('textEndSec'); }
      if(id === 'textEndSec' && state.textEndSec < state.textStartSec){ state.textStartSec = state.textEndSec; syncSlider('textStartSec'); }
      syncSlider(id);
      if(sliderDefs[id].time && video.readyState >= 1){
        try{ video.currentTime = Number(input.value); }catch(e){}
      }
      applyPreview();
      syncQuality();
    });
    syncSlider(id);
  });

  /* ----- aba Cortes: linha do tempo estilo Google Fotos (2.7.3) -----
     Mesmo componente do "Cortar vídeo" (window.LuminaTimeline, em
     app.js): remover trecho = duas alças vermelhas marcando o que
     sai; dividir = uma alça de ponto. Alimentam o mesmo estado
     (removeStartSec/removeEndSec/splitAtSec) — validação e export
     não mudam. Arrastar pausa a prévia e mostra o quadro daquele
     instante (scrubbing). Miniaturas são geradas uma vez só (na
     linha de remover) e reaproveitadas na de dividir, e só quando a
     aba Cortes é aberta — não pesam quem só ajusta filtro/texto. */
  var removeTl = null, splitTl = null, cutSrc = '', cutThumbsStarted = false;
  function fmtCut(sec, tenths){
    if(window.LuminaTimeline && LuminaTimeline.fmtTime)
      return LuminaTimeline.fmtTime(sec, tenths);
    return fmtT(sec);
  }
  function syncCutLabels(){
    var rl = root.querySelector('[data-remove-label]');
    if(rl){
      var trecho = Math.max(0, state.removeEndSec - state.removeStartSec);
      var tenths = trecho < 15;
      rl.textContent = 'Remover ' + fmtCut(state.removeStartSec, tenths) + ' – ' +
        fmtCut(state.removeEndSec, tenths) + ' · ' +
        (trecho < 60
          ? (tenths ? trecho.toFixed(1).replace('.', ',') : String(Math.round(trecho))) + 's fora'
          : fmtCut(trecho) + ' fora');
    }
    var sl = root.querySelector('[data-split-label]');
    if(sl){
      var dur = state.durationSec || 0;
      var at = clamp(state.splitAtSec, 0, dur || 0);
      sl.textContent = 'Dividir em ' + fmtCut(at, dur < 30) +
        ' · parte 1: ' + fmtCut(at) + ' · parte 2: ' + fmtCut(Math.max(0, dur - at));
    }
  }
  function syncCutTimelines(){
    if(removeTl){
      removeTl.setDuration(state.durationSec);
      removeTl.setRange(state.removeStartSec, state.removeEndSec);
    }
    if(splitTl){
      splitTl.setDuration(state.durationSec);
      splitTl.setPoint(state.splitAtSec);
    }
    syncCutLabels();
  }
  function scrubPreview(t){
    if(video.readyState < 1) return;
    try{ if(!video.paused) video.pause(); }catch(e){}
    try{ video.currentTime = Math.max(0, t); }catch(e){}
  }
  function ensureCutThumbs(){
    if(cutThumbsStarted || !cutSrc || !removeTl) return;
    cutThumbsStarted = true;
    removeTl.loadThumbs(cutSrc).then(function(list){
      if(splitTl && editorRoot === root) splitTl.setThumbs(list);
    }).catch(function(){});
  }
  if(window.LuminaTimeline && typeof LuminaTimeline.create === 'function'){
    removeTl = LuminaTimeline.create(root.querySelector('[data-remove-timeline]'), {
      mode:'range', variant:'remove', minDuration:0.2, allowMove:true, thumbCount:10,
      duration:state.durationSec, start:state.removeStartSec, end:state.removeEndSec,
      onChange:function(st){
        state.removeStartSec = st.start;
        state.removeEndSec = st.end;
        syncCutLabels();
        if(st.phase === 'drag')
          scrubPreview(st.handle === 'end' ? Math.max(st.start, st.end - 0.05) : st.start);
        else if(st.phase === 'end'){ applyPreview(); syncQuality(); }
      }
    });
    splitTl = LuminaTimeline.create(root.querySelector('[data-split-timeline]'), {
      mode:'point', variant:'keep', thumbCount:10,
      duration:state.durationSec, point:state.splitAtSec,
      onChange:function(st){
        state.splitAtSec = st.point;
        syncCutLabels();
        if(st.phase === 'drag') scrubPreview(st.point);
        else if(st.phase === 'end') applyPreview();
      }
    });
    root._cutTimelines = [removeTl, splitTl];
  }
  syncCutLabels();
  /* Playhead nas duas linhas enquanto a prévia toca. */
  video.addEventListener('timeupdate', function(){
    if(editorRoot !== root) return;
    if(removeTl) removeTl.setPlayhead(video.currentTime);
    if(splitTl) splitTl.setPlayhead(video.currentTime);
  });

  /* ----- texto ----- */
  var textInput = root.querySelector('[data-text]');
  textInput.addEventListener('input', function(){ state.text = textInput.value; applyPreview(); });
  var colorInput = root.querySelector('[data-color-input]');
  function setTextColor(c){
    state.textColor = c;
    colorInput.value = c;
    root.querySelectorAll('[data-color]').forEach(function(s){
      s.classList.toggle('active', s.dataset.color.toUpperCase() === c.toUpperCase());
    });
    applyPreview();
  }
  root.querySelectorAll('[data-color]').forEach(function(s){
    s.onclick = function(){ setTextColor(s.dataset.color); };
  });
  colorInput.addEventListener('input', function(){ setTextColor(colorInput.value.toUpperCase()); });
  var wholeCheck = root.querySelector('[data-text-whole]');
  wholeCheck.addEventListener('change', function(){
    state.textWhole = wholeCheck.checked;
    root.querySelector('[data-text-range]').hidden = state.textWhole;
    applyPreview();
  });

  /* ----- formato / áudio ----- */
  root.querySelector('[data-act="rotate"]').onclick = function(){
    state.rotation = (state.rotation + 90) % 360;
    applyPreview();
  };
  root.querySelector('[data-act="mirror"]').onclick = function(){
    state.mirror = !state.mirror;
    applyPreview();
  };
  root.querySelector('[data-act="resetAdjust"]').onclick = function(){
    state.brightness = 0; state.contrast = 0; state.saturation = 1;
    state.temperature = 0; state.filter = '';
    ['brightness','contrast','saturation','temperature'].forEach(syncSlider);
    root.querySelectorAll('[data-chips="filter"] .v270-chip').forEach(function(c){
      c.classList.toggle('active', c.dataset.value === '');
    });
    applyPreview();
  };
  var removeAudioCheck = root.querySelector('[data-remove-audio]');
  removeAudioCheck.addEventListener('change', function(){
    state.removeAudio = removeAudioCheck.checked;
    root.querySelector('[data-slider="volume"]').disabled = state.removeAudio;
    applyPreview(); syncQuality();
  });
  root.querySelector('[data-act="extract"]').onclick = function(){ extractAudioFlow(item); };

  /* ----- qualidade (item 12) ----- */
  var qualityList = root.querySelector('[data-quality-list]');
  function effectiveDuration(){
    var dur = state.durationSec || 0;
    if(state.cutMode === 'remove')
      dur = Math.max(0, dur - Math.max(0, state.removeEndSec - state.removeStartSec));
    return dur;
  }
  function syncQuality(){
    var info = root.querySelector('[data-quality-info]');
    if(info){
      info.textContent = 'Original: ' +
        (state.width && state.height ? state.width + '×' + state.height + ' · ' : '') +
        (state.durationSec ? fmtT(state.durationSec) + ' · ' : '') +
        (item.size ? fmtSizeSafe(item.size) : 'tamanho desconhecido');
    }
    qualityList.innerHTML = '';
    Object.keys(QUALITY_PRESETS).forEach(function(key){
      var preset = QUALITY_PRESETS[key];
      var est = estimateSizeBytes(Object.assign({}, state, {
        quality:key, durationSec:effectiveDuration()
      }));
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'v270-quality-opt' + (state.quality === key ? ' active' : '');
      b.innerHTML = '<span><strong></strong><small></small></span>';
      b.querySelector('strong').textContent = preset.label;
      b.querySelector('small').textContent = key === 'original'
        ? 'Mantém resolução e qualidade do original' + (item.size ? ' (≈ ' + fmtSizeSafe(item.size) + ')' : '')
        : 'Estimativa: ≈ ' + (est ? fmtSizeSafe(est) : '—') +
          (item.size && est ? ' · ' + Math.max(1, Math.round(est / item.size * 100)) + '% do original' : '');
      b.onclick = function(){ state.quality = key; syncQuality(); syncSummary(); };
      qualityList.appendChild(b);
    });
  }

  /* ----- resumo + exportar ----- */
  function syncSummary(){
    var el = root.querySelector('[data-summary]');
    if(!el) return;
    var parts = summarizeChanges(state);
    el.textContent = parts.length
      ? 'Na cópia exportada: ' + parts.join(' · ') + '. Original intacto.'
      : 'Nada alterado ainda — mexa nas abas e toque em Exportar cópia.';
  }
  function validateCut(){
    if(state.cutMode === 'remove'){
      if(!(state.removeEndSec - state.removeStartSec >= 0.2))
        return 'Escolha o trecho para remover (início e fim com pelo menos 0,2s de diferença) na aba Cortes.';
      if(state.removeStartSec <= 0.05 && state.removeEndSec >= state.durationSec - 0.05)
        return 'O trecho escolhido é o vídeo inteiro — ajuste o início/fim na aba Cortes.';
    }
    return '';
  }
  root.querySelector('[data-act="export"]').onclick = function(){
    var problem = validateCut();
    if(problem){ safeToast(problem); showTab('cortes'); return; }
    try{ video.pause(); }catch(e){}
    runExports([buildExportOptions(state)], {
      title:'🎬 Exportando vídeo',
      doneMsg:'Pronto! A cópia editada foi salva na galeria. O original não foi alterado.'
    });
  };
  root.querySelector('[data-act="split"]').onclick = function(){
    if(!(state.splitAtSec > 0.2 && state.splitAtSec < state.durationSec - 0.2)){
      safeToast('Escolha um ponto de divisão no meio do vídeo (nem no comecinho, nem no fim).');
      return;
    }
    try{ video.pause(); }catch(e){}
    runExports(buildSplitPayloads(state), {
      title:'✂️ Dividindo vídeo',
      workingMsg:'Gerando as duas partes como arquivos novos… o original não é alterado.',
      doneMsg:'Pronto! As duas partes foram salvas na galeria. O original não foi alterado.'
    });
  };
  root.querySelectorAll('[data-act="close"]').forEach(function(b){
    b.onclick = function(){ if(!exportBusy) closeEditor(); };
  });

  /* ----- duração/metadados: app → <video> → getVideoInfo ----- */
  function syncDurationUI(){
    var dur = state.durationSec || 0;
    ['textStartSec','textEndSec'].forEach(function(id){
      var input = root.querySelector('[data-slider="' + id + '"]');
      if(input) input.max = dur || 0;
    });
    if(dur > 0){
      if(!state.textEndSec || state.textEndSec > dur) state.textEndSec = dur;
      if(!state.removeEndSec) state.removeEndSec = Math.min(dur, dur / 2 + 1);
      if(!state.removeStartSec) state.removeStartSec = Math.max(0, dur / 2 - 1);
      if(!state.splitAtSec) state.splitAtSec = dur / 2;
      ['textStartSec','textEndSec'].forEach(syncSlider);
    }
    if(typeof syncCutTimelines === 'function') syncCutTimelines();
    var audioInfo = root.querySelector('[data-audio-info]');
    if(audioInfo){
      audioInfo.textContent = state.hasAudio === false
        ? 'Este vídeo não tem faixa de áudio.'
        : state.hasAudio === true ? 'Este vídeo tem áudio.' : '';
    }
    syncQuality();
    layoutPreview();
  }
  video.addEventListener('loadedmetadata', function(){
    if(isFinite(video.duration) && video.duration > 0) state.durationSec = video.duration;
    if(video.videoWidth) state.width = video.videoWidth;
    if(video.videoHeight) state.height = video.videoHeight;
    syncDurationUI();
  });
  getSrc(item).then(function(src){
    if(src && editorRoot === root){
      video.src = src;
      cutSrc = src;
      if(currentEditorTab === 'cortes') ensureCutThumbs();
    }
  }).catch(function(){});
  var p = plugin();
  if(p && typeof p.getVideoInfo === 'function' && item.uri){
    Promise.resolve(p.getVideoInfo({uri:item.uri})).then(function(info){
      if(!info || editorRoot !== root) return;
      if(info.durationMs) state.durationSec = info.durationMs / 1000;
      if(info.width) state.width = info.width;
      if(info.height) state.height = info.height;
      if(typeof info.hasAudio === 'boolean') state.hasAudio = info.hasAudio;
      syncDurationUI();
    }).catch(function(){ /* sem getVideoInfo: vale o que o app já sabe */ });
  }
  setTextColor(state.textColor);
  showTab(opts.tab && root.querySelector('[data-tab="' + opts.tab + '"]') ? opts.tab : 'ajustes');
  syncDurationUI();
  applyPreview();
  return state;
}

/* ---------- lista ordenada reutilizável (juntar / fotos→vídeo) ---------- */
function renderOrderList(container, chosen, onChange){
  container.innerHTML = '';
  chosen.forEach(function(it, idx){
    var row = document.createElement('div');
    row.className = 'v270-order-row';
    row.innerHTML = '<span class="v270-ph" style="width:44px;height:44px;flex:none;border-radius:8px;background:#2D2E30">' +
      (it.type === 'video' ? '🎬' : '🖼️') + '</span>' +
      '<span class="v270-order-name"><strong>' + (idx + 1) + '.</strong> ' + escHtml(it.name || 'Mídia') +
      '<small>' + escHtml(it.type === 'video' && it.duration ? fmtT(it.duration) : (it.album || '')) + '</small></span>' +
      '<button class="v270-mini-btn" type="button" data-move="-1" aria-label="Subir">↑</button>' +
      '<button class="v270-mini-btn" type="button" data-move="1" aria-label="Descer">↓</button>' +
      '<button class="v270-mini-btn" type="button" data-remove aria-label="Tirar da lista">✕</button>';
    row.querySelector('[data-move="-1"]').disabled = idx === 0;
    row.querySelector('[data-move="1"]').disabled = idx === chosen.length - 1;
    row.querySelectorAll('[data-move]').forEach(function(b){
      b.onclick = function(){
        var to = idx + Number(b.dataset.move);
        var tmp = chosen[idx]; chosen[idx] = chosen[to]; chosen[to] = tmp;
        renderOrderList(container, chosen, onChange);
        if(onChange) onChange();
      };
    });
    row.querySelector('[data-remove]').onclick = function(){
      chosen.splice(idx, 1);
      renderOrderList(container, chosen, onChange);
      if(onChange) onChange();
    };
    container.appendChild(row);
    getThumb(it).then(function(src){
      if(!src || !row.isConnected) return;
      var img = document.createElement('img');
      img.src = src; img.alt = '';
      row.replaceChild(img, row.firstChild);
    }).catch(function(){});
  });
}

/* ================================================================
   Item 11 — Juntar vídeos (+ porta para dividir/remover trecho)
   ================================================================ */
function openMerge(){
  var body = openSheet('🧩 Juntar vídeos');
  body.innerHTML =
    '<p class="v270-sub">O que você quer fazer?</p>' +
    '<div class="v270-col">' +
    '<button class="v270-btn v270-big" type="button" data-act="merge">🧩 Juntar vários vídeos num só</button>' +
    '<button class="v270-btn v270-big" type="button" data-act="split">✂️ Dividir um vídeo ou remover um trecho</button>' +
    '</div>';
  body.querySelector('[data-act="merge"]').onclick = function(){
    openOrderedPicker({
      title:'🧩 Juntar vídeos',
      sub:'Toque nos vídeos na ordem em que eles vão entrar no vídeo final.',
      type:'video', min:2, max:20, confirmLabel:'Continuar',
      emptyMsg:'Você precisa de pelo menos 2 vídeos na galeria do aparelho para juntar.',
      onConfirm: mergeConfig
    });
  };
  body.querySelector('[data-act="split"]').onclick = function(){
    openSinglePicker({
      title:'✂️ Dividir / remover trecho',
      sub:'Toque no vídeo. Ele abre no editor, já na aba Cortes.',
      onPick: function(it){ openEditor(it, {tab:'cortes'}); }
    });
  };
}
function mergeConfig(chosen){
  var body = openSheet('🧩 Juntar vídeos');
  body.innerHTML =
    '<p class="v270-sub">Confira a ordem (↑ ↓ muda, ✕ tira). Sai um vídeo só, novo; os originais ficam intactos.</p>' +
    '<div class="v270-order-list"></div>' +
    '<p class="v270-status" role="status"></p>' +
    '<div class="v270-row">' +
    '<button class="v270-btn ghost" type="button" data-act="back">Voltar</button>' +
    '<button class="v270-btn primary v270-export-btn" type="button" data-act="export">Juntar e exportar</button></div>';
  var list = body.querySelector('.v270-order-list');
  var status = body.querySelector('.v270-status');
  var exportBtn = body.querySelector('[data-act="export"]');
  function sync(){
    var total = chosen.reduce(function(s, x){ return s + (Number(x.duration) || 0); }, 0);
    status.textContent = chosen.length + ' vídeo(s)' +
      (total ? ' · duração total ≈ ' + fmtT(total) : '') +
      (chosen.length < 2 ? ' — precisa de pelo menos 2' : '');
    exportBtn.disabled = chosen.length < 2 || exportBusy;
  }
  renderOrderList(list, chosen, sync);
  sync();
  body.querySelector('[data-act="back"]').onclick = openMerge;
  exportBtn.onclick = function(){
    if(chosen.length < 2) return;
    var state = defaultState({});
    state.items = chosen.slice();
    state.durationSec = chosen.reduce(function(s, x){ return s + (Number(x.duration) || 0); }, 0);
    runExports([buildExportOptions(state)], {
      title:'🧩 Juntando vídeos',
      workingMsg:'Juntando ' + chosen.length + ' vídeos num arquivo novo… os originais não são alterados.',
      doneMsg:'Pronto! O vídeo juntado foi salvo na galeria. Os originais não foram alterados.'
    });
  };
}

/* ================================================================
   Item 13 — Fotos virando vídeo
   ================================================================ */
function openSlideshow(){
  openOrderedPicker({
    title:'🎞️ Fotos virando vídeo',
    sub:'Toque nas fotos na ordem em que elas vão aparecer no vídeo.',
    type:'image', min:1, max:30, confirmLabel:'Continuar',
    emptyMsg:'Nenhuma foto da galeria do aparelho encontrada.',
    onConfirm: slideshowConfig
  });
}
function slideshowConfig(chosen){
  var state = defaultState({});
  state.items = chosen.slice();
  state.secondsPerPhoto = 3;
  state.cropRatio = '9:16';
  var body = openSheet('🎞️ Fotos virando vídeo');
  body.innerHTML =
    '<p class="v270-sub">Confira a ordem (↑ ↓ muda, ✕ tira), o tempo de cada foto e o formato.</p>' +
    '<div class="v270-order-list"></div>' +
    '<label class="v270-slider">Tempo por foto <span class="v270-val" data-spp-val></span>' +
    '<input type="range" data-spp min="2" max="5" step="0.5" value="3"></label>' +
    '<div class="v270-label">Formato do vídeo</div><div class="v270-chips" data-ratio>' +
    [['9:16','9:16 · vertical'],['16:9','16:9 · horizontal'],['1:1','1:1 · quadrado'],['','Original das fotos']]
      .map(function(r){ return '<button class="v270-chip" type="button" data-value="' + r[0] + '">' + r[1] + '</button>'; }).join('') +
    '</div>' +
    '<p class="v270-status" role="status"></p>' +
    '<div class="v270-row">' +
    '<button class="v270-btn ghost" type="button" data-act="back">Voltar</button>' +
    '<button class="v270-btn primary v270-export-btn" type="button" data-act="export">Criar vídeo</button></div>';
  var list = body.querySelector('.v270-order-list');
  var status = body.querySelector('.v270-status');
  var exportBtn = body.querySelector('[data-act="export"]');
  function sync(){
    state.items = chosen.slice();
    var total = chosen.length * state.secondsPerPhoto;
    status.textContent = chosen.length + ' foto(s) · vídeo de ≈ ' + fmtT(total) +
      (chosen.length < 1 ? ' — escolha pelo menos 1 foto' : '');
    exportBtn.disabled = chosen.length < 1 || exportBusy;
    body.querySelector('[data-spp-val]').textContent =
      String(state.secondsPerPhoto).replace('.', ',') + 's';
    body.querySelectorAll('[data-ratio] .v270-chip').forEach(function(c){
      c.classList.toggle('active', c.dataset.value === state.cropRatio);
    });
  }
  renderOrderList(list, chosen, sync);
  body.querySelector('[data-spp]').addEventListener('input', function(){
    state.secondsPerPhoto = Number(this.value);
    sync();
  });
  body.querySelectorAll('[data-ratio] .v270-chip').forEach(function(c){
    c.onclick = function(){ state.cropRatio = c.dataset.value; sync(); };
  });
  sync();
  body.querySelector('[data-act="back"]').onclick = openSlideshow;
  exportBtn.onclick = function(){
    if(!chosen.length) return;
    state.durationSec = chosen.length * state.secondsPerPhoto;
    runExports([buildExportOptions(state)], {
      title:'🎞️ Criando vídeo das fotos',
      workingMsg:'Montando o vídeo com ' + chosen.length + ' foto(s)… as fotos originais não são alteradas.',
      doneMsg:'Pronto! O vídeo das fotos foi salvo na galeria.'
    });
  };
}

/* ================================================================
   Entradas: cartões da aba Editar + botão do menu do viewer.
   Os elementos podem ainda não existir quando este script roda:
   liga quando aparecerem (checagem leve periódica) e observa o
   viewer para mostrar #btnEditVideo só quando a mídia é vídeo.
   ================================================================ */
function openVideoPicker(){
  openSinglePicker({
    title:'🎬 Editar vídeo',
    sub:'Toque num vídeo para abrir o editor (filtros, texto, formato, áudio, qualidade).',
    onPick: function(it){ openEditor(it); }
  });
}
var lastViewerKey = null;
function syncEditVideoBtn(force){
  var btn = document.getElementById('btnEditVideo');
  if(!btn) return;
  var viewer = document.getElementById('viewer');
  var open = !!(viewer && viewer.classList.contains('open'));
  if(!open){
    btn.style.display = 'none';
    lastViewerKey = null;
    return;
  }
  var titleEl = document.getElementById('viewerTitle');
  var key = titleEl ? titleEl.textContent : '';
  if(!force && key === lastViewerKey) return;
  lastViewerKey = key;
  var it = currentItemSafe();
  var show = !!(it && it.type === 'video' && !isTrashItem(it));
  if(!it){
    // Sem currentItem (app diferente): vale ter <video> no palco.
    show = !!document.querySelector('#stage video');
  }
  btn.style.display = show ? '' : 'none';
}
var viewerObserved = false;
function observeViewer(){
  if(viewerObserved || typeof MutationObserver === 'undefined') return;
  var viewer = document.getElementById('viewer');
  var stage = document.getElementById('stage');
  if(!viewer && !stage) return;
  viewerObserved = true;
  var obs = new MutationObserver(function(){ syncEditVideoBtn(true); });
  if(viewer) obs.observe(viewer, {attributes:true, attributeFilter:['class']});
  if(stage) obs.observe(stage, {childList:true});
  var titleEl = document.getElementById('viewerTitle');
  if(titleEl) obs.observe(titleEl, {childList:true, characterData:true, subtree:true});
  var menuBtn = document.getElementById('btnViewerMenu');
  if(menuBtn) menuBtn.addEventListener('click', function(){ syncEditVideoBtn(true); });
}
function wireEntry(id, handler){
  var el = document.getElementById(id);
  if(!el || el.dataset.v270Wired) return;
  el.dataset.v270Wired = '1';
  el.addEventListener('click', handler);
}
function wireEntries(){
  wireEntry('btnEditVideo', function(){
    var it = currentItemSafe();
    if(it && it.type === 'video') openEditor(it);
    else safeToast('Abra um vídeo para editar.');
  });
  wireEntry('btnVideoEditCard', openVideoPicker);
  wireEntry('btnMergeCard', openMerge);
  wireEntry('btnSlideshowCard', openSlideshow);
  observeViewer();
  syncEditVideoBtn(false);
}
function init(){
  wireEntries();
  // Os cartões/botão podem entrar no HTML depois deste script e o
  // viewer troca de mídia sem evento próprio: checagem leve e barata
  // (só consulta IDs; currentItem só roda se o título do viewer mudou).
  setInterval(wireEntries, 1500);
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();

window.LuminaVideoEdit = {
  openEditor: openEditor,
  closeEditor: closeEditor,
  openMerge: openMerge,
  openSlideshow: openSlideshow,
  openVideoPicker: openVideoPicker,
  extractAudio: extractAudioFlow,
  buildExportOptions: buildExportOptions,
  buildSplitPayloads: buildSplitPayloads,
  estimateSizeBytes: estimateSizeBytes,
  defaultState: defaultState,
  closeSheet: closeSheet
};
})();

/* Lumina Galeria — Editor de fotos (v2.3.0, feature 1/6).
   Script clássico, sem import/export. Expõe um único global:
   window.LuminaEditor = { openEditor(item) }.
   Só fotos: vídeos são recusados com toast.
   Salvar: tenta o método nativo LuminaMedia().saveEditedImage({base64, name})
   (outro módulo implementa o Java); se ausente/falhar, cai para o fallback
   IndexedDB no mesmo formato dos arquivos importados (source 'imported').
   Tudo protegido: se um global necessário não existir, avisa com
   console.warn + toast e nunca quebra o app — nem na carga do módulo. */
(function(){
'use strict';

var MAX_PREVIEW_DIM = 1600;   /* maior lado do canvas de pré-visualização */
var MAX_EXPORT_DIM = 4000;    /* maior lado do canvas exportado */
var MAX_UNDO = 10;
var SAVE_QUALITY = 0.9;

/* ---------- acesso seguro aos globais de app.js ---------- */
function safeToast(msg){
  try{
    if(typeof window.toast === 'function'){ window.toast(msg); return; }
  }catch(e){}
  try{
    if(typeof toast === 'function'){ toast(msg); return; }
  }catch(e){}
}
function getPlugin(){
  try{
    if(typeof LuminaMedia === 'function'){
      var p = LuminaMedia();
      if(p) return p;
    }
  }catch(e){}
  try{
    if(window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LuminaMedia)
      return window.Capacitor.Plugins.LuminaMedia;
  }catch(e){}
  return null;
}
function getFullSrc(item){
  if(typeof fullSrc === 'function') return fullSrc(item);
  if(typeof window.fullSrc === 'function') return window.fullSrc(item);
  return Promise.resolve(item && (item.blobUrl || item.uri || ''));
}
function getIdbPut(){
  if(typeof idbPut === 'function') return idbPut;
  if(typeof window.idbPut === 'function') return window.idbPut;
  return null;
}
function blobToBase64(blob){
  return new Promise(function(res, rej){
    var r = new FileReader();
    r.onload = function(){ var s = String(r.result || ''); res(s.indexOf(',') >= 0 ? s.split(',')[1] : s); };
    r.onerror = function(){ rej(r.error || new Error('leitura do arquivo')); };
    r.readAsDataURL(blob);
  });
}

/* ---------- presets de filtro (ctx.filter) ---------- */
var PRESETS = {
  original: {label: 'Original', filter: ''},
  vivo:     {label: 'Vivo',     filter: 'saturate(1.45) contrast(1.08)'},
  pb:       {label: 'P&B',      filter: 'grayscale(1)'},
  sepia:    {label: 'Sépia',    filter: 'sepia(0.9)'},
  frio:     {label: 'Frio',     filter: 'saturate(1.1) hue-rotate(-20deg) brightness(1.04)'},
  quente:   {label: 'Quente',   filter: 'sepia(0.35) saturate(1.35) brightness(1.02)'}
};
var CROP_RATIOS = [
  {id: 'original', label: 'Original', ratio: 0},
  {id: '1:1',  label: '1:1',  ratio: 1},
  {id: '16:9', label: '16:9', ratio: 16 / 9},
  {id: '4:3',  label: '4:3',  ratio: 4 / 3}
];

function defaultAdj(){
  return {rot: 0, flip: false, preset: 'original', bri: 100, con: 100, sat: 100, crop: null, text: null};
  /* crop: null | {ratio:number, ox:number, oy:number} — ox/oy em px da imagem,
     deslocamento do retângulo de corte em relação ao centro (0 = centrado).
     text: null | {str:string, x:number, y:number} — x/y relativos (0..1)
     ao quadro final; arrastar na prévia move o texto. */
}
function cloneAdj(a){
  return {rot: a.rot, flip: a.flip, preset: a.preset, bri: a.bri, con: a.con, sat: a.sat,
          crop: a.crop ? {ratio: a.crop.ratio, ox: a.crop.ox, oy: a.crop.oy} : null,
          text: a.text ? {str: a.text.str, x: a.text.x, y: a.text.y} : null};
}
function filterString(adj){
  var parts = [];
  var p = PRESETS[adj.preset] || PRESETS.original;
  if(p.filter) parts.push(p.filter);
  if(adj.bri !== 100) parts.push('brightness(' + adj.bri + '%)');
  if(adj.con !== 100) parts.push('contrast(' + adj.con + '%)');
  if(adj.sat !== 100) parts.push('saturate(' + adj.sat + '%)');
  return parts.join(' ') || 'none';
}

/* Retângulo de corte (em px da imagem de origem) para o ajuste atual. */
function cropRect(srcW, srcH, crop){
  if(!crop || !crop.ratio) return {x: 0, y: 0, w: srcW, h: srcH};
  var r = crop.ratio, w, h;
  if(r >= srcW / srcH){ w = srcW; h = srcW / r; }
  else { h = srcH; w = srcH * r; }
  var maxOx = Math.max(0, (srcW - w) / 2), maxOy = Math.max(0, (srcH - h) / 2);
  var ox = Math.max(-maxOx, Math.min(maxOx, crop.ox || 0));
  var oy = Math.max(-maxOy, Math.min(maxOy, crop.oy || 0));
  return {x: (srcW - w) / 2 + ox, y: (srcH - h) / 2 + oy, w: w, h: h};
}

/* Desenha workCanvas + ajustes num canvas destino.
   maxDim limita o maior lado (pré-visualização); 0 = tamanho real. */
function renderToCanvas(work, adj, target, maxDim){
  var srcW = work.width, srcH = work.height;
  var rect = cropRect(srcW, srcH, adj.crop);
  var rot = ((adj.rot % 360) + 360) % 360;
  var swapped = (rot === 90 || rot === 270);
  var outW = swapped ? rect.h : rect.w;
  var outH = swapped ? rect.w : rect.h;
  var scale = 1;
  if(maxDim && Math.max(outW, outH) > maxDim) scale = maxDim / Math.max(outW, outH);
  target.width = Math.max(1, Math.round(outW * scale));
  target.height = Math.max(1, Math.round(outH * scale));
  var ctx = target.getContext('2d');
  if(!ctx) return false;
  ctx.save();
  ctx.clearRect(0, 0, target.width, target.height);
  try{ ctx.filter = filterString(adj); }catch(e){}
  ctx.translate(target.width / 2, target.height / 2);
  ctx.rotate(rot * Math.PI / 180);
  ctx.scale(adj.flip ? -1 : 1, 1);
  ctx.drawImage(work,
    rect.x, rect.y, rect.w, rect.h,
    -rect.w * scale / 2, -rect.h * scale / 2, rect.w * scale, rect.h * scale);
  ctx.restore();
  try{ ctx.filter = 'none'; }catch(e){}
  /* Texto sobre a foto (2.5.0): branco com contorno escuro, tamanho
     proporcional à largura — igual na prévia e no arquivo salvo. */
  if(adj.text && adj.text.str){
    var fs = Math.max(14, Math.round(target.width * 0.065));
    ctx.save();
    ctx.font = '800 ' + fs + 'px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = Math.max(2, fs / 7);
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.fillStyle = '#FFFFFF';
    var tx = (adj.text.x != null ? adj.text.x : 0.5) * target.width;
    var ty = (adj.text.y != null ? adj.text.y : 0.85) * target.height;
    ctx.strokeText(adj.text.str, tx, ty);
    ctx.fillText(adj.text.str, tx, ty);
    ctx.restore();
  }
  return true;
}

function canvasToDataURL(canvas){
  try{ return canvas.toDataURL('image/jpeg', SAVE_QUALITY); }catch(e){ return ''; }
}
function dataURLToImage(dataUrl){
  return new Promise(function(res, rej){
    var im = new Image();
    im.onload = function(){ res(im); };
    im.onerror = function(){ rej(new Error('imagem')); };
    im.src = dataUrl;
  });
}
function copyCanvas(src){
  var c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  var ctx = c.getContext('2d');
  if(ctx) ctx.drawImage(src, 0, 0);
  return c;
}

/* ---------- estado da sessão de edição (um editor por vez) ---------- */
var session = null;

function closeEditor(){
  if(!session) return;
  try{ document.removeEventListener('keydown', session.onKey, true); }catch(e){}
  try{ if(session.overlay && session.overlay.parentNode) session.overlay.parentNode.removeChild(session.overlay); }catch(e){}
  try{ document.body.style.overflow = session.prevOverflow || ''; }catch(e){}
  session = null;
}

function openEditor(item){
  try{
    if(!item){
      console.warn('LuminaEditor: nenhum item para editar.');
      safeToast('Não foi possível abrir o editor.');
      return;
    }
    if(item.type === 'video' || (item.type && item.type !== 'image')){
      safeToast('A edição é só para fotos.');
      return;
    }
    if(session) closeEditor();
    if(typeof document === 'undefined' || !document.body){
      console.warn('LuminaEditor: document indisponível.');
      safeToast('Não foi possível abrir o editor.');
      return;
    }
    loadOriginal(item);
  }catch(e){
    console.warn('LuminaEditor: openEditor falhou', e);
    safeToast('Não foi possível abrir o editor.');
  }
}

function loadOriginal(item){
  var srcP;
  try{ srcP = getFullSrc(item); }
  catch(e){ srcP = Promise.reject(e); }
  Promise.resolve(srcP).then(function(src){
    if(!src) throw new Error('sem fonte');
    var im = new Image();
    im.onload = function(){ buildEditor(item, im); };
    im.onerror = function(){
      console.warn('LuminaEditor: não foi possível carregar a imagem original.');
      safeToast('Não foi possível abrir esta foto para editar.');
    };
    im.src = src;
  }).catch(function(e){
    console.warn('LuminaEditor: fullSrc falhou', e);
    safeToast('Não foi possível abrir esta foto para editar.');
  });
}

function buildEditor(item, img){
  var orig = document.createElement('canvas');
  var scale = 1;
  var longest = Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height);
  if(longest > MAX_EXPORT_DIM) scale = MAX_EXPORT_DIM / longest;
  orig.width = Math.max(1, Math.round((img.naturalWidth || img.width) * scale));
  orig.height = Math.max(1, Math.round((img.naturalHeight || img.height) * scale));
  var octx = orig.getContext('2d');
  if(!octx){
    console.warn('LuminaEditor: canvas 2d indisponível.');
    safeToast('Não foi possível abrir o editor neste aparelho.');
    return;
  }
  octx.drawImage(img, 0, 0, orig.width, orig.height);

  var st = {
    item: item,
    orig: orig,
    work: copyCanvas(orig),       /* resultado confirmado (Aplicar/Redefinir) */
    adj: defaultAdj(),            /* ajustes pendentes, ao vivo na prévia */
    undo: [],                     /* pilha de dataURLs do work anterior */
    saving: false,
    overlay: null, canvas: null, stage: null,
    presetBtns: {}, cropBtns: {},
    sliderBri: null, sliderCon: null, sliderSat: null,
    valBri: null, valCon: null, valSat: null,
    btnUndo: null, btnApply: null, btnSave: null,
    cropHint: null,
    prevOverflow: document.body.style.overflow || '',
    drag: null,                   /* {id, lastX, lastY} durante o arraste do corte */
    onKey: null
  };

  /* ---------- monta o DOM do modal ---------- */
  var overlay = document.createElement('div');
  overlay.className = 'lum-ed-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-label', 'Editar foto');
  overlay.innerHTML =
    '<div class="lum-ed-sheet">' +
      '<div class="lum-ed-head">' +
        '<div class="lum-ed-title"><strong>Editar foto</strong><small></small></div>' +
        '<button class="btn ghost lum-ed-x" type="button" aria-label="Cancelar edição">✕</button>' +
      '</div>' +
      '<div class="lum-ed-stage"><canvas class="lum-ed-canvas"></canvas>' +
        '<span class="lum-ed-orig-badge" hidden>Original</span>' +
        '<p class="lum-ed-crop-hint" hidden>Arraste a foto para posicionar o corte.</p></div>' +
      '<p class="lum-ed-hold-hint">Segure o dedo na foto para ver o antes (original); solte para voltar ao depois.</p>' +
      '<div class="lum-ed-controls">' +
        '<div class="lum-ed-label">Filtro</div>' +
        '<div class="lum-ed-presets"></div>' +
        '<div class="lum-ed-label">Ajustes</div>' +
        '<div class="lum-ed-sliders">' +
          '<label>Brilho <input type="range" min="0" max="200" value="100" data-k="bri"><span>100%</span></label>' +
          '<label>Contraste <input type="range" min="50" max="150" value="100" data-k="con"><span>100%</span></label>' +
          '<label>Saturação <input type="range" min="0" max="200" value="100" data-k="sat"><span>100%</span></label>' +
        '</div>' +
        '<div class="lum-ed-label">Melhorar e texto</div>' +
        '<div class="lum-ed-row">' +
          '<button class="btn" type="button" data-act="enhance">✨ Melhorar</button>' +
          '<button class="btn" type="button" data-act="text">T Texto</button>' +
        '</div>' +
        '<div class="lum-ed-label">Girar, espelhar e cortar</div>' +
        '<div class="lum-ed-row">' +
          '<button class="btn" type="button" data-act="rotate">⟳ Girar 90°</button>' +
          '<button class="btn" type="button" data-act="flip">⇋ Espelhar</button>' +
        '</div>' +
        '<div class="lum-ed-row lum-ed-crops"></div>' +
      '</div>' +
      '<div class="lum-ed-foot">' +
        '<button class="btn" type="button" data-act="undo">↩ Desfazer</button>' +
        '<button class="btn" type="button" data-act="reset">Redefinir</button>' +
        '<button class="btn" type="button" data-act="apply">Aplicar</button>' +
        '<button class="btn ghost" type="button" data-act="cancel">Cancelar</button>' +
        '<button class="btn primary" type="button" data-act="save">Salvar</button>' +
      '</div>' +
    '</div>';
  document.body.appendChild(overlay);
  document.body.style.overflow = 'hidden';

  st.overlay = overlay;
  st.canvas = overlay.querySelector('.lum-ed-canvas');
  st.stage = overlay.querySelector('.lum-ed-stage');
  st.cropHint = overlay.querySelector('.lum-ed-crop-hint');
  var titleSmall = overlay.querySelector('.lum-ed-title small');
  if(titleSmall) titleSmall.textContent = item.name || '';
  session = st;

  /* presets */
  var presetsEl = overlay.querySelector('.lum-ed-presets');
  Object.keys(PRESETS).forEach(function(key){
    var b = document.createElement('button');
    b.className = 'btn lum-ed-preset' + (key === 'original' ? ' active' : '');
    b.type = 'button';
    b.textContent = PRESETS[key].label;
    b.onclick = function(){ st.adj.preset = key; syncPresetButtons(); renderPreview(); };
    presetsEl.appendChild(b);
    st.presetBtns[key] = b;
  });

  /* sliders */
  overlay.querySelectorAll('.lum-ed-sliders input[type=range]').forEach(function(input){
    var k = input.dataset.k;
    var span = input.parentNode.querySelector('span');
    if(k === 'bri'){ st.sliderBri = input; st.valBri = span; }
    if(k === 'con'){ st.sliderCon = input; st.valCon = span; }
    if(k === 'sat'){ st.sliderSat = input; st.valSat = span; }
    input.addEventListener('input', function(){
      st.adj[k] = Number(input.value) || 100;
      if(span) span.textContent = input.value + '%';
      renderPreview();
    });
  });

  /* botões de corte por proporção */
  var cropsEl = overlay.querySelector('.lum-ed-crops');
  CROP_RATIOS.forEach(function(c){
    var b = document.createElement('button');
    b.className = 'btn lum-ed-crop' + (c.id === 'original' ? ' active' : '');
    b.type = 'button';
    b.textContent = c.label;
    b.onclick = function(){
      st.adj.crop = c.ratio ? {ratio: c.ratio, ox: 0, oy: 0} : null;
      syncCropButtons();
      if(st.cropHint) st.cropHint.hidden = !st.adj.crop;
      renderPreview();
    };
    cropsEl.appendChild(b);
    st.cropBtns[c.id] = b;
  });

  /* ações do rodapé / transformação */
  st.btnUndo = overlay.querySelector('[data-act=undo]');
  st.btnApply = overlay.querySelector('[data-act=apply]');
  st.btnSave = overlay.querySelector('[data-act=save]');
  overlay.querySelector('[data-act=enhance]').onclick = function(){
    /* Melhorar com um toque: cores vivas + brilho/contraste suaves. */
    st.adj.preset = 'vivo'; st.adj.bri = 106; st.adj.con = 112; st.adj.sat = 118;
    syncPresetButtons(); syncSliders(); renderPreview();
    safeToast('Foto melhorada. Toque em Salvar para guardar a cópia.');
  };
  overlay.querySelector('[data-act=text]').onclick = function(){
    var cur = st.adj.text ? st.adj.text.str : '';
    var str = null;
    try{ str = window.prompt('Texto para colocar na foto (vazio remove):', cur); }catch(e){}
    if(str === null) return;
    str = String(str).trim().slice(0, 60);
    if(!str){ st.adj.text = null; }
    else if(st.adj.text){ st.adj.text.str = str; }
    else { st.adj.text = {str: str, x: 0.5, y: 0.85}; }
    renderPreview();
    if(st.adj.text) safeToast('Arraste o texto na foto para posicionar.');
  };
  overlay.querySelector('[data-act=rotate]').onclick = function(){ st.adj.rot = (st.adj.rot + 90) % 360; renderPreview(); };
  overlay.querySelector('[data-act=flip]').onclick = function(){ st.adj.flip = !st.adj.flip; renderPreview(); };
  st.btnUndo.onclick = function(){ doUndo(); };
  overlay.querySelector('[data-act=reset]').onclick = function(){ doReset(); };
  st.btnApply.onclick = function(){ doApply(); };
  overlay.querySelector('[data-act=cancel]').onclick = function(){ closeEditor(); };
  overlay.querySelector('.lum-ed-x').onclick = function(){ closeEditor(); };
  st.btnSave.onclick = function(){ doSave(); };

  /* arraste do corte: 1 dedo (pointer) move a imagem dentro do viewport.
     Sem corte ativo e com texto na foto, o arraste move o texto. */
  st.stage.addEventListener('pointerdown', function(e){
    if(!st.adj.crop && !st.adj.text) return;
    st.drag = {id: e.pointerId, lastX: e.clientX, lastY: e.clientY};
    try{ st.stage.setPointerCapture(e.pointerId); }catch(err){}
  });
  st.stage.addEventListener('pointermove', function(e){
    if(!st.drag || e.pointerId !== st.drag.id) return;
    if(!st.adj.crop){
      if(!st.adj.text) return;
      var rEl = st.canvas.getBoundingClientRect();
      if(!rEl.width || !rEl.height) return;
      st.adj.text.x = Math.min(0.97, Math.max(0.03, (e.clientX - rEl.left) / rEl.width));
      st.adj.text.y = Math.min(0.97, Math.max(0.03, (e.clientY - rEl.top) / rEl.height));
      renderPreview();
      return;
    }
    var dx = e.clientX - st.drag.lastX, dy = e.clientY - st.drag.lastY;
    st.drag.lastX = e.clientX; st.drag.lastY = e.clientY;
    var rectEl = st.canvas.getBoundingClientRect();
    if(!rectEl.width) return;
    var rect = cropRect(st.work.width, st.work.height, st.adj.crop);
    var f = rect.w / rectEl.width; /* px da imagem por px de tela */
    var rot = ((st.adj.rot % 360) + 360) % 360;
    var ox = st.adj.crop.ox, oy = st.adj.crop.oy;
    /* O conteúdo acompanha o dedo; a janela de corte move ao contrário.
       Com a imagem girada, os eixos da tela mapeiam para eixos trocados. */
    if(rot === 0){ ox -= dx * f; oy -= dy * f; }
    else if(rot === 90){ ox += dy * f; oy -= dx * f; }
    else if(rot === 180){ ox += dx * f; oy += dy * f; }
    else { ox -= dy * f; oy += dx * f; }
    st.adj.crop.ox = ox; st.adj.crop.oy = oy;
    renderPreview();
  });
  function endDrag(e){
    if(st.drag && (!e || e.pointerId === st.drag.id)) st.drag = null;
  }
  st.stage.addEventListener('pointerup', endDrag);
  st.stage.addEventListener('pointercancel', endDrag);

  st.onKey = function(e){
    if(e.key === 'Escape') closeEditor();
  };
  document.addEventListener('keydown', st.onKey, true);

  function syncPresetButtons(){
    Object.keys(st.presetBtns).forEach(function(k){
      st.presetBtns[k].classList.toggle('active', st.adj.preset === k);
    });
  }
  function syncCropButtons(){
    Object.keys(st.cropBtns).forEach(function(id){
      var active = (!st.adj.crop && id === 'original') ||
        (!!st.adj.crop && CROP_RATIOS.filter(function(c){ return c.id === id; })[0] &&
         CROP_RATIOS.filter(function(c){ return c.id === id; })[0].ratio === st.adj.crop.ratio);
      st.cropBtns[id].classList.toggle('active', !!active);
    });
  }
  function syncSliders(){
    var map = [['bri', st.sliderBri, st.valBri], ['con', st.sliderCon, st.valCon], ['sat', st.sliderSat, st.valSat]];
    map.forEach(function(m){
      if(m[1]) m[1].value = String(st.adj[m[0]]);
      if(m[2]) m[2].textContent = st.adj[m[0]] + '%';
    });
  }
  /* Antes/depois (2.6.0): segurar o dedo na foto mostra a ORIGINAL;
     soltar volta para a editada com os ajustes atuais. Arrastar
     (mover texto/posicionar corte) cancela — não briga com os
     controles nem com o arraste existente do stage. */
  var holdTimer = null, holdX = 0, holdY = 0, showingOriginal = false;
  function showOriginal(){
    if(showingOriginal) return;
    showingOriginal = true;
    var badge = overlay.querySelector('.lum-ed-orig-badge');
    if(badge) badge.hidden = false;
    renderToCanvas(st.orig, defaultAdj(), st.canvas, MAX_PREVIEW_DIM);
  }
  function hideOriginal(){
    if(!showingOriginal) return;
    showingOriginal = false;
    var badge = overlay.querySelector('.lum-ed-orig-badge');
    if(badge) badge.hidden = true;
    renderPreview();
  }
  st.canvas.addEventListener('pointerdown', function(e){
    holdX = e.clientX; holdY = e.clientY;
    clearTimeout(holdTimer);
    holdTimer = setTimeout(showOriginal, 260);
  });
  st.canvas.addEventListener('pointermove', function(e){
    if(Math.abs(e.clientX - holdX) + Math.abs(e.clientY - holdY) > 12){
      if(holdTimer){ clearTimeout(holdTimer); holdTimer = null; }
      if(showingOriginal) hideOriginal(); // arrastou: volta ao depois
    }
  });
  ['pointerup','pointercancel','pointerleave'].forEach(function(ev){
    st.canvas.addEventListener(ev, function(){
      clearTimeout(holdTimer); holdTimer = null;
      hideOriginal();
    });
  });
  st.canvas.addEventListener('contextmenu', function(e){ e.preventDefault(); });

  function renderPreview(){
    if(!session || session !== st) return;
    renderToCanvas(st.work, st.adj, st.canvas, MAX_PREVIEW_DIM);
    if(st.btnUndo) st.btnUndo.disabled = st.undo.length === 0;
  }
  function doApply(){
    /* Confirma os ajustes pendentes: grava o estado anterior no histórico
       e funde os ajustes no canvas de trabalho (tamanho real). */
    var prev = canvasToDataURL(st.work);
    if(prev) { st.undo.push(prev); if(st.undo.length > MAX_UNDO) st.undo.shift(); }
    var baked = document.createElement('canvas');
    renderToCanvas(st.work, st.adj, baked, 0);
    st.work = baked;
    st.adj = defaultAdj();
    syncPresetButtons(); syncCropButtons(); syncSliders();
    if(st.cropHint) st.cropHint.hidden = true;
    renderPreview();
  }
  function doUndo(){
    if(!st.undo.length) return;
    var prev = st.undo.pop();
    dataURLToImage(prev).then(function(im){
      var c = document.createElement('canvas');
      c.width = im.naturalWidth || im.width; c.height = im.naturalHeight || im.height;
      var ctx = c.getContext('2d');
      if(ctx) ctx.drawImage(im, 0, 0);
      st.work = c;
      st.adj = defaultAdj();
      syncPresetButtons(); syncCropButtons(); syncSliders();
      if(st.cropHint) st.cropHint.hidden = true;
      renderPreview();
    }).catch(function(e){
      console.warn('LuminaEditor: Desfazer falhou', e);
      safeToast('Não foi possível desfazer.');
    });
  }
  function doReset(){
    st.work = copyCanvas(st.orig);
    st.undo = [];
    st.adj = defaultAdj();
    syncPresetButtons(); syncCropButtons(); syncSliders();
    if(st.cropHint) st.cropHint.hidden = true;
    renderPreview();
  }

  /* ---------- salvar ---------- */
  function editedName(){
    var name = (st.item && st.item.name) || 'foto.jpg';
    var base = String(name).replace(/\.[^.]+$/, '') || 'foto';
    return base + ' editada.jpg';
  }
  function doSave(){
    if(st.saving) return;
    st.saving = true;
    if(st.btnSave){ st.btnSave.disabled = true; st.btnSave.textContent = 'Salvando…'; }
    /* Exporta o resultado final (trabalho + ajustes pendentes) em JPEG. */
    var out = document.createElement('canvas');
    renderToCanvas(st.work, st.adj, out, 0);
    if(!out.toBlob){
      st.saving = false;
      if(st.btnSave){ st.btnSave.disabled = false; st.btnSave.textContent = 'Salvar'; }
      safeToast('Não foi possível salvar a foto editada.');
      return;
    }
    out.toBlob(function(blob){
      if(!blob){
        st.saving = false;
        if(st.btnSave){ st.btnSave.disabled = false; st.btnSave.textContent = 'Salvar'; }
        safeToast('Não foi possível salvar a foto editada.');
        return;
      }
      saveBlob(blob).then(function(){
        closeEditor();
      }).catch(function(e){
        console.warn('LuminaEditor: salvar falhou', e);
        safeToast('Não foi possível salvar a foto editada.');
        st.saving = false;
        if(st.btnSave){ st.btnSave.disabled = false; st.btnSave.textContent = 'Salvar'; }
      });
    }, 'image/jpeg', SAVE_QUALITY);
  }
  function saveBlob(blob){
    var name = editedName();
    return blobToBase64(blob).then(function(base64){
      var plugin = getPlugin();
      if(plugin && typeof plugin.saveEditedImage === 'function'){
        return plugin.saveEditedImage({base64: base64, name: name})
          .then(function(){ afterSaved(); })
          .catch(function(e){
            console.warn('LuminaEditor: saveEditedImage nativo falhou, usando fallback importado.', e);
            return saveAsImported(blob, name);
          });
      }
      console.warn('LuminaEditor: saveEditedImage nativo ausente, usando fallback importado.');
      return saveAsImported(blob, name);
    });
  }
  function saveAsImported(blob, name){
    var id = 'imp:' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    var rec = {
      id: id, name: name, type: 'image', mime: 'image/jpeg',
      size: blob.size || 0, date: Date.now(),
      width: st.work.width, height: st.work.height, duration: 0,
      album: 'Importados', source: 'imported', uri: '', path: '',
      blob: blob
    };
    var put = getIdbPut();
    var p;
    if(put){
      p = Promise.resolve().then(function(){ return put(rec); });
    } else {
      /* idbPut ausente: grava direto no mesmo banco/tabela de app.js. */
      p = new Promise(function(res, rej){
        var r = indexedDB.open('lumina-db', 1);
        r.onupgradeneeded = function(){ try{ r.result.createObjectStore('media', {keyPath: 'id'}); }catch(e){} };
        r.onsuccess = function(){
          var tx = r.result.transaction('media', 'readwrite');
          tx.objectStore('media').put(rec);
          tx.oncomplete = function(){ res(); };
          tx.onerror = function(){ rej(tx.error); };
        };
        r.onerror = function(){ rej(r.error); };
      });
    }
    return p.then(function(){
      safeToast('Salvo na galeria (importado).');
      /* Faz o item importado aparecer na grade sem reabrir o app. */
      var chain = Promise.resolve();
      try{
        if(typeof loadImported === 'function') chain = chain.then(function(){ return loadImported(); });
        else if(typeof window.loadImported === 'function') chain = chain.then(function(){ return window.loadImported(); });
      }catch(e){}
      return chain.then(function(){
        try{ if(typeof render === 'function') render(); else if(typeof window.render === 'function') window.render(); }catch(e){}
        afterSaved();
      });
    });
  }
  function afterSaved(){
    try{
      if(typeof ensurePermissionsAndScan === 'function') ensurePermissionsAndScan();
      else if(typeof window.ensurePermissionsAndScan === 'function') window.ensurePermissionsAndScan();
    }catch(e){ console.warn('LuminaEditor: rescan falhou', e); }
    safeToast('Foto editada salva na galeria.');
  }

  renderPreview();
}

/* ---------- global único, sem lançar erro na carga ---------- */
try{
  window.LuminaEditor = {openEditor: openEditor, closeEditor: closeEditor};
}catch(e){
  try{ console.warn('LuminaEditor: não foi possível expor o global.', e); }catch(_){}
}
})();

/* Lumina Galeria — Editor de fotos (v2.3.0; editor completo na v2.7.0).
   Script clássico, sem import/export. Expõe:
     window.LuminaEditor    = { openEditor(item), closeEditor() }
     window.LuminaEditorPro = funções puras testáveis (ajustes finos,
       pixelate, retângulo de endireitar, formato status, compressão).
   Só fotos: vídeos são recusados com toast. O original NUNCA é
   sobrescrito: salvar sempre grava uma cópia nova (nativo
   LuminaMedia().saveEditedImage ou fallback IndexedDB 'imported').
   Pipeline único de renderização (renderToCanvas) para prévia e salvo:
     foto (corte/girar 90°/espelhar/endireitar + filtro/brilho/contraste/
     saturação via ctx.filter) -> ajustes finos em ImageData -> traços
     (caneta/seta/círculo/borrão pixelado) -> adesivos/textos ->
     formato status com fundo desfocado (se ativo).
   Prévia limitada a MAX_PREVIEW_DIM e exportação a MAX_EXPORT_DIM, então
   foto grande não trava a prévia; só o salvar processa em tamanho real.
   Tudo protegido: global ausente vira console.warn + toast, nunca quebra
   o app — nem na carga do módulo. */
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
function createCanvas(w, h, refCanvas){
  var doc = null;
  try{ doc = (refCanvas && refCanvas.ownerDocument) || (typeof document !== 'undefined' ? document : null); }catch(e){}
  if(!doc || !doc.createElement) return null;
  var c = doc.createElement('canvas');
  if(w) c.width = Math.max(1, Math.round(w));
  if(h) c.height = Math.max(1, Math.round(h));
  return c;
}
function clamp(v, lo, hi){ return Math.max(lo, Math.min(hi, v)); }

/* ---------- presets de filtro (ctx.filter) ---------- */
var PRESETS = {
  original: {label: 'Original', filter: ''},
  vivo:     {label: 'Vivo',     filter: 'saturate(1.45) contrast(1.08)'},
  pb:       {label: 'P&B',      filter: 'grayscale(1)'},
  sepia:    {label: 'Sépia',    filter: 'sepia(0.9)'},
  frio:     {label: 'Frio',     filter: 'saturate(1.1) hue-rotate(-20deg) brightness(1.04)'},
  quente:   {label: 'Quente',   filter: 'sepia(0.35) saturate(1.35) brightness(1.02)'}
};
/* Corte (2.7.1): seção em destaque no topo do editor, moldura
   arrastável pelos cantos sobre a foto inteira. ratio = largura/altura
   do RESULTADO final (depois de girar 90°); 0 = Livre/Original. */
var CROP_RATIOS = [
  {id: 'original', label: 'Original', ratio: 0},
  {id: 'livre', label: 'Livre', ratio: 0},
  {id: '1:1',  label: '1:1',  ratio: 1},
  {id: '4:5',  label: '4:5',  ratio: 4 / 5},
  {id: '3:4',  label: '3:4',  ratio: 3 / 4},
  {id: '9:16', label: '9:16', ratio: 9 / 16},
  {id: '16:9', label: '16:9', ratio: 16 / 9},
  {id: '4:3',  label: '4:3',  ratio: 4 / 3}
];
/* Formato status: foto inteira + fundo desfocado (sem cortar). */
var FRAME_RATIOS = {'9:16': 9 / 16, '1:1': 1, '4:5': 4 / 5};
var DRAW_COLORS = ['#FF3B30', '#FF9500', '#FFCC00', '#34C759', '#0A84FF',
                   '#BF5AF2', '#FF375F', '#FFFFFF', '#000000'];
var TEXT_FONTS = [
  {id: 'padrao',    label: 'Padrão',    family: 'system-ui, Roboto, sans-serif', weight: '800'},
  {id: 'serifada',  label: 'Serifada',  family: 'Georgia, "Times New Roman", serif', weight: '700'},
  {id: 'mono',      label: 'Mono',      family: '"Courier New", monospace', weight: '700'},
  {id: 'cursiva',   label: 'Cursiva',   family: '"Comic Sans MS", cursive', weight: '700'},
  {id: 'condensada',label: 'Estreita',  family: '"Roboto Condensed", "sans-serif-condensed", sans-serif', weight: '700'},
  {id: 'leve',      label: 'Leve',      family: '"sans-serif-light", Roboto, sans-serif', weight: '300'}
];
var EMOJIS = ['😀','😂','😍','😎','🥳','😜','🤔','😴','❤️','🔥','⭐','✨',
              '🎉','🎂','⚽','🏆','👍','👏','🙏','💪','🌞','🌈','🐶','🐱',
              '🍕','🍔','🍦','☕','🚗','✈️','🎵','📸'];
/* Ajustes finos: exposição/sombras/realces/temperatura vão de -100 a 100;
   nitidez/vinheta/granulado de 0 a 100. Tudo 0 = sem efeito. */
var FINE_FIELDS = [
  {k: 'exp',        label: 'Exposição',  min: -100, max: 100},
  {k: 'shadows',    label: 'Sombras',    min: -100, max: 100},
  {k: 'highlights', label: 'Realces',    min: -100, max: 100},
  {k: 'temp',       label: 'Temperatura',min: -100, max: 100},
  {k: 'sharp',      label: 'Nitidez',    min: 0,    max: 100},
  {k: 'vignette',   label: 'Vinheta',    min: 0,    max: 100},
  {k: 'grain',      label: 'Granulado',  min: 0,    max: 100}
];
function defaultFine(){
  return {exp: 0, shadows: 0, highlights: 0, temp: 0, sharp: 0, vignette: 0, grain: 0};
}
function fineIsNeutral(f){
  if(!f) return true;
  for(var i = 0; i < FINE_FIELDS.length; i++) if(f[FINE_FIELDS[i].k]) return false;
  return true;
}

function defaultAdj(){
  return {
    rot: 0, flip: false, preset: 'original', bri: 100, con: 100, sat: 100,
    crop: null, text: null,
    fine: defaultFine(),
    straighten: 0,          /* graus, -45..45 */
    drawings: [],           /* {tool,color,widthFrac,blockFrac,points:[{x,y}]} x/y 0..1 do quadro base */
    stickers: [],           /* {id,emoji,x,y,size} size = fração da largura base */
    texts: [],              /* {id,str,x,y,size,color,font,outline,outlineColor} */
    frame: null             /* null | '9:16' | '1:1' | '4:5' */
  };
  /* crop: null | {id, ratio, x, y, w, h} — retângulo normalizado (0..1)
     nas coordenadas da foto de origem (antes de girar/espelhar); ratio é
     a proporção do resultado final (0 = Livre). ox/oy = formato legado.
     text: legado (2.5.0) {str,x,y}; textos novos vivem em texts[]. */
}
function cloneAdj(a){
  var c = defaultAdj();
  c.rot = a.rot; c.flip = a.flip; c.preset = a.preset;
  c.bri = a.bri; c.con = a.con; c.sat = a.sat;
  c.crop = a.crop ? {id: a.crop.id, ratio: a.crop.ratio,
                     x: a.crop.x, y: a.crop.y, w: a.crop.w, h: a.crop.h,
                     ox: a.crop.ox, oy: a.crop.oy} : null;
  c.text = a.text ? {str: a.text.str, x: a.text.x, y: a.text.y} : null;
  if(a.fine) FINE_FIELDS.forEach(function(f){ c.fine[f.k] = a.fine[f.k] || 0; });
  c.straighten = a.straighten || 0;
  c.drawings = (a.drawings || []).map(function(s){
    return {tool: s.tool, color: s.color, widthFrac: s.widthFrac, blockFrac: s.blockFrac,
            points: (s.points || []).map(function(p){ return {x: p.x, y: p.y}; })};
  });
  c.stickers = (a.stickers || []).map(function(s){
    return {id: s.id, emoji: s.emoji, x: s.x, y: s.y, size: s.size};
  });
  c.texts = (a.texts || []).map(function(t){
    return {id: t.id, str: t.str, x: t.x, y: t.y, size: t.size, color: t.color,
            font: t.font, outline: t.outline, outlineColor: t.outlineColor};
  });
  c.frame = a.frame || null;
  return c;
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

/* ---------- corte: geometria pura (testável) ----------
   O retângulo vive normalizado (0..1) nas coordenadas da foto de
   origem. A proporção travada vale para o resultado FINAL: com giro
   de 90°/270° a proporção na origem é o inverso. */
function cropSourceRatio(ratio, rot){
  if(!ratio) return 0;
  var r = ((Number(rot) || 0) % 360 + 360) % 360;
  return (r === 90 || r === 270) ? 1 / ratio : ratio;
}
function clampCropRect(rect){
  var w = clamp(rect.w, 0.02, 1), h = clamp(rect.h, 0.02, 1);
  return {
    x: clamp(rect.x, 0, 1 - w), y: clamp(rect.y, 0, 1 - h), w: w, h: h
  };
}
/* Maior retângulo com a proporção pedida que cabe na foto, centrado
   em (cx, cy) normalizados (padrão: centro). Livre começa com 90%. */
function defaultCropRect(srcW, srcH, ratio, rot, cx, cy){
  cx = cx == null ? 0.5 : cx; cy = cy == null ? 0.5 : cy;
  var rs = cropSourceRatio(ratio, rot);
  var w, h;
  if(!rs){ w = 0.9; h = 0.9; }
  else {
    /* w*srcW / (h*srcH) = rs, maximizando dentro de 1x1 */
    w = 1; h = srcW / (rs * srcH);
    if(h > 1){ h = 1; w = rs * srcH / srcW; }
  }
  return clampCropRect({x: cx - w / 2, y: cy - h / 2, w: w, h: h});
}
function makeCrop(srcW, srcH, id, ratio, rot, center){
  var rect = defaultCropRect(srcW, srcH, ratio, rot,
                             center && center.x, center && center.y);
  return {id: id, ratio: ratio || 0, x: rect.x, y: rect.y, w: rect.w, h: rect.h};
}
/* Redimensiona arrastando um canto: anchor = canto oposto fixo,
   point = posição atual do dedo, ambos normalizados na origem. */
function resizeCropRect(anchor, point, srcW, srcH, ratio, rot){
  var rs = cropSourceRatio(ratio, rot);
  var sx = point.x >= anchor.x ? 1 : -1;
  var sy = point.y >= anchor.y ? 1 : -1;
  var availW = sx > 0 ? 1 - anchor.x : anchor.x;
  var availH = sy > 0 ? 1 - anchor.y : anchor.y;
  var w = Math.abs(point.x - anchor.x);
  var h = Math.abs(point.y - anchor.y);
  if(rs){
    /* segue o dedo nos dois eixos: usa o maior dos dois candidatos */
    var wFromH = h * srcH * rs / srcW;
    w = Math.max(w, wFromH);
    var maxW = Math.min(availW, availH * srcH * rs / srcW);
    var minW = Math.min(maxW, Math.max(0.04, 0.04 * srcH * rs / srcW));
    w = clamp(w, minW, maxW);
    h = w * srcW / (rs * srcH);
  } else {
    w = clamp(w, Math.min(0.04, availW), availW);
    h = clamp(h, Math.min(0.04, availH), availH);
  }
  return clampCropRect({
    x: sx > 0 ? anchor.x : anchor.x - w,
    y: sy > 0 ? anchor.y : anchor.y - h,
    w: w, h: h
  });
}
function moveCropRect(rect, dx, dy){
  return clampCropRect({x: rect.x + dx, y: rect.y + dy, w: rect.w, h: rect.h});
}
/* Origem -> tela (foto girada/espelhada, sem endireitar): só múltiplos
   de 90°, então o retângulo continua alinhado aos eixos. */
function cropPointToDisplay(p, rot, flip){
  var x = flip ? 1 - p.x : p.x, y = p.y;
  var r = ((Number(rot) || 0) % 360 + 360) % 360;
  if(r === 90) return {x: 1 - y, y: x};
  if(r === 180) return {x: 1 - x, y: 1 - y};
  if(r === 270) return {x: y, y: 1 - x};
  return {x: x, y: y};
}
function cropPointFromDisplay(p, rot, flip){
  var r = ((Number(rot) || 0) % 360 + 360) % 360;
  var q;
  if(r === 90) q = {x: p.y, y: 1 - p.x};
  else if(r === 180) q = {x: 1 - p.x, y: 1 - p.y};
  else if(r === 270) q = {x: 1 - p.y, y: p.x};
  else q = {x: p.x, y: p.y};
  if(flip) q.x = 1 - q.x;
  return q;
}
function cropDisplayRect(rect, rot, flip){
  var a = cropPointToDisplay({x: rect.x, y: rect.y}, rot, flip);
  var b = cropPointToDisplay({x: rect.x + rect.w, y: rect.y + rect.h}, rot, flip);
  return {
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y)
  };
}
/* Inverso de cropDisplayRect: retângulo na tela -> retângulo na origem. */
function cropRectFromDisplay(rectD, rot, flip){
  var a = cropPointFromDisplay({x: rectD.x, y: rectD.y}, rot, flip);
  var b = cropPointFromDisplay({x: rectD.x + rectD.w, y: rectD.y + rectD.h}, rot, flip);
  return {
    x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y)
  };
}
/* Tamanho (px) da foto como aparece na tela, já girada 90°/270°. */
function cropDisplaySize(srcW, srcH, rot){
  var r = ((Number(rot) || 0) % 360 + 360) % 360;
  return (r === 90 || r === 270) ? {w: srcH, h: srcW} : {w: srcW, h: srcH};
}
/* Abaixo, as funções de gesto trabalham no espaço da TELA (retângulo
   normalizado sobre a foto girada/espelhada, como o usuário vê).
   dispW/dispH = tamanho da foto na tela em px; ratio = proporção do
   resultado final (0 = Livre). Todas devolvem retângulo sempre dentro
   da foto (0..1), sem buraco vazio, e sem distorcer a proporção. */
function clampCropPos(rect){
  var w = clamp(rect.w, 0.001, 1), h = clamp(rect.h, 0.001, 1);
  return {x: clamp(rect.x, 0, 1 - w), y: clamp(rect.y, 0, 1 - h), w: w, h: h};
}
/* Arrastar a FOTO por baixo da moldura (Google Fotos): o dedo puxa a
   foto, então o retângulo anda ao contrário do dedo. Arrastar para a
   direita revela o lado esquerdo da foto. fingerDx/Dy = deslocamento
   do dedo normalizado (fração da foto na tela). */
function panCropDisplay(rect, fingerDx, fingerDy){
  return clampCropPos({
    x: rect.x - (Number(fingerDx) || 0),
    y: rect.y - (Number(fingerDy) || 0),
    w: rect.w, h: rect.h
  });
}
/* Arrastar uma BORDA (n/s/e/w, meio de cada lado) até `point`
   (normalizado na tela). Livre: só aquele lado anda. Proporção
   travada: a borda oposta fica fixa e o outro eixo cresce/encolhe
   simetricamente em torno do centro (deslizando só se bater na
   beirada da foto) — é o comportamento do Google Fotos e o mais
   previsível: o lado que o dedo segura acompanha o dedo. */
function resizeCropEdgeDisplay(rect, edge, point, dispW, dispH, ratio){
  dispW = Math.max(1, Number(dispW) || 1);
  dispH = Math.max(1, Number(dispH) || 1);
  var x0 = rect.x, y0 = rect.y, x1 = rect.x + rect.w, y1 = rect.y + rect.h;
  var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  var MIN = 0.04;
  if(!ratio){
    if(edge === 'e') x1 = clamp(point.x, x0 + Math.min(MIN, 1 - x0), 1);
    else if(edge === 'w') x0 = clamp(point.x, 0, x1 - Math.min(MIN, x1));
    else if(edge === 's') y1 = clamp(point.y, y0 + Math.min(MIN, 1 - y0), 1);
    else if(edge === 'n') y0 = clamp(point.y, 0, y1 - Math.min(MIN, y1));
    return clampCropPos({x: x0, y: y0, w: x1 - x0, h: y1 - y0});
  }
  var w, h, x, y;
  if(edge === 'e' || edge === 'w'){
    var availW = edge === 'e' ? 1 - x0 : x1;
    var wantW = edge === 'e' ? point.x - x0 : x1 - point.x;
    /* maior largura com a proporção que cabe (h <= 1) a partir da
       borda oposta fixa; menor largura respeitando o mínimo nos
       dois eixos */
    var maxW = Math.min(availW, ratio * dispH / dispW);
    var minW = Math.min(maxW, Math.max(MIN, MIN * ratio * dispH / dispW));
    w = clamp(wantW, minW, maxW);
    h = w * dispW / (ratio * dispH);
    x = edge === 'e' ? x0 : x1 - w;
    y = clamp(cy - h / 2, 0, 1 - h);
  } else {
    var availH = edge === 's' ? 1 - y0 : y1;
    var wantH = edge === 's' ? point.y - y0 : y1 - point.y;
    var maxH = Math.min(availH, dispW / (ratio * dispH));
    var minH = Math.min(maxH, Math.max(MIN, MIN * dispW / (ratio * dispH)));
    h = clamp(wantH, minH, maxH);
    w = h * ratio * dispH / dispW;
    y = edge === 's' ? y0 : y1 - h;
    x = clamp(cx - w / 2, 0, 1 - w);
  }
  return clampCropPos({x: x, y: y, w: w, h: h});
}
/* Pinça: amplia/reduz a foto sob a moldura. scale > 1 = dedos se
   afastando = zoom (retângulo encolhe); scale < 1 = afasta (retângulo
   cresce até encostar nas beiradas). O ponto da foto sob o centro da
   pinça (`center`, normalizado na tela) fica sob os dedos. Zoom
   máximo: retângulo com ~10% do maior enquadramento possível daquela
   proporção (≈10x); se já estiver menor (ex.: canto arrastado), a
   pinça não força crescimento — só não encolhe mais. */
function zoomCropDisplay(rect, center, scale, dispW, dispH){
  dispW = Math.max(1, Number(dispW) || 1);
  dispH = Math.max(1, Number(dispH) || 1);
  scale = Number(scale);
  if(!isFinite(scale) || scale <= 0) scale = 1;
  var f = 1 / scale;
  /* maior retângulo com a mesma proporção que cabe na foto */
  var aspect = (rect.w * dispW) / Math.max(1e-9, rect.h * dispH);
  var fitW = Math.min(1, aspect * dispH / dispW);
  var fitH = fitW * dispW / (aspect * dispH);
  var fitLong = Math.max(fitW * dispW, fitH * dispH);
  var longPx = Math.max(rect.w * dispW, rect.h * dispH);
  var fMin = longPx > 0 ? (0.1 * fitLong) / longPx : 1;
  /* nunca abaixo do mínimo que o clamp do render aceita sem distorcer */
  fMin = Math.max(fMin, 0.02 / Math.max(1e-9, Math.min(rect.w, rect.h)));
  var fMax = Math.min(1 / Math.max(1e-9, rect.w), 1 / Math.max(1e-9, rect.h));
  var lo = Math.min(fMin, 1);
  f = clamp(f, lo, Math.max(fMax, lo));
  var w = rect.w * f, h = rect.h * f;
  return clampCropPos({
    x: center.x - (center.x - rect.x) * f,
    y: center.y - (center.y - rect.y) * f,
    w: w, h: h
  });
}
/* Trocar de formato mantendo o enquadramento: mesmo centro e mesma
   largura em px (a foto não dá zoom; só a moldura muda de altura),
   encolhendo só o necessário para caber na foto. Livre mantém o
   retângulo como está. */
function refitCropRatioDisplay(rect, dispW, dispH, ratio){
  if(!ratio) return clampCropPos({x: rect.x, y: rect.y, w: rect.w, h: rect.h});
  dispW = Math.max(1, Number(dispW) || 1);
  dispH = Math.max(1, Number(dispH) || 1);
  var cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
  var wPx = rect.w * dispW, hPx = wPx / ratio;
  if(hPx > dispH){ hPx = dispH; wPx = hPx * ratio; }
  if(wPx > dispW){ wPx = dispW; hPx = wPx / ratio; }
  var w = wPx / dispW, h = hPx / dispH;
  return clampCropPos({x: cx - w / 2, y: cy - h / 2, w: w, h: h});
}

/* Retângulo de corte (em px da imagem de origem) para o ajuste atual. */
function cropRect(srcW, srcH, crop){
  if(!crop) return {x: 0, y: 0, w: srcW, h: srcH};
  if(crop.x != null && crop.w != null){
    var r = clampCropRect(crop);
    return {x: r.x * srcW, y: r.y * srcH, w: r.w * srcW, h: r.h * srcH};
  }
  if(!crop.ratio) return {x: 0, y: 0, w: srcW, h: srcH};
  /* legado (até 2.7.0): proporção + deslocamento do centro em px */
  var ratio = crop.ratio, w, h;
  if(ratio >= srcW / srcH){ w = srcW; h = srcW / ratio; }
  else { h = srcH; w = srcH * ratio; }
  var maxOx = Math.max(0, (srcW - w) / 2), maxOy = Math.max(0, (srcH - h) / 2);
  var ox = Math.max(-maxOx, Math.min(maxOx, crop.ox || 0));
  var oy = Math.max(-maxOy, Math.min(maxOy, crop.oy || 0));
  return {x: (srcW - w) / 2 + ox, y: (srcH - h) / 2 + oy, w: w, h: h};
}

/* ================================================================
   Funções puras (window.LuminaEditorPro) — sem DOM, testáveis.
   ================================================================ */

/* Aplica os ajustes finos num ImageData (muta e devolve o mesmo objeto).
   fine: {exp, shadows, highlights, temp, sharp, vignette, grain}
   exp/shadows/highlights/temp em -100..100; sharp/vignette/grain 0..100.
   temp > 0 esquenta (mais vermelho, menos azul); < 0 esfria. */
function applyFineAdjustments(imageData, fine){
  if(!imageData || !imageData.data || !imageData.width || !imageData.height) return imageData;
  var f = defaultFine();
  if(fine) FINE_FIELDS.forEach(function(fd){
    var v = Number(fine[fd.k]);
    f[fd.k] = isFinite(v) ? clamp(v, fd.min, fd.max) : 0;
  });
  if(fineIsNeutral(f)) return imageData;
  var w = imageData.width, h = imageData.height, d = imageData.data;
  var expMul = Math.pow(2, f.exp / 100);
  var i, r, g, b, lum, add;
  for(i = 0; i < d.length; i += 4){
    r = d[i] * expMul; g = d[i + 1] * expMul; b = d[i + 2] * expMul;
    if(f.shadows || f.highlights){
      lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      add = 0;
      if(f.shadows){ var sd = 1 - clamp(lum, 0, 255) / 255; add += (f.shadows / 100) * 70 * sd * sd; }
      if(f.highlights){ var hd = clamp(lum, 0, 255) / 255; add += (f.highlights / 100) * 70 * hd * hd; }
      r += add; g += add; b += add;
    }
    if(f.temp){
      r += f.temp * 0.45;
      g += f.temp * 0.12;
      b -= f.temp * 0.45;
    }
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
  }
  /* Nitidez: convolução 3x3 (centro 1+4a, vizinhos -a). */
  if(f.sharp > 0 && w > 2 && h > 2){
    var a = (f.sharp / 100) * 0.9;
    var src = new Uint8ClampedArray(d);
    var x, y, idx, up, down, left, right;
    for(y = 1; y < h - 1; y++){
      for(x = 1; x < w - 1; x++){
        idx = (y * w + x) * 4;
        up = idx - w * 4; down = idx + w * 4; left = idx - 4; right = idx + 4;
        for(var ch = 0; ch < 3; ch++){
          d[idx + ch] = src[idx + ch] * (1 + 4 * a) -
            a * (src[up + ch] + src[down + ch] + src[left + ch] + src[right + ch]);
        }
      }
    }
  }
  /* Vinheta + granulado (ruído determinístico por posição: prévia e
     salvo geram o mesmo padrão, sem piscar entre renders). */
  if(f.vignette > 0 || f.grain > 0){
    var cx = Math.max(1, w / 2), cy = Math.max(1, h / 2);
    var vigAmt = (f.vignette / 100) * 0.8;
    var grainAmt = f.grain * 0.7;
    var px, py, dx, dy, d2, factor, hash, noise;
    for(py = 0; py < h; py++){
      dy = (py - cy) / cy;
      for(px = 0; px < w; px++){
        idx = (py * w + px) * 4;
        factor = 1;
        if(f.vignette > 0){
          dx = (px - cx) / cx;
          d2 = (dx * dx + dy * dy) / 2;      /* 0 no centro, 1 no canto */
          factor = 1 - vigAmt * Math.pow(d2, 1.5);
        }
        noise = 0;
        if(f.grain > 0){
          hash = (px * 374761393 + py * 668265263) | 0;
          hash = Math.imul(hash ^ (hash >> 13), 1274126177);
          noise = (((hash >> 8) & 255) / 255 - 0.5) * grainAmt;
        }
        d[idx]     = d[idx]     * factor + noise;
        d[idx + 1] = d[idx + 1] * factor + noise;
        d[idx + 2] = d[idx + 2] * factor + noise;
      }
    }
  }
  return imageData;
}

/* Pixeliza (borrão em blocos) uma região de um ImageData, no lugar.
   x/y/w/h em px; blockSize = lado do bloco em px (>= 2). */
function pixelateImageData(imageData, x, y, w, h, blockSize){
  if(!imageData || !imageData.data) return imageData;
  var W = imageData.width, H = imageData.height, d = imageData.data;
  var x0 = clamp(Math.floor(Math.min(x, x + w)), 0, W);
  var y0 = clamp(Math.floor(Math.min(y, y + h)), 0, H);
  var x1 = clamp(Math.ceil(Math.max(x, x + w)), 0, W);
  var y1 = clamp(Math.ceil(Math.max(y, y + h)), 0, H);
  var block = Math.max(2, Math.round(blockSize || 12));
  for(var by = y0; by < y1; by += block){
    for(var bx = x0; bx < x1; bx += block){
      var ex = Math.min(x1, bx + block), ey = Math.min(y1, by + block);
      var sr = 0, sg = 0, sb = 0, sa = 0, n = 0, px, py, idx;
      for(py = by; py < ey; py++){
        for(px = bx; px < ex; px++){
          idx = (py * W + px) * 4;
          sr += d[idx]; sg += d[idx + 1]; sb += d[idx + 2]; sa += d[idx + 3]; n++;
        }
      }
      if(!n) continue;
      var ar = sr / n, ag = sg / n, ab = sb / n, aa = sa / n;
      for(py = by; py < ey; py++){
        for(px = bx; px < ex; px++){
          idx = (py * W + px) * 4;
          d[idx] = ar; d[idx + 1] = ag; d[idx + 2] = ab; d[idx + 3] = aa;
        }
      }
    }
  }
  return imageData;
}
/* Mesmo borrão, direto num canvas. Devolve true/false. */
function pixelateCanvas(canvas, x, y, w, h, blockSize){
  try{
    if(!canvas || !canvas.getContext) return false;
    var ctx = canvas.getContext('2d');
    if(!ctx || !ctx.getImageData) return false;
    var x0 = clamp(Math.floor(Math.min(x, x + w)), 0, canvas.width);
    var y0 = clamp(Math.floor(Math.min(y, y + h)), 0, canvas.height);
    var x1 = clamp(Math.ceil(Math.max(x, x + w)), 0, canvas.width);
    var y1 = clamp(Math.ceil(Math.max(y, y + h)), 0, canvas.height);
    if(x1 - x0 < 1 || y1 - y0 < 1) return false;
    var region = ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
    pixelateImageData(region, 0, 0, region.width, region.height, blockSize);
    ctx.putImageData(region, x0, y0);
    return true;
  }catch(e){ return false; }
}

/* Maior retângulo com a MESMA proporção de w×h que cabe dentro da imagem
   girada de angleDeg — é o recorte automático do endireitar, sem bordas
   vazias. Devolve {w, h, scale} (scale = w final / w original). */
function straightenInscribedRect(w, h, angleDeg){
  w = Math.abs(Number(w) || 0); h = Math.abs(Number(h) || 0);
  if(!w || !h) return {w: w, h: h, scale: 1};
  var t = Math.abs((Number(angleDeg) || 0) * Math.PI / 180);
  if(t < 1e-9) return {w: w, h: h, scale: 1};
  var c = Math.cos(t), s = Math.sin(t), ratio = h / w;
  /* Meio-largura a do retângulo inscrito: o canto (a, a*ratio), girado de
     volta, precisa ficar dentro de (±w/2, ±h/2). */
  var a = Math.min(w / (2 * (c + ratio * s)), h / (2 * (s + ratio * c)));
  var outW = 2 * a;
  return {w: outW, h: outW * ratio, scale: outW / w};
}

/* Geometria do formato status: quadro final com a proporção pedida e a
   foto inteira (sem corte, sem perda de resolução) centrada dentro.
   Devolve {outW, outH, fg:{x,y,w,h}} em px (fg = onde a foto entra). */
function statusFrameGeometry(baseW, baseH, ratio){
  baseW = Math.max(1, Number(baseW) || 1);
  baseH = Math.max(1, Number(baseH) || 1);
  ratio = Number(ratio) || (baseW / baseH);
  var outW, outH;
  if(ratio <= baseW / baseH){ outW = baseW; outH = baseW / ratio; }
  else { outH = baseH; outW = baseH * ratio; }
  return {
    outW: outW, outH: outH,
    fg: {x: (outW - baseW) / 2, y: (outH - baseH) / 2, w: baseW, h: baseH}
  };
}

/* Compõe o formato status: fundo = a própria foto ampliada (cover),
   desfocada e levemente escurecida; frente = foto inteira centrada.
   source: canvas; ratio: ex. 9/16; target: canvas opcional de destino.
   Devolve o canvas de destino (ou null se não der). */
function composeStatusFrame(source, ratio, target){
  if(!source || !source.width || !source.height) return null;
  var geo = statusFrameGeometry(source.width, source.height, ratio);
  var out = target || createCanvas(geo.outW, geo.outH, source);
  if(!out || !out.getContext) return null;
  out.width = Math.max(1, Math.round(geo.outW));
  out.height = Math.max(1, Math.round(geo.outH));
  var ctx = out.getContext('2d');
  if(!ctx) return null;
  /* Fundo desfocado: reduz a foto a uma miniatura e amplia de volta
     (desfoque garantido mesmo sem ctx.filter), com blur extra se houver. */
  var tiny = createCanvas(24, Math.max(1, Math.round(24 * source.height / source.width)), source);
  var bgSrc = source;
  if(tiny){
    var tctx = tiny.getContext('2d');
    if(tctx){ tctx.drawImage(source, 0, 0, tiny.width, tiny.height); bgSrc = tiny; }
  }
  var cover = Math.max(out.width / source.width, out.height / source.height) * 1.08;
  var dw = source.width * cover, dh = source.height * cover;
  ctx.save();
  try{ ctx.filter = 'blur(18px) brightness(0.82)'; }catch(e){}
  try{ ctx.imageSmoothingEnabled = true; }catch(e){}
  ctx.drawImage(bgSrc, (out.width - dw) / 2, (out.height - dh) / 2, dw, dh);
  ctx.restore();
  try{ ctx.filter = 'none'; }catch(e){}
  ctx.drawImage(source, Math.round(geo.fg.x), Math.round(geo.fg.y), source.width, source.height);
  return out;
}

function formatBytes(n){
  n = Number(n) || 0;
  if(n < 1024) return n + ' B';
  if(n < 1024 * 1024) return (n / 1024).toFixed(n < 10240 ? 1 : 0).replace('.', ',') + ' KB';
  return (n / (1024 * 1024)).toFixed(2).replace('.', ',') + ' MB';
}

/* Estima (gerando o blob de verdade) o tamanho de uma cópia comprimida.
   opts: {quality: 0..1 (ou 1..100), maxWidth: px, type: 'image/jpeg'}
   Resolve {blob, size, width, height, quality}. */
function estimateCompression(canvas, opts){
  opts = opts || {};
  var quality = Number(opts.quality);
  if(!isFinite(quality) || quality <= 0) quality = SAVE_QUALITY;
  if(quality > 1) quality = quality / 100;
  quality = clamp(quality, 0.05, 1);
  var type = opts.type || 'image/jpeg';
  return new Promise(function(res, rej){
    if(!canvas || !canvas.width || !canvas.height){ rej(new Error('canvas inválido')); return; }
    var src = canvas;
    var maxWidth = Number(opts.maxWidth) || 0;
    if(maxWidth > 0 && canvas.width > maxWidth){
      var scaled = createCanvas(maxWidth, canvas.height * maxWidth / canvas.width, canvas);
      if(scaled){
        var sctx = scaled.getContext('2d');
        if(sctx){ sctx.drawImage(canvas, 0, 0, scaled.width, scaled.height); src = scaled; }
      }
    }
    function done(blob, size){
      res({blob: blob || null, size: size, width: src.width, height: src.height, quality: quality});
    }
    if(typeof src.toBlob === 'function'){
      src.toBlob(function(blob){
        if(blob) done(blob, blob.size || 0);
        else rej(new Error('não foi possível gerar a cópia'));
      }, type, quality);
    } else if(typeof src.toDataURL === 'function'){
      try{
        var url = src.toDataURL(type, quality);
        var b64 = url.indexOf(',') >= 0 ? url.split(',')[1] : '';
        done(null, Math.floor(b64.length * 3 / 4));
      }catch(e){ rej(e); }
    } else {
      rej(new Error('canvas sem toBlob/toDataURL'));
    }
  });
}

/* ================================================================
   Renderização — um pipeline só para prévia e arquivo salvo.
   Coordenadas de traços/adesivos/textos são relativas (0..1) ao
   quadro base (foto já cortada/girada/endireitada, antes do formato
   status); tamanhos são frações da largura base. Assim saem na
   posição/escala certas em qualquer resolução.
   ================================================================ */
function baseOutputSize(srcW, srcH, adj){
  var rect = cropRect(srcW, srcH, adj.crop);
  var rot = ((adj.rot % 360) + 360) % 360;
  var swapped = (rot === 90 || rot === 270);
  var w = swapped ? rect.h : rect.w;
  var h = swapped ? rect.w : rect.h;
  var straighten = clamp(Number(adj.straighten) || 0, -45, 45);
  if(straighten){
    var ins = straightenInscribedRect(w, h, straighten);
    w = ins.w; h = ins.h;
  }
  return {rect: rect, rot: rot, straighten: straighten, w: w, h: h};
}
function fontById(id){
  for(var i = 0; i < TEXT_FONTS.length; i++) if(TEXT_FONTS[i].id === id) return TEXT_FONTS[i];
  return TEXT_FONTS[0];
}
function drawStroke(ctx, baseCanvas, stroke, W, H){
  var pts = stroke.points || [];
  if(!pts.length) return;
  function px(p){ return {x: p.x * W, y: p.y * H}; }
  if(stroke.tool === 'pixel'){
    if(pts.length < 2) return;
    var a = px(pts[0]), b = px(pts[pts.length - 1]);
    var block = Math.max(4, Math.round((stroke.blockFrac || 0.02) * W));
    pixelateCanvas(baseCanvas, a.x, a.y, b.x - a.x, b.y - a.y, block);
    return;
  }
  var lw = Math.max(1, (stroke.widthFrac || 0.01) * W);
  ctx.save();
  ctx.strokeStyle = stroke.color || '#FF3B30';
  ctx.fillStyle = stroke.color || '#FF3B30';
  ctx.lineWidth = lw;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if(stroke.tool === 'pen'){
    if(pts.length === 1){
      var p0 = px(pts[0]);
      ctx.beginPath(); ctx.arc(p0.x, p0.y, lw / 2, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.beginPath();
      var p1 = px(pts[0]); ctx.moveTo(p1.x, p1.y);
      for(var i = 1; i < pts.length; i++){ var pp = px(pts[i]); ctx.lineTo(pp.x, pp.y); }
      ctx.stroke();
    }
  } else if(stroke.tool === 'arrow' && pts.length >= 2){
    var s = px(pts[0]), e = px(pts[pts.length - 1]);
    ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(e.x, e.y); ctx.stroke();
    var ang = Math.atan2(e.y - s.y, e.x - s.x);
    var head = Math.max(lw * 3.2, W * 0.028);
    [ang + Math.PI * 0.82, ang - Math.PI * 0.82].forEach(function(ha){
      ctx.beginPath();
      ctx.moveTo(e.x, e.y);
      ctx.lineTo(e.x + head * Math.cos(ha), e.y + head * Math.sin(ha));
      ctx.stroke();
    });
  } else if(stroke.tool === 'circle' && pts.length >= 2){
    var c1 = px(pts[0]), c2 = px(pts[pts.length - 1]);
    var cx = (c1.x + c2.x) / 2, cy = (c1.y + c2.y) / 2;
    var rx = Math.max(1, Math.abs(c2.x - c1.x) / 2);
    var ry = Math.max(1, Math.abs(c2.y - c1.y) / 2);
    ctx.beginPath();
    if(typeof ctx.ellipse === 'function') ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    else { ctx.save(); ctx.translate(cx, cy); ctx.scale(1, ry / rx); ctx.arc(0, 0, rx, 0, Math.PI * 2); ctx.restore(); }
    ctx.stroke();
  }
  ctx.restore();
}
function drawTextItem(ctx, t, W, H){
  if(!t || !t.str) return;
  var fs = Math.max(10, Math.round((t.size || 0.065) * W));
  var font = fontById(t.font);
  ctx.save();
  ctx.font = font.weight + ' ' + fs + 'px ' + font.family;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  var tx = (t.x != null ? t.x : 0.5) * W;
  var ty = (t.y != null ? t.y : 0.85) * H;
  if(t.outline !== false){
    ctx.lineWidth = Math.max(2, fs / 7);
    ctx.strokeStyle = t.outlineColor || 'rgba(0,0,0,0.75)';
    ctx.lineJoin = 'round';
    ctx.strokeText(t.str, tx, ty);
  }
  ctx.fillStyle = t.color || '#FFFFFF';
  ctx.fillText(t.str, tx, ty);
  ctx.restore();
}
function drawSticker(ctx, s, W, H){
  if(!s || !s.emoji) return;
  var fs = Math.max(12, Math.round((s.size || 0.16) * W));
  ctx.save();
  ctx.font = fs + 'px "Noto Color Emoji", "Apple Color Emoji", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(s.emoji, (s.x != null ? s.x : 0.5) * W, (s.y != null ? s.y : 0.5) * H);
  ctx.restore();
}

/* Desenha work + ajustes num canvas destino.
   maxDim limita o maior lado (pré-visualização); 0 = tamanho real.
   opts: {maxWidth, preview, grid, selected:{kind,id}, extraStroke}
   Grade/seleção só entram com preview=true — nunca no arquivo salvo. */
function renderToCanvas(work, adj, target, maxDim, opts){
  opts = opts || {};
  if(!work || !target) return false;
  var base = baseOutputSize(work.width, work.height, adj);
  var frameRatio = adj.frame ? FRAME_RATIOS[adj.frame] : 0;
  var geo = frameRatio ? statusFrameGeometry(base.w, base.h, frameRatio)
                       : {outW: base.w, outH: base.h, fg: {x: 0, y: 0, w: base.w, h: base.h}};
  var scale = 1;
  if(maxDim && Math.max(geo.outW, geo.outH) > maxDim) scale = maxDim / Math.max(geo.outW, geo.outH);
  if(opts.maxWidth && geo.outW > opts.maxWidth) scale = Math.min(scale, opts.maxWidth / geo.outW);

  var baseCanvas = createCanvas(base.w * scale, base.h * scale, target);
  if(!baseCanvas) return false;
  var ctx = baseCanvas.getContext('2d');
  if(!ctx) return false;
  var W = baseCanvas.width, H = baseCanvas.height;
  ctx.save();
  ctx.clearRect(0, 0, W, H);
  try{ ctx.filter = filterString(adj); }catch(e){}
  ctx.translate(W / 2, H / 2);
  ctx.rotate((base.rot + base.straighten) * Math.PI / 180);
  ctx.scale(adj.flip ? -1 : 1, 1);
  ctx.drawImage(work,
    base.rect.x, base.rect.y, base.rect.w, base.rect.h,
    -base.rect.w * scale / 2, -base.rect.h * scale / 2,
    base.rect.w * scale, base.rect.h * scale);
  ctx.restore();
  try{ ctx.filter = 'none'; }catch(e){}

  /* Ajustes finos em ImageData: compõem com filtro/brilho/etc. acima,
     iguais na prévia e no salvo (só muda a resolução). */
  if(adj.fine && !fineIsNeutral(adj.fine) && ctx.getImageData){
    try{
      var imgData = ctx.getImageData(0, 0, W, H);
      applyFineAdjustments(imgData, adj.fine);
      ctx.putImageData(imgData, 0, 0);
    }catch(e){ console.warn('LuminaEditor: ajustes finos falharam', e); }
  }

  /* Traços na ordem em que foram feitos (o borrão pixelado amostra o
     que já está desenhado, então esconde de verdade). */
  var strokes = (adj.drawings || []).slice();
  if(opts.extraStroke) strokes.push(opts.extraStroke);
  strokes.forEach(function(s){ drawStroke(ctx, baseCanvas, s, W, H); });
  (adj.stickers || []).forEach(function(s){ drawSticker(ctx, s, W, H); });
  if(adj.text && adj.text.str){
    drawTextItem(ctx, {str: adj.text.str, x: adj.text.x, y: adj.text.y, size: 0.065}, W, H);
  }
  (adj.texts || []).forEach(function(t){ drawTextItem(ctx, t, W, H); });

  /* Formato status ou cópia direta para o destino. */
  var fgPx;
  if(frameRatio){
    if(!composeStatusFrame(baseCanvas, frameRatio, target)) return false;
    var g2 = statusFrameGeometry(W, H, frameRatio);
    fgPx = {x: Math.round(g2.fg.x), y: Math.round(g2.fg.y), w: W, h: H};
  } else {
    target.width = W; target.height = H;
    var tctx = target.getContext('2d');
    if(!tctx) return false;
    tctx.clearRect(0, 0, W, H);
    tctx.drawImage(baseCanvas, 0, 0);
    fgPx = {x: 0, y: 0, w: W, h: H};
  }

  if(opts.preview){
    var pctx = target.getContext('2d');
    if(pctx && opts.grid){
      pctx.save();
      pctx.strokeStyle = 'rgba(168,199,250,0.85)';
      pctx.lineWidth = Math.max(1, target.width / 600);
      pctx.beginPath();
      [1 / 3, 2 / 3].forEach(function(fr){
        pctx.moveTo(fgPx.x + fgPx.w * fr, fgPx.y);
        pctx.lineTo(fgPx.x + fgPx.w * fr, fgPx.y + fgPx.h);
        pctx.moveTo(fgPx.x, fgPx.y + fgPx.h * fr);
        pctx.lineTo(fgPx.x + fgPx.w, fgPx.y + fgPx.h * fr);
      });
      pctx.stroke();
      pctx.restore();
    }
    if(pctx && opts.selected){
      var sel = null;
      var pool = opts.selected.kind === 'text' ? (adj.texts || []) : (adj.stickers || []);
      pool.forEach(function(it){ if(it.id === opts.selected.id) sel = it; });
      if(sel){
        var sw = (sel.size || 0.16) * fgPx.w;
        if(opts.selected.kind === 'text') sw = Math.max(sw, String(sel.str || '').length * sw * 0.62);
        var sh = (sel.size || 0.16) * fgPx.w * 1.25;
        pctx.save();
        pctx.strokeStyle = '#A8C7FA';
        pctx.lineWidth = Math.max(1.5, target.width / 500);
        try{ pctx.setLineDash([8, 6]); }catch(e){}
        pctx.strokeRect(fgPx.x + sel.x * fgPx.w - sw / 2, fgPx.y + sel.y * fgPx.h - sh / 2, sw, sh);
        pctx.restore();
      }
    }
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
  var c = createCanvas(src.width, src.height, src) || document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  var ctx = c.getContext('2d');
  if(ctx) ctx.drawImage(src, 0, 0);
  return c;
}

/* ---------- estado da sessão de edição (um editor por vez) ---------- */
var session = null;
var nextItemId = 1;

function closeEditor(){
  if(!session) return;
  try{ document.removeEventListener('keydown', session.onKey, true); }catch(e){}
  try{ if(session.onResize) window.removeEventListener('resize', session.onResize); }catch(e){}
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
    presetBtns: {}, cropBtns: {}, frameBtns: {}, toolBtns: {},
    fineInputs: {}, fineVals: {},
    sliderBri: null, sliderCon: null, sliderSat: null,
    valBri: null, valCon: null, valSat: null,
    btnUndo: null, btnApply: null, btnSave: null, btnUndoStroke: null,
    cropHint: null, cropFrame: null, cropMode: false, btnCropToggle: null,
    cropBar: null, fsCropBtns: {}, cropSnapshot: null, exitCrop: null,
    cropView: null, cropAnim: null,   /* vista da moldura/foto (2.7.3) */
    prevOverflow: document.body.style.overflow || '',
    /* ferramentas novas */
    tool: 'none', drawColor: '#FF3B30', thickness: 10,
    selected: null,               /* {kind:'sticker'|'text', id} */
    textColor: '#FFFFFF', textFont: 'padrao', textOutline: true, textOutlineColor: '#000000',
    pointers: {}, gesture: null, currentStroke: null,
    showGrid: false, gridTimer: null, rafPending: false,
    showingOriginal: false, holdTimer: null,
    compress: {quality: 80, maxWidth: 0, blob: null, dims: null, dirty: true, busy: false},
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
        '<div class="lum-ed-cropframe" hidden>' +
          '<span class="lum-ed-crop-handle lum-ed-crop-edge" data-edge="n"></span>' +
          '<span class="lum-ed-crop-handle lum-ed-crop-edge" data-edge="s"></span>' +
          '<span class="lum-ed-crop-handle lum-ed-crop-edge" data-edge="e"></span>' +
          '<span class="lum-ed-crop-handle lum-ed-crop-edge" data-edge="w"></span>' +
          '<span class="lum-ed-crop-handle" data-corner="nw"></span>' +
          '<span class="lum-ed-crop-handle" data-corner="ne"></span>' +
          '<span class="lum-ed-crop-handle" data-corner="sw"></span>' +
          '<span class="lum-ed-crop-handle" data-corner="se"></span>' +
        '</div>' +
        '<span class="lum-ed-orig-badge" hidden>Original</span>' +
        '<p class="lum-ed-crop-hint" hidden>Arraste a foto para enquadrar · pinça para ampliar · alças para cortar.</p></div>' +
      '<div class="lum-ed-cropbar" hidden>' +
        '<p class="lum-ed-cropbar-hint">Arraste a foto para enquadrar · pinça para ampliar · alças para cortar</p>' +
        '<div class="lum-ed-cropbar-chips" role="group" aria-label="Formatos de corte"></div>' +
        '<div class="lum-ed-cropbar-actions">' +
          '<button class="btn ghost" type="button" data-act="crop-cancel">Cancelar</button>' +
          '<button class="btn" type="button" data-act="crop-rotate">⟳ Girar</button>' +
          '<button class="btn" type="button" data-act="crop-flip">⇋ Espelhar</button>' +
          '<button class="btn primary lum-ed-crop-done" type="button" data-act="crop-done">✓ Pronto</button>' +
        '</div>' +
      '</div>' +
      '<p class="lum-ed-hold-hint">Segure o dedo na foto para ver o antes (original); solte para voltar ao depois.</p>' +
      '<div class="lum-ed-controls">' +
        '<div class="lum-ed-label lum-ed-crop-label">✂️ Cortar foto</div>' +
        '<div class="lum-ed-row">' +
          '<button class="btn lum-ed-crop-toggle" type="button" data-act="crop-toggle">✂️ Cortar</button>' +
          '<button class="btn" type="button" data-act="rotate">⟳ Girar 90°</button>' +
          '<button class="btn" type="button" data-act="flip">⇋ Espelhar</button>' +
        '</div>' +
        '<div class="lum-ed-row lum-ed-crops"></div>' +
        '<p class="lum-ed-sec-hint lum-ed-crop-help">Toque num formato (ou em Cortar) e a foto abre em tela cheia para cortar. “Original” desfaz o corte.</p>' +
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

        '<details class="lum-ed-sec" open><summary>Ajustes finos</summary>' +
          '<div class="lum-ed-sliders lum-ed-fine"></div>' +
          '<div class="lum-ed-row lum-ed-sec-actions">' +
            '<button class="btn" type="button" data-act="fine-reset">Resetar ajustes finos</button>' +
          '</div>' +
        '</details>' +

        '<details class="lum-ed-sec"><summary>Endireitar</summary>' +
          '<div class="lum-ed-sliders">' +
            '<label>Ângulo <input type="range" min="-45" max="45" step="0.5" value="0" data-k="straighten"><span>0°</span></label>' +
          '</div>' +
          '<p class="lum-ed-sec-hint">A grade ajuda a alinhar o horizonte. As bordas vazias são recortadas automaticamente.</p>' +
          '<div class="lum-ed-row lum-ed-sec-actions">' +
            '<button class="btn" type="button" data-act="straighten-reset">Zerar ângulo</button>' +
          '</div>' +
        '</details>' +

        '<details class="lum-ed-sec"><summary>Desenhar e marcar</summary>' +
          '<div class="lum-ed-row lum-ed-tools">' +
            '<button class="btn lum-ed-tool active" type="button" data-tool="none">Nenhum</button>' +
            '<button class="btn lum-ed-tool" type="button" data-tool="pen">✏️ Caneta</button>' +
            '<button class="btn lum-ed-tool" type="button" data-tool="arrow">↗ Seta</button>' +
            '<button class="btn lum-ed-tool" type="button" data-tool="circle">◯ Círculo</button>' +
            '<button class="btn lum-ed-tool" type="button" data-tool="pixel">▦ Borrão</button>' +
          '</div>' +
          '<p class="lum-ed-sec-hint">O borrão pixelado esconde placa, rosto ou documento: arraste sobre a região.</p>' +
          '<div class="lum-ed-label">Cor do traço</div>' +
          '<div class="lum-ed-swatches" data-sw="draw"></div>' +
          '<div class="lum-ed-sliders">' +
            '<label>Espessura <input type="range" min="2" max="48" value="10" data-k="thickness"><span>10</span></label>' +
          '</div>' +
          '<div class="lum-ed-row lum-ed-sec-actions">' +
            '<button class="btn" type="button" data-act="undo-stroke">↩ Desfazer traço</button>' +
            '<button class="btn" type="button" data-act="clear-strokes">Limpar desenhos</button>' +
          '</div>' +
        '</details>' +

        '<details class="lum-ed-sec"><summary>Adesivos e texto</summary>' +
          '<div class="lum-ed-emoji-grid"></div>' +
          '<p class="lum-ed-sec-hint">Toque num adesivo para colocar na foto. Arraste para mover; pinça com dois dedos ou o slider abaixo muda o tamanho. O botão “T Texto” adiciona texto (ou edita o texto selecionado).</p>' +
          '<div class="lum-ed-sliders">' +
            '<label>Tamanho <input type="range" min="3" max="50" step="0.5" value="16" data-k="item-size"><span>16%</span></label>' +
          '</div>' +
          '<div class="lum-ed-row">' +
            '<label class="lum-ed-select-label">Fonte <select class="lum-ed-font"></select></label>' +
            '<label class="lum-ed-check"><input type="checkbox" data-k="outline" checked> Contorno</label>' +
            '<button class="btn" type="button" data-act="outline-color">Contorno: preto</button>' +
          '</div>' +
          '<div class="lum-ed-label">Cor do texto</div>' +
          '<div class="lum-ed-swatches" data-sw="text"></div>' +
          '<div class="lum-ed-row lum-ed-sec-actions">' +
            '<button class="btn" type="button" data-act="delete-item">Excluir selecionado</button>' +
          '</div>' +
        '</details>' +

        '<details class="lum-ed-sec"><summary>Formato status (sem cortar)</summary>' +
          '<div class="lum-ed-row lum-ed-frames">' +
            '<button class="btn lum-ed-frame active" type="button" data-frame="">Nenhum</button>' +
            '<button class="btn lum-ed-frame" type="button" data-frame="9:16">9:16 Status</button>' +
            '<button class="btn lum-ed-frame" type="button" data-frame="1:1">1:1</button>' +
            '<button class="btn lum-ed-frame" type="button" data-frame="4:5">4:5</button>' +
          '</div>' +
          '<p class="lum-ed-sec-hint">A foto entra inteira e o fundo desfocado da própria foto preenche as bordas.</p>' +
        '</details>' +

        '<details class="lum-ed-sec"><summary>Comprimir para enviar</summary>' +
          '<div class="lum-ed-sliders">' +
            '<label>Qualidade <input type="range" min="30" max="95" value="80" data-k="quality"><span>80%</span></label>' +
          '</div>' +
          '<div class="lum-ed-label">Largura máxima</div>' +
          '<div class="lum-ed-row lum-ed-widths">' +
            '<button class="btn lum-ed-width active" type="button" data-width="0">Original</button>' +
            '<button class="btn lum-ed-width" type="button" data-width="2048">2048</button>' +
            '<button class="btn lum-ed-width" type="button" data-width="1600">1600</button>' +
            '<button class="btn lum-ed-width" type="button" data-width="1280">1280</button>' +
            '<button class="btn lum-ed-width" type="button" data-width="800">800</button>' +
          '</div>' +
          '<p class="lum-ed-compress-info">Toque em “Estimar tamanho” para ver quanto a cópia leve vai pesar.</p>' +
          '<div class="lum-ed-row lum-ed-sec-actions">' +
            '<button class="btn" type="button" data-act="estimate">Estimar tamanho</button>' +
            '<button class="btn" type="button" data-act="save-light">Salvar cópia leve</button>' +
            '<button class="btn" type="button" data-act="share-light">Compartilhar leve</button>' +
          '</div>' +
        '</details>' +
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
  st.cropFrame = overlay.querySelector('.lum-ed-cropframe');
  st.cropBar = overlay.querySelector('.lum-ed-cropbar');
  var titleSmall = overlay.querySelector('.lum-ed-title small');
  if(titleSmall) titleSmall.textContent = item.name || '';
  session = st;

  /* ---------- helpers de UI ---------- */
  function q(sel){ return overlay.querySelector(sel); }
  function selectedItem(){
    if(!st.selected) return null;
    var pool = st.selected.kind === 'text' ? st.adj.texts : st.adj.stickers;
    for(var i = 0; i < pool.length; i++) if(pool[i].id === st.selected.id) return pool[i];
    return null;
  }
  function renderPreview(){
    if(!session || session !== st || st.showingOriginal) return;
    st.compress.dirty = true;
    if(st.cropMode){
      /* Modo corte: mostra a foto INTEIRA (com giro/espelho/filtro) e a
         moldura por cima; desenho/adesivo/texto/endireitar/formato
         status voltam ao sair — eles vivem no quadro já cortado. */
      var adjFull = cloneAdj(st.adj);
      adjFull.crop = null; adjFull.frame = null; adjFull.straighten = 0;
      adjFull.drawings = []; adjFull.stickers = []; adjFull.texts = [];
      adjFull.text = null;
      renderToCanvas(st.work, adjFull, st.canvas, MAX_PREVIEW_DIM, {preview: true});
      layoutCropFrame();
    } else {
      clearCropViewStyles();
      renderToCanvas(st.work, st.adj, st.canvas, MAX_PREVIEW_DIM, {
        preview: true, grid: st.showGrid, selected: st.selected, extraStroke: st.currentStroke
      });
    }
    if(st.btnUndo) st.btnUndo.disabled = st.undo.length === 0;
    if(st.btnUndoStroke) st.btnUndoStroke.disabled = st.adj.drawings.length === 0;
    var del = q('[data-act=delete-item]');
    if(del) del.disabled = !selectedItem();
  }
  /* Prévia ao vivo sem travar: coalesce renders de slider/arraste num
     frame só (o ImageData de ajustes finos roda no máximo 1x/frame). */
  function scheduleRender(){
    if(st.rafPending) return;
    st.rafPending = true;
    var run = function(){ st.rafPending = false; renderPreview(); };
    if(typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }
  /* ---------- vista do corte (2.7.3, estilo Google Fotos) ----------
     A moldura fica encaixada na tela e a FOTO se move/amplia por
     baixo dela. st.cropView guarda, em px do palco:
       frame  = retângulo da moldura na tela
       scaleX/scaleY = tamanho da foto inteira na tela (px por 1.0)
       originX/originY = canto da foto inteira na tela
     Invariante: frame = origin + rectD * scale (rectD = retângulo de
     corte normalizado no espaço da tela). Arrastar/pinçar a foto
     mantém `frame` e muda origin/scale; arrastar alça mantém
     origin/scale (foto parada) e muda `frame`; ao soltar a alça, a
     moldura assenta de volta ao encaixe com animação curta.
     O retângulo salvo continua sendo adj.crop normalizado na origem,
     então prévia = salvo por construção. */
  function cropRectDNow(){
    return cropDisplayRect(st.adj.crop, st.adj.rot, st.adj.flip);
  }
  function setCropFromDisplay(rectD){
    if(!st.adj.crop) return;
    var r = cropRectFromDisplay(rectD, st.adj.rot, st.adj.flip);
    st.adj.crop.x = r.x; st.adj.crop.y = r.y;
    st.adj.crop.w = r.w; st.adj.crop.h = r.h;
  }
  function cropDispSizeNow(){
    return cropDisplaySize(st.work.width, st.work.height, st.adj.rot);
  }
  /* Moldura encaixada: maior tamanho que cabe no palco (margem de
     24px para as alças de 48px caberem), centrada, com a proporção
     do retângulo de corte em px. */
  function fitCropFrame(rectD){
    var sRect = st.stage.getBoundingClientRect();
    if(!sRect.width || !sRect.height) return null;
    var disp = cropDispSizeNow();
    var aspect = (rectD.w * disp.w) / Math.max(1e-9, rectD.h * disp.h);
    /* filho absoluto ignora o padding do palco: desconta o safe-area
       do topo na mão p/ a moldura não entrar embaixo do notch */
    var padTop = 0;
    try{
      if(typeof getComputedStyle === 'function')
        padTop = parseFloat(getComputedStyle(st.stage).paddingTop) || 0;
    }catch(e){}
    var topLimit = Math.max(24, padTop + 8);
    var availW = Math.max(40, sRect.width - 48);
    var availH = Math.max(40, sRect.height - topLimit - 24);
    var w = Math.min(availW, availH * aspect);
    var h = w / aspect;
    return {l: (sRect.width - w) / 2, t: topLimit + (availH - h) / 2, w: w, h: h};
  }
  function cropViewFromFrame(frame, rectD){
    var scaleX = frame.w / Math.max(1e-9, rectD.w);
    var scaleY = frame.h / Math.max(1e-9, rectD.h);
    return {
      frame: {l: frame.l, t: frame.t, w: frame.w, h: frame.h},
      scaleX: scaleX, scaleY: scaleY,
      originX: frame.l - rectD.x * scaleX,
      originY: frame.t - rectD.y * scaleY
    };
  }
  function cropViewFromTransform(view, rectD){
    return {
      frame: {
        l: view.originX + rectD.x * view.scaleX,
        t: view.originY + rectD.y * view.scaleY,
        w: Math.max(8, rectD.w * view.scaleX),
        h: Math.max(8, rectD.h * view.scaleY)
      },
      scaleX: view.scaleX, scaleY: view.scaleY,
      originX: view.originX, originY: view.originY
    };
  }
  function fitCropView(){
    if(!st.adj.crop){ st.cropView = null; return; }
    var rectD = cropRectDNow();
    var frame = fitCropFrame(rectD);
    st.cropView = frame ? cropViewFromFrame(frame, rectD) : null;
  }
  function clearCropViewStyles(){
    st.cropView = null;
    if(st.cropFrame){
      st.cropFrame.hidden = true;
      st.cropFrame.classList.remove('lum-ed-crop-active');
    }
    if(st.stage) st.stage.classList.remove('lum-ed-cropview');
    if(st.canvas){
      st.canvas.style.left = ''; st.canvas.style.top = '';
      st.canvas.style.width = ''; st.canvas.style.height = '';
    }
  }
  /* Aplica st.cropView ao DOM: foto (canvas) transformada + moldura. */
  function layoutCropFrame(){
    if(!st.cropFrame) return;
    if(!st.cropMode || !st.adj.crop){ clearCropViewStyles(); return; }
    if(!st.cropView) fitCropView();
    if(!st.cropView){ st.cropFrame.hidden = true; return; }
    var v = st.cropView;
    st.stage.classList.add('lum-ed-cropview');
    st.canvas.style.left = v.originX + 'px';
    st.canvas.style.top = v.originY + 'px';
    st.canvas.style.width = v.scaleX + 'px';
    st.canvas.style.height = v.scaleY + 'px';
    st.cropFrame.hidden = false;
    st.cropFrame.style.left = v.frame.l + 'px';
    st.cropFrame.style.top = v.frame.t + 'px';
    st.cropFrame.style.width = v.frame.w + 'px';
    st.cropFrame.style.height = v.frame.h + 'px';
  }
  function cancelCropAnim(snapToTarget){
    var anim = st.cropAnim;
    if(!anim) return;
    st.cropAnim = null;
    if(anim.raf && typeof cancelAnimationFrame === 'function'){
      try{ cancelAnimationFrame(anim.raf); }catch(e){}
    }
    if(snapToTarget && anim.targetRectD && st.adj.crop){
      setCropFromDisplay(anim.targetRectD);
      fitCropView();
      layoutCropFrame();
    }
  }
  /* Animação curta e suave (troca de formato / assentamento). Nunca
     roda durante gesto: pointerdown cancela congelando onde está. */
  function animateCrop(step, durMs, targetRectD){
    cancelCropAnim(false);
    if(typeof requestAnimationFrame !== 'function'){ step(1); return; }
    var anim = {raf: 0, targetRectD: targetRectD || null};
    st.cropAnim = anim;
    var start = null;
    var tick = function(ts){
      if(st.cropAnim !== anim || session !== st){ st.cropAnim = null; return; }
      if(start === null) start = ts;
      var t = durMs > 0 ? Math.min(1, (ts - start) / durMs) : 1;
      var eased = 1 - Math.pow(1 - t, 3);
      step(eased);
      if(t < 1) anim.raf = requestAnimationFrame(tick);
      else st.cropAnim = null;
    };
    anim.raf = requestAnimationFrame(tick);
  }
  /* Troca de formato: interpola o retângulo (centro preservado pela
     função pura) e a moldura encaixa a cada passo — sem salto. */
  function animateCropTo(rectDTarget){
    var from = cropRectDNow();
    animateCrop(function(t){
      var rectD = {
        x: from.x + (rectDTarget.x - from.x) * t,
        y: from.y + (rectDTarget.y - from.y) * t,
        w: from.w + (rectDTarget.w - from.w) * t,
        h: from.h + (rectDTarget.h - from.h) * t
      };
      setCropFromDisplay(rectD);
      var frame = fitCropFrame(rectD);
      if(frame) st.cropView = cropViewFromFrame(frame, rectD);
      layoutCropFrame();
    }, 200, rectDTarget);
  }
  /* Ao soltar uma alça (ou pinça que começou numa alça), a moldura
     volta ao encaixe da tela com a foto junto — assentamento suave,
     sem mudar o retângulo de corte. */
  function settleCropView(){
    if(!st.cropMode || !st.adj.crop || !st.cropView) return;
    var rectD = cropRectDNow();
    var target = fitCropFrame(rectD);
    if(!target) return;
    var from = {l: st.cropView.frame.l, t: st.cropView.frame.t,
                w: st.cropView.frame.w, h: st.cropView.frame.h};
    if(Math.abs(from.l - target.l) < 1 && Math.abs(from.t - target.t) < 1 &&
       Math.abs(from.w - target.w) < 1 && Math.abs(from.h - target.h) < 1){
      layoutCropFrame();
      return;
    }
    animateCrop(function(t){
      var frame = {
        l: from.l + (target.l - from.l) * t,
        t: from.t + (target.t - from.t) * t,
        w: from.w + (target.w - from.w) * t,
        h: from.h + (target.h - from.h) * t
      };
      st.cropView = cropViewFromFrame(frame, rectD);
      layoutCropFrame();
    }, 180, null);
  }
  function syncCropModeUI(){
    /* 2.7.2: corte em tela cheia — painel some, foto grande,
       barrinha de formatos/ações embaixo. */
    overlay.classList.toggle('lum-ed-cropping', st.cropMode);
    if(st.cropBar) st.cropBar.hidden = !st.cropMode;
    if(st.btnCropToggle){
      st.btnCropToggle.textContent = '✂️ Cortar';
      st.btnCropToggle.classList.toggle('active', !!st.adj.crop);
    }
    if(st.cropHint) st.cropHint.hidden = !st.cropMode;
    syncCropButtons();
  }
  function cloneCrop(c){
    return c ? {id: c.id, ratio: c.ratio, x: c.x, y: c.y, w: c.w, h: c.h,
                ox: c.ox, oy: c.oy} : null;
  }
  function cropStateNow(){
    return {crop: cloneCrop(st.adj.crop), rot: st.adj.rot, flip: st.adj.flip};
  }
  /* Entra na sessão de corte em tela cheia. `before` é o estado
     (corte/giro/espelho) de ANTES do toque que abriu a sessão —
     Cancelar e o voltar do Android restauram exatamente isso,
     sem tocar nas outras edições. */
  function enterCrop(before){
    if(!st.cropMode) st.cropSnapshot = before || cropStateNow();
    cancelCropAnim(false);
    st.cropMode = true;
    st.cropView = null;   /* encaixa a moldura na tela cheia */
    st.tool = 'none'; st.selected = null; syncToolButtons();
    hideOriginal();
    syncCropModeUI();
    renderPreview();
    var refitIdle = function(){
      if(st.cropMode && !st.gesture && !st.cropAnim){
        fitCropView(); layoutCropFrame();
      }
    };
    if(typeof requestAnimationFrame === 'function')
      requestAnimationFrame(refitIdle);
    setTimeout(refitIdle, 60);
  }
  function exitCrop(apply){
    if(!st.cropMode) return;
    /* Pronto no meio da animação de formato: vale o destino, não o
       meio do caminho. Cancelar restaura o snapshot de qualquer jeito. */
    cancelCropAnim(!!apply);
    if(!apply && st.cropSnapshot){
      st.adj.crop = cloneCrop(st.cropSnapshot.crop);
      st.adj.rot = st.cropSnapshot.rot;
      st.adj.flip = st.cropSnapshot.flip;
    }
    st.cropSnapshot = null;
    st.cropMode = false;
    st.gesture = null;
    st.pointers = {};
    clearCropViewStyles();
    syncCropModeUI();
    renderPreview();
  }
  st.exitCrop = exitCrop;
  function setCropMode(on){
    if(on) enterCrop();
    else exitCrop(true);
  }
  function syncPresetButtons(){
    Object.keys(st.presetBtns).forEach(function(k){
      st.presetBtns[k].classList.toggle('active', st.adj.preset === k);
    });
  }
  function syncCropButtons(){
    [st.cropBtns, st.fsCropBtns].forEach(function(set){
      Object.keys(set).forEach(function(id){
        var active = (!st.adj.crop && id === 'original') ||
          (!!st.adj.crop && st.adj.crop.id === id);
        set[id].classList.toggle('active', !!active);
      });
    });
  }
  function syncSliders(){
    [['bri', st.sliderBri, st.valBri], ['con', st.sliderCon, st.valCon], ['sat', st.sliderSat, st.valSat]]
    .forEach(function(m){
      if(m[1]) m[1].value = String(st.adj[m[0]]);
      if(m[2]) m[2].textContent = st.adj[m[0]] + '%';
    });
  }
  function syncFine(){
    FINE_FIELDS.forEach(function(f){
      if(st.fineInputs[f.k]) st.fineInputs[f.k].value = String(st.adj.fine[f.k]);
      if(st.fineVals[f.k]) st.fineVals[f.k].textContent = String(st.adj.fine[f.k]);
    });
  }
  function syncStraighten(){
    var input = q('[data-k=straighten]');
    if(input){
      input.value = String(st.adj.straighten);
      var span = input.parentNode.querySelector('span');
      if(span) span.textContent = st.adj.straighten + '°';
    }
  }
  function syncFrameButtons(){
    Object.keys(st.frameBtns).forEach(function(id){
      st.frameBtns[id].classList.toggle('active', (st.adj.frame || '') === id);
    });
  }
  function syncToolButtons(){
    Object.keys(st.toolBtns).forEach(function(id){
      st.toolBtns[id].classList.toggle('active', st.tool === id);
    });
  }
  function syncSizeSlider(){
    var input = q('[data-k=item-size]');
    var it = selectedItem();
    if(input && it){
      input.value = String(Math.round(it.size * 1000) / 10);
      var span = input.parentNode.querySelector('span');
      if(span) span.textContent = Math.round(it.size * 100) + '%';
    }
  }
  function syncAll(){
    syncPresetButtons(); syncCropButtons(); syncSliders();
    syncFine(); syncStraighten(); syncFrameButtons(); syncToolButtons();
    syncCropModeUI();
  }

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

  /* sliders brilho/contraste/saturação */
  overlay.querySelectorAll('.lum-ed-sliders input[data-k=bri], .lum-ed-sliders input[data-k=con], .lum-ed-sliders input[data-k=sat]')
  .forEach(function(input){
    var k = input.dataset.k;
    var span = input.parentNode.querySelector('span');
    if(k === 'bri'){ st.sliderBri = input; st.valBri = span; }
    if(k === 'con'){ st.sliderCon = input; st.valCon = span; }
    if(k === 'sat'){ st.sliderSat = input; st.valSat = span; }
    input.addEventListener('input', function(){
      st.adj[k] = Number(input.value) || 100;
      if(span) span.textContent = input.value + '%';
      scheduleRender();
    });
  });

  /* ajustes finos (gerados): slider + reset individual por ajuste */
  var fineEl = overlay.querySelector('.lum-ed-fine');
  FINE_FIELDS.forEach(function(f){
    var label = document.createElement('label');
    label.innerHTML = f.label + ' <input type="range" min="' + f.min + '" max="' + f.max +
      '" value="0" data-fine="' + f.k + '"><span>0</span>' +
      '<button class="btn lum-ed-mini" type="button" aria-label="Resetar ' + f.label + '">↺</button>';
    var input = label.querySelector('input');
    var span = label.querySelector('span');
    st.fineInputs[f.k] = input;
    st.fineVals[f.k] = span;
    input.addEventListener('input', function(){
      st.adj.fine[f.k] = Number(input.value) || 0;
      span.textContent = input.value;
      scheduleRender();
    });
    label.querySelector('button').onclick = function(){
      st.adj.fine[f.k] = 0;
      input.value = '0'; span.textContent = '0';
      renderPreview();
    };
    fineEl.appendChild(label);
  });
  q('[data-act=fine-reset]').onclick = function(){
    st.adj.fine = defaultFine();
    syncFine(); renderPreview();
    safeToast('Ajustes finos resetados.');
  };

  /* endireitar */
  var straightenInput = q('[data-k=straighten]');
  straightenInput.addEventListener('input', function(){
    st.adj.straighten = Number(straightenInput.value) || 0;
    var span = straightenInput.parentNode.querySelector('span');
    if(span) span.textContent = st.adj.straighten + '°';
    st.showGrid = true;
    clearTimeout(st.gridTimer);
    st.gridTimer = setTimeout(function(){ st.showGrid = false; renderPreview(); }, 900);
    scheduleRender();
  });
  q('[data-act=straighten-reset]').onclick = function(){
    st.adj.straighten = 0; st.showGrid = false;
    syncStraighten(); renderPreview();
  };

  /* ferramentas de desenho */
  overlay.querySelectorAll('.lum-ed-tool').forEach(function(b){
    st.toolBtns[b.dataset.tool] = b;
    b.onclick = function(){
      if(st.cropMode) setCropMode(false);
      st.tool = (st.tool === b.dataset.tool) ? 'none' : b.dataset.tool;
      syncToolButtons();
      if(st.tool !== 'none'){
        safeToast(st.tool === 'pixel'
          ? 'Arraste sobre a região que quer esconder.'
          : 'Arraste na foto para desenhar.');
      }
    };
  });
  function buildSwatches(container, getColor, setColor){
    DRAW_COLORS.forEach(function(color){
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'lum-ed-swatch' + (getColor() === color ? ' active' : '');
      b.style.background = color;
      b.setAttribute('aria-label', 'Cor ' + color);
      b.onclick = function(){
        setColor(color);
        container.querySelectorAll('.lum-ed-swatch').forEach(function(s){
          s.classList.toggle('active', s === b);
        });
      };
      container.appendChild(b);
    });
  }
  buildSwatches(q('[data-sw=draw]'),
    function(){ return st.drawColor; },
    function(c){ st.drawColor = c; });
  buildSwatches(q('[data-sw=text]'),
    function(){ return st.textColor; },
    function(c){
      st.textColor = c;
      var it = selectedItem();
      if(it && st.selected.kind === 'text'){ it.color = c; renderPreview(); }
    });
  var thicknessInput = q('[data-k=thickness]');
  thicknessInput.addEventListener('input', function(){
    st.thickness = Number(thicknessInput.value) || 10;
    var span = thicknessInput.parentNode.querySelector('span');
    if(span) span.textContent = thicknessInput.value;
  });
  st.btnUndoStroke = q('[data-act=undo-stroke]');
  st.btnUndoStroke.onclick = function(){
    if(!st.adj.drawings.length){ safeToast('Nenhum traço para desfazer.'); return; }
    st.adj.drawings.pop();
    renderPreview();
  };
  q('[data-act=clear-strokes]').onclick = function(){
    if(!st.adj.drawings.length){ safeToast('Nenhum desenho na foto.'); return; }
    st.adj.drawings = [];
    renderPreview();
    safeToast('Desenhos removidos.');
  };

  /* adesivos */
  var emojiGrid = overlay.querySelector('.lum-ed-emoji-grid');
  EMOJIS.forEach(function(emoji){
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'lum-ed-emoji';
    b.textContent = emoji;
    b.setAttribute('aria-label', 'Adesivo ' + emoji);
    b.onclick = function(){
      var n = st.adj.stickers.length;
      var sticker = {
        id: nextItemId++, emoji: emoji,
        x: clamp(0.5 + (n % 5 - 2) * 0.04, 0.05, 0.95),
        y: clamp(0.5 + (n % 3 - 1) * 0.05, 0.05, 0.95),
        size: 0.16
      };
      st.adj.stickers.push(sticker);
      st.selected = {kind: 'sticker', id: sticker.id};
      syncSizeSlider(); renderPreview();
      safeToast('Arraste o adesivo para posicionar; pinça ou slider muda o tamanho.');
    };
    emojiGrid.appendChild(b);
  });

  /* texto: fonte/cor/contorno/tamanho do selecionado */
  var fontSelect = overlay.querySelector('.lum-ed-font');
  TEXT_FONTS.forEach(function(f){
    var opt = document.createElement('option');
    opt.value = f.id; opt.textContent = f.label;
    fontSelect.appendChild(opt);
  });
  fontSelect.onchange = function(){
    st.textFont = fontSelect.value;
    var it = selectedItem();
    if(it && st.selected.kind === 'text'){ it.font = st.textFont; renderPreview(); }
  };
  var outlineCheck = q('[data-k=outline]');
  outlineCheck.addEventListener('change', function(){
    st.textOutline = !!outlineCheck.checked;
    var it = selectedItem();
    if(it && st.selected.kind === 'text'){ it.outline = st.textOutline; renderPreview(); }
  });
  var outlineColorBtn = q('[data-act=outline-color]');
  outlineColorBtn.onclick = function(){
    st.textOutlineColor = st.textOutlineColor === '#000000' ? '#FFFFFF' : '#000000';
    outlineColorBtn.textContent = 'Contorno: ' + (st.textOutlineColor === '#000000' ? 'preto' : 'branco');
    var it = selectedItem();
    if(it && st.selected.kind === 'text'){ it.outlineColor = st.textOutlineColor; renderPreview(); }
  };
  var sizeInput = q('[data-k=item-size]');
  sizeInput.addEventListener('input', function(){
    var span = sizeInput.parentNode.querySelector('span');
    if(span) span.textContent = Math.round(Number(sizeInput.value)) + '%';
    var it = selectedItem();
    if(it){ it.size = clamp(Number(sizeInput.value) / 100, 0.02, 0.6); scheduleRender(); }
  });
  q('[data-act=delete-item]').onclick = function(){
    var it = selectedItem();
    if(!it){ safeToast('Toque num adesivo ou texto na foto para selecionar.'); return; }
    var pool = st.selected.kind === 'text' ? st.adj.texts : st.adj.stickers;
    var idx = pool.indexOf(it);
    if(idx >= 0) pool.splice(idx, 1);
    st.selected = null;
    renderPreview();
    safeToast('Item excluído.');
  };

  /* formato status */
  overlay.querySelectorAll('.lum-ed-frame').forEach(function(b){
    st.frameBtns[b.dataset.frame] = b;
    b.onclick = function(){
      st.adj.frame = b.dataset.frame || null;
      syncFrameButtons(); renderPreview();
      if(st.adj.frame) safeToast('Formato ' + st.adj.frame + ' com fundo desfocado, sem cortar a foto.');
    };
  });

  /* corte: botão em destaque + formatos, no topo do editor;
     tocar abre a sessão de corte em TELA CHEIA (2.7.2) */
  function applyCropFormat(c){
    if(c.id === 'original'){
      cancelCropAnim(false);
      st.adj.crop = null;
      clearCropViewStyles();
      return;
    }
    if(st.adj.crop){
      /* Mantém o enquadramento: mesmo centro e mesma largura (a foto
         não dá zoom), só a moldura muda de proporção — com animação
         curta na tela cheia, sem salto. Livre mantém o retângulo. */
      var disp = cropDispSizeNow();
      var rectD = refitCropRatioDisplay(cropRectDNow(), disp.w, disp.h, c.ratio);
      st.adj.crop.id = c.id;
      st.adj.crop.ratio = c.ratio;
      if(st.cropMode) animateCropTo(rectD);
      else setCropFromDisplay(rectD);
      return;
    }
    st.adj.crop = makeCrop(st.work.width, st.work.height, c.id, c.ratio, st.adj.rot);
    st.cropView = null;
  }
  st.btnCropToggle = q('[data-act=crop-toggle]');
  st.btnCropToggle.onclick = function(){
    var before = cropStateNow();
    if(!st.adj.crop)
      st.adj.crop = makeCrop(st.work.width, st.work.height, 'livre', 0, st.adj.rot);
    enterCrop(before);
  };
  var cropsEl = overlay.querySelector('.lum-ed-crops');
  var fsChipsEl = overlay.querySelector('.lum-ed-cropbar-chips');
  CROP_RATIOS.forEach(function(c){
    var b = document.createElement('button');
    b.className = 'btn lum-ed-crop' + (c.id === 'original' ? ' active' : '');
    b.type = 'button';
    b.textContent = c.label;
    b.dataset.cropId = c.id;
    b.onclick = function(){
      if(c.id === 'original'){
        st.adj.crop = null;
        syncCropModeUI(); renderPreview();
        safeToast('Corte removido: foto inteira.');
        return;
      }
      var before = cropStateNow();
      applyCropFormat(c);
      enterCrop(before);
    };
    cropsEl.appendChild(b);
    st.cropBtns[c.id] = b;
    /* mesmo formato na barrinha da tela cheia: troca sem sair */
    var fb = document.createElement('button');
    fb.className = 'btn lum-ed-crop lum-ed-fs-chip' + (c.id === 'original' ? ' active' : '');
    fb.type = 'button';
    fb.textContent = c.label;
    fb.dataset.cropId = c.id;
    fb.onclick = function(){
      applyCropFormat(c);
      syncCropButtons();
      renderPreview();
      if(typeof requestAnimationFrame === 'function')
        requestAnimationFrame(layoutCropFrame);
    };
    fsChipsEl.appendChild(fb);
    st.fsCropBtns[c.id] = fb;
  });
  q('[data-act=crop-cancel]').onclick = function(){ exitCrop(false); };
  q('[data-act=crop-done]').onclick = function(){
    exitCrop(true);
    safeToast(st.adj.crop ? 'Corte aplicado. Salvar grava a cópia.'
                          : 'Foto inteira, sem corte.');
  };

  /* ações principais */
  st.btnUndo = q('[data-act=undo]');
  st.btnApply = q('[data-act=apply]');
  st.btnSave = q('[data-act=save]');
  q('[data-act=enhance]').onclick = function(){
    st.adj.preset = 'vivo'; st.adj.bri = 106; st.adj.con = 112; st.adj.sat = 118;
    syncPresetButtons(); syncSliders(); renderPreview();
    safeToast('Foto melhorada. Toque em Salvar para guardar a cópia.');
  };
  q('[data-act=text]').onclick = function(){
    var it = selectedItem();
    var editing = (it && st.selected.kind === 'text') ? it : null;
    var str = null;
    try{
      str = window.prompt(editing ? 'Editar texto (vazio exclui):' : 'Texto para colocar na foto:',
                          editing ? editing.str : '');
    }catch(e){}
    if(str === null) return;
    str = String(str).trim().slice(0, 60);
    if(editing){
      if(!str){
        st.adj.texts.splice(st.adj.texts.indexOf(editing), 1);
        st.selected = null;
      } else editing.str = str;
    } else {
      if(!str) return;
      var t = {
        id: nextItemId++, str: str, x: 0.5, y: 0.85, size: 0.065,
        color: st.textColor, font: st.textFont,
        outline: st.textOutline, outlineColor: st.textOutlineColor
      };
      st.adj.texts.push(t);
      st.selected = {kind: 'text', id: t.id};
      syncSizeSlider();
      safeToast('Arraste o texto na foto para posicionar.');
    }
    renderPreview();
  };
  function doRotate(){
    cancelCropAnim(false);
    st.cropView = null;   /* proporção na tela muda: reencaixa */
    st.adj.rot = (st.adj.rot + 90) % 360;
    /* a proporção travada vale para o resultado: refaz a moldura
       mantendo o centro, senão 9:16 viraria 16:9 ao girar */
    if(st.adj.crop && st.adj.crop.ratio){
      var center = {x: st.adj.crop.x + st.adj.crop.w / 2,
                    y: st.adj.crop.y + st.adj.crop.h / 2};
      st.adj.crop = makeCrop(st.work.width, st.work.height,
                             st.adj.crop.id, st.adj.crop.ratio, st.adj.rot, center);
    }
    renderPreview();
    if(st.cropMode && typeof requestAnimationFrame === 'function')
      requestAnimationFrame(layoutCropFrame);
  }
  function doFlip(){
    cancelCropAnim(false);
    st.cropView = null;   /* moldura espelha junto com a foto */
    st.adj.flip = !st.adj.flip;
    renderPreview();
    if(st.cropMode && typeof requestAnimationFrame === 'function')
      requestAnimationFrame(layoutCropFrame);
  }
  q('[data-act=rotate]').onclick = doRotate;
  q('[data-act=crop-rotate]').onclick = doRotate;
  q('[data-act=flip]').onclick = doFlip;
  q('[data-act=crop-flip]').onclick = doFlip;
  st.btnUndo.onclick = function(){ doUndo(); };
  q('[data-act=reset]').onclick = function(){ doReset(); };
  st.btnApply.onclick = function(){ doApply(); };
  q('[data-act=cancel]').onclick = function(){ closeEditor(); };
  overlay.querySelector('.lum-ed-x').onclick = function(){ closeEditor(); };
  st.btnSave.onclick = function(){ doSave(); };

  function doApply(){
    var prev = canvasToDataURL(st.work);
    if(prev) { st.undo.push(prev); if(st.undo.length > MAX_UNDO) st.undo.shift(); }
    var baked = document.createElement('canvas');
    if(!renderToCanvas(st.work, st.adj, baked, 0)){
      safeToast('Não foi possível aplicar as edições.');
      return;
    }
    st.work = baked;
    st.cropMode = false; st.cropSnapshot = null;
    st.adj = defaultAdj();
    st.selected = null; st.currentStroke = null;
    syncAll(); renderPreview();
    safeToast('Edições aplicadas. Salvar grava a cópia na galeria.');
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
      st.cropMode = false; st.cropSnapshot = null;
      st.adj = defaultAdj();
      st.selected = null; st.currentStroke = null;
      syncAll(); renderPreview();
    }).catch(function(e){
      console.warn('LuminaEditor: Desfazer falhou', e);
      safeToast('Não foi possível desfazer.');
    });
  }
  function doReset(){
    st.work = copyCanvas(st.orig);
    st.undo = [];
    st.cropMode = false; st.cropSnapshot = null;
    st.adj = defaultAdj();
    st.selected = null; st.currentStroke = null;
    syncAll(); renderPreview();
  }

  /* ---------- coordenadas / gestos ---------- */
  /* Converte um ponto da tela para coordenadas relativas (0..1) do quadro
     base, descontando as bordas do formato status quando ativo. */
  function canvasPoint(e){
    var rect = st.canvas.getBoundingClientRect();
    if(!rect.width || !rect.height) return null;
    var base = baseOutputSize(st.work.width, st.work.height, st.adj);
    var geo = st.adj.frame ? statusFrameGeometry(base.w, base.h, FRAME_RATIOS[st.adj.frame])
                           : {outW: base.w, outH: base.h, fg: {x: 0, y: 0, w: base.w, h: base.h}};
    var fx = (e.clientX - rect.left) / rect.width * geo.outW;
    var fy = (e.clientY - rect.top) / rect.height * geo.outH;
    return {
      x: (fx - geo.fg.x) / geo.fg.w,
      y: (fy - geo.fg.y) / geo.fg.h,
      rect: rect,
      fgDisplayW: rect.width * geo.fg.w / geo.outW
    };
  }
  function hitItem(e){
    var p = canvasPoint(e);
    if(!p) return null;
    var base = baseOutputSize(st.work.width, st.work.height, st.adj);
    var aspect = base.h / Math.max(1, base.w);
    var pools = [{kind: 'text', items: st.adj.texts}, {kind: 'sticker', items: st.adj.stickers}];
    for(var i = 0; i < pools.length; i++){
      var items = pools[i].items;
      for(var j = items.length - 1; j >= 0; j--){
        var it = items[j];
        var dx = (p.x - it.x) * p.fgDisplayW;
        var dy = (p.y - it.y) * p.fgDisplayW * aspect;
        var radius = Math.max(26, it.size * p.fgDisplayW / 2);
        if(pools[i].kind === 'text')
          radius = Math.max(radius, String(it.str || '').length * it.size * p.fgDisplayW * 0.34);
        if(Math.sqrt(dx * dx + dy * dy) <= radius)
          return {kind: pools[i].kind, item: it, point: p};
      }
    }
    return null;
  }
  /* Antes/depois (2.6.0): segurar mostra a ORIGINAL de verdade. Não
     dispara desenhando, arrastando item/corte nem em pinça. */
  function showOriginal(){
    if(st.showingOriginal) return;
    st.showingOriginal = true;
    var badge = overlay.querySelector('.lum-ed-orig-badge');
    if(badge) badge.hidden = false;
    renderToCanvas(st.orig, defaultAdj(), st.canvas, MAX_PREVIEW_DIM);
  }
  function hideOriginal(){
    clearTimeout(st.holdTimer); st.holdTimer = null;
    if(!st.showingOriginal) return;
    st.showingOriginal = false;
    var badge = overlay.querySelector('.lum-ed-orig-badge');
    if(badge) badge.hidden = true;
    renderPreview();
  }
  function pointerCount(){ return Object.keys(st.pointers).length; }

  function displayPoint(e){
    var rect = st.canvas.getBoundingClientRect();
    if(!rect.width || !rect.height) return null;
    return {x: (e.clientX - rect.left) / rect.width,
            y: (e.clientY - rect.top) / rect.height};
  }
  /* Qual alça o dedo pegou: o elemento tocado manda; senão, proximidade
     (canto até 32px, meio da borda até 30px) — alvo generoso p/ dedo. */
  function hitCropHandle(e){
    var ds = e.target && e.target.dataset ? e.target.dataset : null;
    if(ds && ds.corner) return {kind: 'corner', corner: ds.corner};
    if(ds && ds.edge) return {kind: 'edge', edge: ds.edge};
    if(!st.cropView) return null;
    var sRect = st.stage.getBoundingClientRect();
    var px = e.clientX - sRect.left, py = e.clientY - sRect.top;
    var f = st.cropView.frame;
    var corners = [
      {corner: 'nw', x: f.l, y: f.t}, {corner: 'ne', x: f.l + f.w, y: f.t},
      {corner: 'sw', x: f.l, y: f.t + f.h}, {corner: 'se', x: f.l + f.w, y: f.t + f.h}
    ];
    var i, best = null, bestDist = 32;
    for(i = 0; i < corners.length; i++){
      var dc = Math.hypot(px - corners[i].x, py - corners[i].y);
      if(dc <= bestDist){ bestDist = dc; best = {kind: 'corner', corner: corners[i].corner}; }
    }
    if(best) return best;
    var edges = [
      {edge: 'n', x: f.l + f.w / 2, y: f.t}, {edge: 's', x: f.l + f.w / 2, y: f.t + f.h},
      {edge: 'w', x: f.l, y: f.t + f.h / 2}, {edge: 'e', x: f.l + f.w, y: f.t + f.h / 2}
    ];
    bestDist = 30;
    for(i = 0; i < edges.length; i++){
      var de = Math.hypot(px - edges[i].x, py - edges[i].y);
      if(de <= bestDist){ bestDist = de; best = {kind: 'edge', edge: edges[i].edge}; }
    }
    return best;
  }
  function cropGestureActive(on){
    if(st.cropFrame) st.cropFrame.classList.toggle('lum-ed-crop-active', !!on);
  }
  /* Segundo dedo durante qualquer gesto de corte vira pinça, a partir
     do estado atual (sem salto): moldura congela onde está e a foto
     amplia/reduz por baixo, em torno do centro da pinça. */
  function startCropPinch(){
    var ids = Object.keys(st.pointers);
    var p1 = st.pointers[ids[0]], p2 = st.pointers[ids[1]];
    var center = {x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2};
    var photoCenter = displayPoint({clientX: center.x, clientY: center.y}) ||
                      {x: 0.5, y: 0.5};
    st.gesture = {
      mode: 'crop-pinch',
      startRectD: cropRectDNow(),
      dist0: Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
      center0: center,
      photoCenter: {x: clamp(photoCenter.x, 0, 1), y: clamp(photoCenter.y, 0, 1)},
      frame: {l: st.cropView.frame.l, t: st.cropView.frame.t,
              w: st.cropView.frame.w, h: st.cropView.frame.h}
    };
  }

  st.stage.addEventListener('pointerdown', function(e){
    if(st.cropMode && st.adj.crop){
      if(pointerCount() >= 2) return; /* terceiro dedo é ignorado */
      if(!st.cropView){ fitCropView(); layoutCropFrame(); }
      if(!st.cropView) return;
      e.preventDefault();
      hideOriginal();
      cancelCropAnim(false); /* congela onde está, sem salto */
      st.pointers[e.pointerId] = {x: e.clientX, y: e.clientY};
      try{ st.stage.setPointerCapture(e.pointerId); }catch(err){}
      cropGestureActive(true);
      if(pointerCount() === 2){ startCropPinch(); return; }
      /* Um dedo: alça (canto/borda) redimensiona a moldura sobre a
         foto parada; qualquer outro lugar — dentro ou fora da
         moldura — arrasta a FOTO por baixo dela. */
      var hit = hitCropHandle(e);
      if(hit && hit.kind === 'corner'){
        var dp = displayPoint(e) || {x: 0.5, y: 0.5};
        var srcP = cropPointFromDisplay(dp, st.adj.rot, st.adj.flip);
        /* âncora = canto oposto ao arrastado, na origem */
        var c = st.adj.crop;
        var corners = [
          {x: c.x, y: c.y}, {x: c.x + c.w, y: c.y},
          {x: c.x, y: c.y + c.h}, {x: c.x + c.w, y: c.y + c.h}
        ];
        var anchor = corners[0], best = -1;
        corners.forEach(function(pt){
          var dist = Math.abs(pt.x - srcP.x) + Math.abs(pt.y - srcP.y);
          if(dist > best){ best = dist; anchor = pt; }
        });
        st.gesture = {mode: 'crop-resize', id: e.pointerId, anchor: anchor};
      } else if(hit && hit.kind === 'edge'){
        st.gesture = {mode: 'crop-edge', id: e.pointerId, edge: hit.edge,
                      startRectD: cropRectDNow()};
      } else {
        st.gesture = {mode: 'crop-pan', id: e.pointerId,
                      startRectD: cropRectDNow(),
                      startX: e.clientX, startY: e.clientY,
                      scaleX: st.cropView.scaleX, scaleY: st.cropView.scaleY};
      }
      return;
    }
    if(e.target !== st.canvas) return;
    st.pointers[e.pointerId] = {x: e.clientX, y: e.clientY};
    try{ st.stage.setPointerCapture(e.pointerId); }catch(err){}
    if(pointerCount() === 2){
      /* Pinça: redimensiona o adesivo/texto selecionado. */
      hideOriginal();
      st.currentStroke = null;
      var it = selectedItem();
      var ids = Object.keys(st.pointers);
      var p1 = st.pointers[ids[0]], p2 = st.pointers[ids[1]];
      st.gesture = {
        mode: it ? 'pinch' : 'none',
        dist0: Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
        size0: it ? it.size : 0
      };
      renderPreview();
      return;
    }
    if(pointerCount() > 2) return;
    var p = canvasPoint(e);
    if(!p) return;
    if(st.tool !== 'none'){
      e.preventDefault();
      var start = {x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1)};
      st.currentStroke = {
        tool: st.tool, color: st.drawColor,
        widthFrac: st.thickness / Math.max(1, p.fgDisplayW),
        blockFrac: Math.max(st.thickness, 20) / Math.max(1, p.fgDisplayW),
        points: st.tool === 'pen' ? [start] : [start, {x: start.x, y: start.y}]
      };
      st.gesture = {mode: 'draw', id: e.pointerId};
      scheduleRender();
      return;
    }
    var hit = hitItem(e);
    if(hit){
      st.selected = {kind: hit.kind, id: hit.item.id};
      syncSizeSlider();
      if(hit.kind === 'text'){
        st.textColor = hit.item.color || st.textColor;
        st.textFont = hit.item.font || st.textFont;
        fontSelect.value = st.textFont;
        st.textOutline = hit.item.outline !== false;
        outlineCheck.checked = st.textOutline;
      }
      st.gesture = {
        mode: 'move-item', id: e.pointerId,
        offX: p.x - hit.item.x, offY: p.y - hit.item.y
      };
      renderPreview();
      return;
    }
    if(st.selected){ st.selected = null; renderPreview(); }
    st.gesture = {
      mode: 'none', id: e.pointerId,
      lastX: e.clientX, lastY: e.clientY, downX: e.clientX, downY: e.clientY
    };
    clearTimeout(st.holdTimer);
    st.holdTimer = setTimeout(showOriginal, 260);
  });

  st.stage.addEventListener('pointermove', function(e){
    if(st.pointers[e.pointerId]) st.pointers[e.pointerId] = {x: e.clientX, y: e.clientY};
    var g = st.gesture;
    if(!g) return;
    if(g.mode === 'pinch'){
      var it = selectedItem();
      var ids = Object.keys(st.pointers);
      if(it && ids.length >= 2){
        var p1 = st.pointers[ids[0]], p2 = st.pointers[ids[1]];
        var dist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
        it.size = clamp(g.size0 * dist / g.dist0, 0.02, 0.6);
        syncSizeSlider();
        scheduleRender();
      }
      return;
    }
    if(g.mode === 'crop-pinch' && st.adj.crop){
      var cids = Object.keys(st.pointers);
      if(cids.length < 2) return;
      e.preventDefault();
      var cp1 = st.pointers[cids[0]], cp2 = st.pointers[cids[1]];
      var dist = Math.max(1, Math.hypot(cp2.x - cp1.x, cp2.y - cp1.y));
      var center = {x: (cp1.x + cp2.x) / 2, y: (cp1.y + cp2.y) / 2};
      var disp = cropDispSizeNow();
      /* zoom em torno do ponto da foto sob os dedos + arrasto do
         centro da pinça (a foto acompanha os dois dedos) */
      var rectD = zoomCropDisplay(g.startRectD, g.photoCenter,
                                  dist / g.dist0, disp.w, disp.h);
      rectD = panCropDisplay(rectD,
        (center.x - g.center0.x) / (g.frame.w / rectD.w),
        (center.y - g.center0.y) / (g.frame.h / rectD.h));
      setCropFromDisplay(rectD);
      st.cropView = cropViewFromFrame(g.frame, rectD);
      layoutCropFrame();
      return;
    }
    if(e.pointerId !== g.id) return;
    if((g.mode === 'crop-resize' || g.mode === 'crop-edge' ||
        g.mode === 'crop-pan') && st.adj.crop && st.cropView){
      e.preventDefault();
      if(g.mode === 'crop-pan'){
        /* dedo puxa a foto: retângulo anda ao contrário (panCropDisplay),
           moldura parada na tela */
        var panRectD = panCropDisplay(g.startRectD,
          (e.clientX - g.startX) / g.scaleX,
          (e.clientY - g.startY) / g.scaleY);
        setCropFromDisplay(panRectD);
        st.cropView = cropViewFromFrame(st.cropView.frame, panRectD);
      } else if(g.mode === 'crop-edge'){
        var edp = displayPoint(e);
        if(!edp) return;
        var edisp = cropDispSizeNow();
        var edgeRectD = resizeCropEdgeDisplay(g.startRectD, g.edge,
          {x: clamp(edp.x, 0, 1), y: clamp(edp.y, 0, 1)},
          edisp.w, edisp.h, st.adj.crop.ratio);
        setCropFromDisplay(edgeRectD);
        /* foto parada: moldura acompanha o dedo */
        st.cropView = cropViewFromTransform(st.cropView, edgeRectD);
      } else {
        var dp2 = displayPoint(e);
        if(!dp2) return;
        var srcP2 = cropPointFromDisplay(
          {x: clamp(dp2.x, 0, 1), y: clamp(dp2.y, 0, 1)}, st.adj.rot, st.adj.flip);
        var next = resizeCropRect(g.anchor, srcP2, st.work.width, st.work.height,
                                  st.adj.crop.ratio, st.adj.rot);
        st.adj.crop.x = next.x; st.adj.crop.y = next.y;
        st.adj.crop.w = next.w; st.adj.crop.h = next.h;
        st.cropView = cropViewFromTransform(st.cropView, cropRectDNow());
      }
      layoutCropFrame();
      return;
    }
    if(g.mode === 'draw' && st.currentStroke){
      var p = canvasPoint(e);
      if(!p) return;
      var pt = {x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1)};
      if(st.currentStroke.tool === 'pen'){
        var last = st.currentStroke.points[st.currentStroke.points.length - 1];
        if(Math.abs(pt.x - last.x) + Math.abs(pt.y - last.y) > 0.002)
          st.currentStroke.points.push(pt);
      } else {
        st.currentStroke.points[1] = pt;
      }
      scheduleRender();
      return;
    }
    if(g.mode === 'move-item'){
      var item = selectedItem();
      var mp = canvasPoint(e);
      if(item && mp){
        item.x = clamp(mp.x - g.offX, 0, 1);
        item.y = clamp(mp.y - g.offY, 0, 1);
        scheduleRender();
      }
      return;
    }
    /* segurar p/ original cancela se arrastar */
    if(g.downX != null && Math.abs(e.clientX - g.downX) + Math.abs(e.clientY - g.downY) > 12)
      hideOriginal();
  });

  function endPointer(e){
    delete st.pointers[e.pointerId];
    var g = st.gesture;
    if(g && g.mode.indexOf('crop-') === 0){
      if(g.mode === 'crop-pinch' && pointerCount() === 1 && st.cropView){
        /* levantou um dedo da pinça: o que ficou continua arrastando
           a foto a partir de onde está, sem salto */
        var restId = Object.keys(st.pointers)[0];
        var rest = st.pointers[restId];
        st.gesture = {mode: 'crop-pan', id: isNaN(Number(restId)) ? restId : Number(restId),
                      startRectD: cropRectDNow(),
                      startX: rest.x, startY: rest.y,
                      scaleX: st.cropView.scaleX, scaleY: st.cropView.scaleY};
      } else if(pointerCount() === 0){
        st.gesture = null;
        cropGestureActive(false);
        settleCropView();
      }
      hideOriginal();
      return;
    }
    if(g && g.mode === 'draw' && e.pointerId === g.id && st.currentStroke){
      var s = st.currentStroke;
      st.currentStroke = null;
      var keep = s.tool === 'pen' ? s.points.length >= 1
        : (s.points.length >= 2 &&
           (Math.abs(s.points[1].x - s.points[0].x) > 0.005 ||
            Math.abs(s.points[1].y - s.points[0].y) > 0.005));
      if(keep) st.adj.drawings.push(s);
      st.gesture = null;
      renderPreview();
    } else if(g && g.mode === 'pinch'){
      if(pointerCount() < 2) st.gesture = null;
    } else if(g && e.pointerId === g.id){
      st.gesture = null;
    }
    hideOriginal();
  }
  st.stage.addEventListener('pointerup', endPointer);
  st.stage.addEventListener('pointercancel', endPointer);
  st.canvas.addEventListener('contextmenu', function(e){ e.preventDefault(); });

  st.onKey = function(e){
    if(e.key !== 'Escape') return;
    if(st.cropMode) exitCrop(false);
    else closeEditor();
  };
  document.addEventListener('keydown', st.onKey, true);
  st.onResize = function(){
    if(st.cropMode && st.adj.crop && !st.gesture){
      cancelCropAnim(false);
      fitCropView();
    }
    layoutCropFrame();
  };
  try{ window.addEventListener('resize', st.onResize); }catch(e){}

  /* ---------- salvar (sempre cópia; original intacto) ---------- */
  function editedName(suffix){
    var name = (st.item && st.item.name) || 'foto.jpg';
    var base = String(name).replace(/\.[^.]+$/, '') || 'foto';
    return base + ' editada' + (suffix || '') + '.jpg';
  }
  function renderFinal(maxWidth){
    var out = document.createElement('canvas');
    if(!renderToCanvas(st.work, st.adj, out, 0, {maxWidth: maxWidth || 0})) return null;
    return out;
  }
  function doSave(){
    if(st.saving) return;
    if(st.cropMode) setCropMode(false);
    st.saving = true;
    if(st.btnSave){ st.btnSave.disabled = true; st.btnSave.textContent = 'Salvando…'; }
    function fail(msg){
      console.warn('LuminaEditor: salvar falhou', msg || '');
      safeToast('Não foi possível salvar a foto editada.');
      st.saving = false;
      if(st.btnSave){ st.btnSave.disabled = false; st.btnSave.textContent = 'Salvar'; }
    }
    var out;
    try{ out = renderFinal(0); }catch(e){ fail(e); return; }
    if(!out || !out.toBlob){ fail('sem canvas'); return; }
    out.toBlob(function(blob){
      if(!blob){ fail('sem blob'); return; }
      saveBlob(blob, editedName(''), {width: out.width, height: out.height})
        .then(function(){ closeEditor(); })
        .catch(fail);
    }, 'image/jpeg', SAVE_QUALITY);
  }
  function saveBlob(blob, name, dims){
    return blobToBase64(blob).then(function(base64){
      var plugin = getPlugin();
      if(plugin && typeof plugin.saveEditedImage === 'function'){
        return plugin.saveEditedImage({base64: base64, name: name})
          .then(function(){ afterSaved(); })
          .catch(function(e){
            console.warn('LuminaEditor: saveEditedImage nativo falhou, usando fallback importado.', e);
            return saveAsImported(blob, name, dims);
          });
      }
      console.warn('LuminaEditor: saveEditedImage nativo ausente, usando fallback importado.');
      return saveAsImported(blob, name, dims);
    });
  }
  function saveAsImported(blob, name, dims){
    var id = 'imp:' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    var rec = {
      id: id, name: name, type: 'image', mime: 'image/jpeg',
      size: blob.size || 0, date: Date.now(),
      width: (dims && dims.width) || st.work.width,
      height: (dims && dims.height) || st.work.height, duration: 0,
      album: 'Importados', source: 'imported', uri: '', path: '',
      blob: blob
    };
    var put = getIdbPut();
    var p;
    if(put){
      p = Promise.resolve().then(function(){ return put(rec); });
    } else {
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

  /* ---------- comprimir para enviar ---------- */
  var qualityInput = q('[data-k=quality]');
  qualityInput.addEventListener('input', function(){
    st.compress.quality = Number(qualityInput.value) || 80;
    st.compress.dirty = true;
    var span = qualityInput.parentNode.querySelector('span');
    if(span) span.textContent = qualityInput.value + '%';
  });
  overlay.querySelectorAll('.lum-ed-width').forEach(function(b){
    b.onclick = function(){
      st.compress.maxWidth = Number(b.dataset.width) || 0;
      st.compress.dirty = true;
      overlay.querySelectorAll('.lum-ed-width').forEach(function(x){
        x.classList.toggle('active', x === b);
      });
    };
  });
  function estimateLight(){
    if(st.compress.busy) return Promise.reject(new Error('ocupado'));
    st.compress.busy = true;
    var info = overlay.querySelector('.lum-ed-compress-info');
    if(info) info.textContent = 'Calculando tamanho…';
    var out;
    try{ out = renderFinal(st.compress.maxWidth); }
    catch(e){ st.compress.busy = false; return Promise.reject(e); }
    if(!out){ st.compress.busy = false; return Promise.reject(new Error('sem canvas')); }
    return estimateCompression(out, {quality: st.compress.quality / 100})
      .then(function(r){
        st.compress.busy = false;
        st.compress.blob = r.blob;
        st.compress.dims = {width: r.width, height: r.height};
        st.compress.dirty = false;
        if(info) info.textContent = 'Cópia leve: ≈ ' + formatBytes(r.size) + ' • ' +
          r.width + '×' + r.height + ' • qualidade ' + st.compress.quality + '%' +
          (st.compress.maxWidth ? ' • largura máx. ' + st.compress.maxWidth : '');
        return r;
      })
      .catch(function(e){
        st.compress.busy = false;
        if(info) info.textContent = 'Não foi possível estimar o tamanho.';
        throw e;
      });
  }
  function lightBlob(){
    if(st.compress.blob && !st.compress.dirty)
      return Promise.resolve({blob: st.compress.blob, dims: st.compress.dims});
    return estimateLight().then(function(r){
      if(!r.blob) throw new Error('sem blob');
      return {blob: r.blob, dims: st.compress.dims};
    });
  }
  q('[data-act=estimate]').onclick = function(){
    estimateLight().catch(function(e){
      console.warn('LuminaEditor: estimar falhou', e);
      safeToast('Não foi possível estimar o tamanho.');
    });
  };
  var btnSaveLight = q('[data-act=save-light]');
  btnSaveLight.onclick = function(){
    if(st.saving) return;
    btnSaveLight.disabled = true;
    btnSaveLight.textContent = 'Salvando…';
    lightBlob().then(function(r){
      return saveBlob(r.blob, editedName(' leve'), r.dims);
    }).then(function(){
      safeToast('Cópia leve salva na galeria.');
    }).catch(function(e){
      console.warn('LuminaEditor: salvar cópia leve falhou', e);
      safeToast('Não foi possível salvar a cópia leve.');
    }).then(function(){
      btnSaveLight.disabled = false;
      btnSaveLight.textContent = 'Salvar cópia leve';
    });
  };
  var btnShareLight = q('[data-act=share-light]');
  btnShareLight.onclick = function(){
    btnShareLight.disabled = true;
    btnShareLight.textContent = 'Preparando…';
    lightBlob().then(function(r){
      var name = editedName(' leve');
      var plugin = getPlugin();
      if(plugin && typeof plugin.shareMedia === 'function'){
        return blobToBase64(r.blob).then(function(base64){
          return plugin.shareMedia({items: [{name: name, mime: 'image/jpeg', base64: base64}]});
        });
      }
      if(navigator.share && typeof File === 'function'){
        var file = new File([r.blob], name, {type: 'image/jpeg'});
        if(!navigator.canShare || navigator.canShare({files: [file]}))
          return navigator.share({files: [file], title: 'Lumina Galeria'});
      }
      throw new Error('compartilhar indisponível');
    }).catch(function(e){
      if(e && e.name === 'AbortError') return; /* usuário cancelou */
      console.warn('LuminaEditor: compartilhar leve falhou', e);
      safeToast('Compartilhar indisponível aqui. Salve a cópia leve e envie pela galeria.');
    }).then(function(){
      btnShareLight.disabled = false;
      btnShareLight.textContent = 'Compartilhar leve';
    });
  };

  renderPreview();
}

/* ---------- globais, sem lançar erro na carga ---------- */
try{
  window.LuminaEditor = {
    openEditor: openEditor, closeEditor: closeEditor,
    /* voltar do Android: na tela de corte, cancela só a sessão de
       corte e volta ao editor (não fecha o editor nem perde edições) */
    handleBack: function(){
      if(session && session.cropMode && session.exitCrop){
        session.exitCrop(false);
        return true;
      }
      return false;
    },
    isCropping: function(){ return !!(session && session.cropMode); }
  };
}catch(e){
  try{ console.warn('LuminaEditor: não foi possível expor o global.', e); }catch(_){}
}
try{
  window.LuminaEditorPro = {
    version: '2.7.3',
    CROP_RATIOS: CROP_RATIOS,
    cropRect: cropRect,
    defaultCropRect: defaultCropRect,
    makeCrop: makeCrop,
    resizeCropRect: resizeCropRect,
    moveCropRect: moveCropRect,
    clampCropRect: clampCropRect,
    cropDisplayRect: cropDisplayRect,
    cropRectFromDisplay: cropRectFromDisplay,
    cropDisplaySize: cropDisplaySize,
    cropPointToDisplay: cropPointToDisplay,
    cropPointFromDisplay: cropPointFromDisplay,
    panCropDisplay: panCropDisplay,
    resizeCropEdgeDisplay: resizeCropEdgeDisplay,
    zoomCropDisplay: zoomCropDisplay,
    refitCropRatioDisplay: refitCropRatioDisplay,
    defaultFine: defaultFine,
    applyFineAdjustments: applyFineAdjustments,
    pixelateImageData: pixelateImageData,
    pixelateCanvas: pixelateCanvas,
    straightenInscribedRect: straightenInscribedRect,
    statusFrameGeometry: statusFrameGeometry,
    composeStatusFrame: composeStatusFrame,
    estimateCompression: estimateCompression,
    formatBytes: formatBytes,
    renderToCanvas: renderToCanvas,
    defaultAdj: defaultAdj
  };
}catch(e){
  try{ console.warn('LuminaEditorPro: não foi possível expor o global.', e); }catch(_){}
}
})();

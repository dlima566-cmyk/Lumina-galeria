/* Lumina Galeria 2.6.0 — colagem, GIF, papel de parede e
   compartilhar sem localização. Script clássico, sem CDN/rede.
   Expõe window.LuminaV260. Carregar DEPOIS de app.js.
   Originais nunca são alterados: colagem/GIF salvam arquivos novos e
   o compartilhar sem localização compartilha uma CÓPIA limpa. */
(function(){
'use strict';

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
function blobBytes(blob){
  if(blob && typeof blob.arrayBuffer === 'function')
    return blob.arrayBuffer().then(function(b){ return new Uint8Array(b); });
  return new Promise(function(res, rej){
    var r = new FileReader();
    r.onload = function(){ res(new Uint8Array(r.result)); };
    r.onerror = function(){ rej(r.error || new Error('leitura do arquivo')); };
    r.readAsArrayBuffer(blob);
  });
}
function toBase64(blob){
  return blobBytes(blob).then(function(bytes){
    var bin = '';
    for(var i = 0; i < bytes.length; i += 0x8000)
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  });
}
function escHtml(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){
    return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
  });
}
function fmtT(s){
  try{ if(typeof fmtDur === 'function') return fmtDur(s) || '0:00'; }catch(e){}
  s = Math.max(0, Math.round(s || 0));
  return Math.floor(s/60) + ':' + String(s%60).padStart(2,'0');
}
function refreshGallery(){
  try{ if(typeof ensurePermissionsAndScan === 'function') ensurePermissionsAndScan(); }catch(e){}
  try{ if(typeof render === 'function') render(); }catch(e){}
}

/* ---------- modal genérico ---------- */
function openModal(title){
  closeModal();
  var ov = document.createElement('div');
  ov.className = 'v260-modal'; ov.id = 'v260Modal';
  ov.setAttribute('role','dialog'); ov.setAttribute('aria-modal','true');
  ov.setAttribute('aria-label', title);
  ov.innerHTML = '<div class="v260-card"><div class="v260-head"><h3></h3>' +
    '<button class="v260-x" type="button" aria-label="Fechar">✕</button></div>' +
    '<div class="v260-body"></div></div>';
  ov.querySelector('h3').textContent = title;
  ov.querySelector('.v260-x').onclick = closeModal;
  ov.addEventListener('click', function(e){ if(e.target === ov) closeModal(); });
  document.body.appendChild(ov);
  return ov.querySelector('.v260-body');
}
function closeModal(){
  var ov = document.getElementById('v260Modal');
  if(ov) ov.remove();
}

/* ================================================================
   Compartilhar sem localização (item 10)
   Remove os segmentos de metadados do JPEG (APP1 = EXIF/GPS/XMP,
   APP13, COM) e os chunks de texto/EXIF do PNG, sem recodificar:
   a imagem continua idêntica, só sem os dados escondidos.
   ================================================================ */
function stripJpegMetadata(bytes){
  if(!bytes || bytes.length < 4 || bytes[0] !== 0xFF || bytes[1] !== 0xD8) return bytes;
  var out = [0xFF, 0xD8];
  var i = 2;
  while(i < bytes.length - 1){
    if(bytes[i] !== 0xFF){ // dados inesperados: copia o resto e sai
      for(; i < bytes.length; i++) out.push(bytes[i]);
      break;
    }
    var marker = bytes[i+1];
    if(marker === 0xDA){ // SOS: daqui em diante é a imagem comprimida
      for(; i < bytes.length; i++) out.push(bytes[i]);
      break;
    }
    if(marker === 0xD9){ out.push(0xFF, 0xD9); break; }
    if(marker >= 0xD0 && marker <= 0xD7){ out.push(0xFF, marker); i += 2; continue; }
    if(i + 3 >= bytes.length) break;
    var len = (bytes[i+2] << 8) | bytes[i+3];
    if(len < 2) break;
    var drop = (marker === 0xE1) || (marker === 0xED) || (marker === 0xFE); // APP1, APP13, COM
    if(!drop){
      for(var j = 0; j < len + 2 && i + j < bytes.length; j++) out.push(bytes[i+j]);
    }
    i += len + 2;
  }
  return new Uint8Array(out);
}
function stripPngMetadata(bytes){
  var sig = [0x89,0x50,0x4E,0x47,0x0D,0x0A,0x1A,0x0A];
  if(!bytes || bytes.length < 8) return bytes;
  for(var k = 0; k < 8; k++) if(bytes[k] !== sig[k]) return bytes;
  var dropTypes = {eXIf:1, tEXt:1, iTXt:1, zTXt:1, tIME:1};
  var out = Array.from(bytes.slice(0, 8));
  var i = 8;
  while(i + 8 <= bytes.length){
    var len = ((bytes[i]<<24) | (bytes[i+1]<<16) | (bytes[i+2]<<8) | bytes[i+3]) >>> 0;
    var type = String.fromCharCode(bytes[i+4], bytes[i+5], bytes[i+6], bytes[i+7]);
    var total = 12 + len;
    if(!dropTypes[type]){
      for(var j = 0; j < total && i + j < bytes.length; j++) out.push(bytes[i+j]);
    }
    i += total;
    if(type === 'IEND') break;
  }
  return new Uint8Array(out);
}
function stripImageMetadata(bytes, mime){
  if(mime === 'image/png') return stripPngMetadata(bytes);
  return stripJpegMetadata(bytes);
}
async function shareClean(item){
  if(!item) return;
  if(item.type !== 'image'){
    safeToast('Compartilhar sem localização é só para fotos.');
    return;
  }
  safeToast('Preparando cópia sem localização…');
  try{
    var src = await getSrc(item);
    if(!src) throw new Error('não foi possível abrir a foto');
    var blob = await fetch(src).then(function(r){ return r.blob(); });
    var buf = await blobBytes(blob);
    var mime = blob.type || item.mime || 'image/jpeg';
    var clean = stripImageMetadata(buf, mime);
    var cleanBlob = new Blob([clean], {type: mime});
    var name = 'sem-localizacao-' + (item.name || 'foto.jpg');
    var p = plugin();
    if(p && typeof p.shareMedia === 'function'){
      await p.shareMedia({items:[{name:name, mime:mime, base64: await toBase64(cleanBlob)}]});
      safeToast('Cópia sem localização compartilhada. O original não foi alterado.');
      return;
    }
    var file = new File([cleanBlob], name, {type:mime});
    if(navigator.canShare && navigator.canShare({files:[file]})){
      await navigator.share({files:[file], title:'Lumina Galeria'});
      safeToast('Cópia sem localização compartilhada. O original não foi alterado.');
      return;
    }
    var a = document.createElement('a');
    a.href = URL.createObjectURL(cleanBlob); a.download = name; a.click();
    safeToast('Cópia sem localização baixada. O original não foi alterado.');
  }catch(e){
    if(e && /abort|cancel/i.test(String(e.name || e.message || e))) return;
    safeToast('Não foi possível compartilhar sem localização: ' + (e && e.message ? e.message : e));
  }
}

/* ================================================================
   Papel de parede (item 9)
   ================================================================ */
async function setWallpaper(item, target){
  var p = plugin();
  if(!p || typeof p.setWallpaper !== 'function'){
    throw new Error('papel de parede só funciona no app Android');
  }
  var payload = {target: target || 'both'};
  if(item.source === 'mediastore' && item.uri){
    payload.uri = item.uri;
  } else {
    var src = await getSrc(item);
    if(!src) throw new Error('não foi possível abrir a foto');
    var blob = await fetch(src).then(function(r){ return r.blob(); });
    payload.base64 = await toBase64(blob);
  }
  return p.setWallpaper(payload);
}
function openWallpaper(item){
  if(!item) return;
  if(item.type !== 'image'){ safeToast('Papel de parede é só para fotos.'); return; }
  var body = openModal('🖼️ Papel de parede');
  body.innerHTML =
    '<p class="v260-sub">Onde você quer usar <strong>' + escHtml(item.name || 'esta foto') + '</strong>?</p>' +
    '<div class="v260-col">' +
    '<button class="btn v260-big" type="button" data-wp="home">🏠 Tela inicial</button>' +
    '<button class="btn v260-big" type="button" data-wp="lock">🔒 Tela de bloqueio</button>' +
    '<button class="btn primary v260-big" type="button" data-wp="both">✨ As duas telas</button>' +
    '</div><p class="v260-status" role="status"></p>';
  var status = body.querySelector('.v260-status');
  body.querySelectorAll('[data-wp]').forEach(function(b){
    b.onclick = async function(){
      body.querySelectorAll('[data-wp]').forEach(function(x){ x.disabled = true; });
      status.textContent = 'Aplicando papel de parede…';
      try{
        await setWallpaper(item, b.dataset.wp);
        closeModal();
        safeToast('Papel de parede aplicado! 🖼️');
      }catch(e){
        body.querySelectorAll('[data-wp]').forEach(function(x){ x.disabled = false; });
        status.textContent = 'Não foi possível aplicar: ' + (e && e.message ? e.message : e);
      }
    };
  });
}

/* ================================================================
   GIF de vídeo curto (item 7) — encoder GIF89a próprio, sem rede.
   Paleta fixa 3-3-2 (256 cores) + LZW. Máx. 480px, 10fps, até 6s:
   leve para o moto g56 e aceito pelo WhatsApp.
   ================================================================ */
function quantizeFrame(rgba, w, h){
  var idx = new Uint8Array(w * h);
  for(var i = 0, j = 0; j < idx.length; i += 4, j++){
    idx[j] = ((rgba[i] >> 5) << 5) | ((rgba[i+1] >> 5) << 2) | (rgba[i+2] >> 6);
  }
  return idx;
}
function gifPalette(){
  var pal = [];
  for(var i = 0; i < 256; i++){
    var r = (i >> 5) & 7, g = (i >> 2) & 7, b = i & 3;
    pal.push((r << 5) | (r << 2) | (r >> 1), (g << 5) | (g << 2) | (g >> 1), (b << 6) | (b << 4) | (b << 2) | b);
  }
  return pal;
}
function lzwEncode(indices){
  var CLEAR = 256, EOI = 257;
  var out = [];
  var bitBuffer = 0, bitCount = 0, codeSize = 9, nextCode = 258;
  var dict = new Map();
  function emit(code){
    bitBuffer |= code << bitCount;
    bitCount += codeSize;
    while(bitCount >= 8){
      out.push(bitBuffer & 0xFF);
      bitBuffer >>= 8; bitCount -= 8;
    }
  }
  emit(CLEAR);
  var prefix = indices[0];
  for(var i = 1; i < indices.length; i++){
    var k = indices[i];
    var key = (prefix << 8) | k;
    if(dict.has(key)){
      prefix = dict.get(key);
    } else {
      emit(prefix);
      if(nextCode < 4096){
        dict.set(key, nextCode++);
        if(nextCode > (1 << codeSize) && codeSize < 12) codeSize++;
      } else {
        emit(CLEAR);
        dict.clear(); nextCode = 258; codeSize = 9;
      }
      prefix = k;
    }
  }
  emit(prefix);
  emit(EOI);
  if(bitCount > 0) out.push(bitBuffer & 0xFF);
  return out;
}
function encodeGif(frames, w, h, delayCs){
  var bytes = [];
  function pushStr(s){ for(var i = 0; i < s.length; i++) bytes.push(s.charCodeAt(i)); }
  function push16(v){ bytes.push(v & 0xFF, (v >> 8) & 0xFF); }
  pushStr('GIF89a');
  push16(w); push16(h);
  bytes.push(0xF7, 0, 0); // paleta global de 256 cores
  gifPalette().forEach(function(b){ bytes.push(b); });
  // Loop infinito (NETSCAPE2.0)
  bytes.push(0x21, 0xFF, 0x0B); pushStr('NETSCAPE2.0');
  bytes.push(0x03, 0x01, 0x00, 0x00, 0x00);
  frames.forEach(function(frame){
    bytes.push(0x21, 0xF9, 0x04, 0x00); // controle gráfico
    push16(delayCs || 10);
    bytes.push(0x00, 0x00);
    bytes.push(0x2C); // descritor de imagem
    push16(0); push16(0); push16(w); push16(h);
    bytes.push(0x00);
    bytes.push(8); // tamanho mínimo do código LZW
    var data = lzwEncode(frame);
    for(var i = 0; i < data.length; i += 255){
      var chunk = data.slice(i, i + 255);
      bytes.push(chunk.length);
      chunk.forEach(function(b){ bytes.push(b); });
    }
    bytes.push(0x00);
  });
  bytes.push(0x3B); // trailer
  return new Uint8Array(bytes);
}

var gifCancel = false;
function seekVideo(v, t){
  return new Promise(function(res){
    var done = false;
    var finish = function(){ if(!done){ done = true; res(); } };
    v.addEventListener('seeked', finish, {once:true});
    setTimeout(finish, 2500);
    try{ v.currentTime = t; }catch(e){ finish(); }
  });
}
async function captureGif(item, start, duration, onProgress){
  var src = await getSrc(item);
  if(!src) throw new Error('não foi possível abrir o vídeo');
  var v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = src;
  await new Promise(function(res, rej){
    var to = setTimeout(function(){ rej(new Error('o vídeo demorou para carregar')); }, 15000);
    v.addEventListener('loadedmetadata', function(){ clearTimeout(to); res(); }, {once:true});
    v.addEventListener('error', function(){ clearTimeout(to); rej(new Error('não foi possível ler o vídeo')); }, {once:true});
  });
  var vw = v.videoWidth || item.width || 480;
  var vh = v.videoHeight || item.height || 270;
  var scale = Math.min(1, 480 / vw);
  var w = Math.max(2, Math.round(vw * scale / 2) * 2);
  var h = Math.max(2, Math.round(vh * scale / 2) * 2);
  var canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  var ctx = canvas.getContext('2d');
  if(!ctx) throw new Error('canvas indisponível neste aparelho');
  var fps = 10;
  var count = Math.max(2, Math.round(duration * fps));
  var frames = [];
  for(var i = 0; i < count; i++){
    if(gifCancel) throw new Error('cancelado');
    await seekVideo(v, start + i / fps);
    ctx.drawImage(v, 0, 0, w, h);
    var data = ctx.getImageData(0, 0, w, h);
    frames.push(quantizeFrame(data.data, w, h));
    if(onProgress) onProgress(Math.round((i + 1) / count * 100));
    await new Promise(function(r){ setTimeout(r, 0); }); // cede a vez para a tela
  }
  var bytes = encodeGif(frames, w, h, 10);
  return {blob: new Blob([bytes], {type:'image/gif'}), width:w, height:h, frames:count};
}
async function saveGifBlob(blob, name){
  var p = plugin();
  if(p && typeof p.saveMediaFile === 'function'){
    return p.saveMediaFile({base64: await toBase64(blob), name:name, mime:'image/gif', folder:'Pictures/Lumina'});
  }
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  return {downloaded:true};
}
function openGif(item){
  if(!item) return;
  if(item.type !== 'video'){ safeToast('GIF é feito a partir de um vídeo.'); return; }
  gifCancel = false;
  var dur = Math.max(1, Math.min(6, item.duration || 3));
  var body = openModal('🎞️ Fazer GIF');
  body.innerHTML =
    '<p class="v260-sub">' + escHtml(item.name || 'Vídeo') + '</p>' +
    '<label class="v260-slider">Começo <span class="v260-val" id="gifStartVal">0:00</span>' +
    '<input type="range" id="gifStart" min="0" step="0.5" value="0"></label>' +
    '<label class="v260-slider">Duração <span class="v260-val" id="gifDurVal"></span>' +
    '<input type="range" id="gifDur" min="1" max="6" step="0.5"></label>' +
    '<p class="v260-sub">Até 6 segundos, 480px, 10 quadros/s — leve para mandar no WhatsApp.</p>' +
    '<div class="v260-progress" hidden><div class="v260-bar"></div></div>' +
    '<div class="v260-preview"></div>' +
    '<p class="v260-status" role="status"></p>' +
    '<div class="v260-row">' +
    '<button class="btn ghost" type="button" id="gifCancelBtn">Cancelar</button>' +
    '<button class="btn primary" type="button" id="gifMakeBtn">Gerar GIF</button></div>';
  var startEl = body.querySelector('#gifStart');
  var durEl = body.querySelector('#gifDur');
  var status = body.querySelector('.v260-status');
  var total = item.duration || 0;
  startEl.max = String(Math.max(0, total - 1));
  durEl.value = String(dur);
  function syncLabels(){
    body.querySelector('#gifStartVal').textContent = fmtT(Number(startEl.value));
    body.querySelector('#gifDurVal').textContent = String(durEl.value).replace('.', ',') + 's';
  }
  startEl.oninput = syncLabels; durEl.oninput = syncLabels; syncLabels();
  body.querySelector('#gifCancelBtn').onclick = function(){ gifCancel = true; closeModal(); };
  body.querySelector('#gifMakeBtn').onclick = async function(){
    var btn = this;
    btn.disabled = true; btn.textContent = 'Gerando…';
    status.textContent = '';
    var prog = body.querySelector('.v260-progress');
    var bar = body.querySelector('.v260-bar');
    prog.hidden = false; bar.style.width = '0%';
    try{
      var start = Number(startEl.value) || 0;
      var duration = Math.min(Number(durEl.value) || 3, total ? Math.max(0.5, total - start) : 6);
      var result = await captureGif(item, start, duration, function(pct){
        bar.style.width = pct + '%';
        status.textContent = 'Gerando GIF… ' + pct + '%';
      });
      prog.hidden = true;
      status.textContent = 'GIF pronto: ' + result.frames + ' quadros, ' +
        Math.max(1, Math.round(result.blob.size / 1024)) + ' KB.';
      var prev = body.querySelector('.v260-preview');
      prev.innerHTML = '';
      var img = document.createElement('img');
      img.src = URL.createObjectURL(result.blob);
      img.alt = 'Prévia do GIF';
      prev.appendChild(img);
      var name = 'Lumina GIF ' + new Date().toISOString().slice(0,19).replace(/[:T]/g,'-') + '.gif';
      btn.textContent = 'Salvar na galeria';
      btn.disabled = false;
      btn.onclick = async function(){
        btn.disabled = true; btn.textContent = 'Salvando…';
        try{
          await saveGifBlob(result.blob, name);
          closeModal(); refreshGallery();
          safeToast('GIF salvo em Pictures/Lumina. 🎞️');
        }catch(e){
          btn.disabled = false; btn.textContent = 'Salvar na galeria';
          status.textContent = 'Não foi possível salvar: ' + (e && e.message ? e.message : e);
        }
      };
      var shareBtn = document.createElement('button');
      shareBtn.className = 'btn'; shareBtn.type = 'button';
      shareBtn.textContent = 'Compartilhar';
      shareBtn.onclick = async function(){
        try{
          var p = plugin();
          if(p && typeof p.shareMedia === 'function'){
            await p.shareMedia({items:[{name:name, mime:'image/gif', base64: await toBase64(result.blob)}]});
          } else {
            var file = new File([result.blob], name, {type:'image/gif'});
            if(navigator.canShare && navigator.canShare({files:[file]}))
              await navigator.share({files:[file], title:'Lumina Galeria'});
            else throw new Error('compartilhar indisponível aqui — salve o GIF primeiro');
          }
        }catch(e){
          if(!/abort|cancel/i.test(String(e && (e.name || e.message || e))))
            status.textContent = 'Não foi possível compartilhar: ' + (e && e.message ? e.message : e);
        }
      };
      body.querySelector('.v260-row').appendChild(shareBtn);
    }catch(e){
      prog.hidden = true;
      btn.disabled = false; btn.textContent = 'Gerar GIF';
      if(String(e && e.message) !== 'cancelado')
        status.textContent = 'Não foi possível gerar o GIF: ' + (e && e.message ? e.message : e);
    }
  };
}

/* ================================================================
   Colagem de fotos (item 6): 2 a 9 fotos, grade automática,
   espaçamento e cor de fundo, salva como imagem nova.
   ================================================================ */
function collageLayout(n){
  var cols = Math.ceil(Math.sqrt(n));
  var rows = Math.ceil(n / cols);
  return {cols:cols, rows:rows};
}
function drawCollage(canvas, imgs, opts){
  opts = opts || {};
  var size = opts.size || 1080;
  var spacing = opts.spacing != null ? opts.spacing : 12;
  var bg = opts.bg || '#131314';
  var layout = collageLayout(imgs.length);
  var cell = Math.floor((size - spacing * (layout.cols + 1)) / layout.cols);
  canvas.width = size;
  canvas.height = spacing + layout.rows * (cell + spacing);
  var ctx = canvas.getContext('2d');
  if(!ctx) return null;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  imgs.forEach(function(img, i){
    var col = i % layout.cols, row = Math.floor(i / layout.cols);
    var x = spacing + col * (cell + spacing);
    var y = spacing + row * (cell + spacing);
    var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
    var scale = Math.max(cell / iw, cell / ih);
    var sw = cell / scale, sh = cell / scale;
    ctx.drawImage(img, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, cell, cell);
  });
  return {width:canvas.width, height:canvas.height, cols:layout.cols, rows:layout.rows};
}
function loadImage(src){
  return new Promise(function(res, rej){
    var img = new Image();
    img.onload = function(){ res(img); };
    img.onerror = function(){ rej(new Error('não foi possível carregar uma das fotos')); };
    img.src = src;
  });
}
function pickerGrid(body, list, onPick){
  var gridEl = document.createElement('div');
  gridEl.className = 'v260-picker';
  list.slice(0, 120).forEach(function(it){
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'v260-pick'; b.dataset.id = it.id;
    b.setAttribute('aria-label', it.name || 'Mídia');
    b.innerHTML = '<span class="v260-ph">' + (it.type === 'video' ? '🎬' : '🖼️') + '</span><span class="v260-order"></span>';
    b.onclick = function(){ onPick(it, b); };
    gridEl.appendChild(b);
    getThumb(it).then(function(src){
      if(!src || !b.isConnected) return;
      var img = document.createElement('img');
      img.src = src; img.alt = it.name || ''; img.loading = 'lazy';
      var ph = b.querySelector('.v260-ph'); if(ph) ph.remove();
      b.prepend(img);
    }).catch(function(){});
  });
  body.appendChild(gridEl);
  return gridEl;
}
function openGifPicker(){
  var videos = visiblePool().filter(function(x){ return x.type === 'video'; });
  var body = openModal('🎞️ GIF de vídeo');
  if(!videos.length){
    body.innerHTML = '<p class="v260-sub">Nenhum vídeo encontrado para fazer GIF.</p>';
    return;
  }
  body.innerHTML = '<p class="v260-sub">Toque num vídeo para fazer o GIF.</p>';
  pickerGrid(body, videos, function(it){ openGif(it); });
}
function openCollage(){
  var photos = visiblePool().filter(function(x){ return x.type === 'image'; });
  var body = openModal('🧩 Colagem');
  if(photos.length < 2){
    body.innerHTML = '<p class="v260-sub">Você precisa de pelo menos 2 fotos para montar uma colagem.</p>';
    return;
  }
  body.innerHTML =
    '<p class="v260-sub">Toque de 2 a 9 fotos, na ordem que quiser.</p>' +
    '<p class="v260-status" role="status">0 foto(s) escolhida(s)</p>';
  var status = body.querySelector('.v260-status');
  var chosen = [];
  pickerGrid(body, photos, function(it, btn){
    var at = chosen.findIndex(function(x){ return x.id === it.id; });
    if(at >= 0) chosen.splice(at, 1);
    else if(chosen.length >= 9){ safeToast('Máximo de 9 fotos na colagem.'); return; }
    else chosen.push(it);
    body.querySelectorAll('.v260-pick').forEach(function(b){
      var idx = chosen.findIndex(function(x){ return x.id === b.dataset.id; });
      b.classList.toggle('chosen', idx >= 0);
      b.querySelector('.v260-order').textContent = idx >= 0 ? String(idx + 1) : '';
    });
    status.textContent = chosen.length + ' foto(s) escolhida(s)' +
      (chosen.length < 2 ? ' — escolha pelo menos 2' : '');
    nextBtn.disabled = chosen.length < 2;
  });
  var row = document.createElement('div');
  row.className = 'v260-row';
  var nextBtn = document.createElement('button');
  nextBtn.className = 'btn primary'; nextBtn.type = 'button';
  nextBtn.textContent = 'Montar colagem'; nextBtn.disabled = true;
  nextBtn.onclick = function(){ collageEditor(chosen.slice()); };
  row.appendChild(nextBtn);
  body.appendChild(row);
}
async function collageEditor(chosen){
  var body = openModal('🧩 Colagem');
  body.innerHTML = '<p class="v260-status" role="status">Carregando fotos…</p>';
  var status = body.querySelector('.v260-status');
  var imgs;
  try{
    imgs = [];
    for(var i = 0; i < chosen.length; i++){
      imgs.push(await loadImage(await getSrc(chosen[i])));
    }
  }catch(e){
    status.textContent = 'Não foi possível carregar as fotos: ' + (e && e.message ? e.message : e);
    return;
  }
  body.innerHTML =
    '<div class="v260-preview"><canvas id="collageCanvas"></canvas></div>' +
    '<label class="v260-slider">Espaçamento <span class="v260-val" id="collageGapVal"></span>' +
    '<input type="range" id="collageGap" min="0" max="40" step="2" value="12"></label>' +
    '<div class="v260-label">Cor de fundo</div><div class="v260-swatches"></div>' +
    '<p class="v260-status" role="status"></p>' +
    '<div class="v260-row"><button class="btn ghost" type="button" id="collageBack">Voltar</button>' +
    '<button class="btn primary" type="button" id="collageSave">Salvar colagem</button></div>';
  var canvas = body.querySelector('#collageCanvas');
  var gapEl = body.querySelector('#collageGap');
  var bg = '#131314';
  function redraw(){
    body.querySelector('#collageGapVal').textContent = gapEl.value + 'px';
    drawCollage(canvas, imgs, {size:1080, spacing:Number(gapEl.value), bg:bg});
  }
  gapEl.oninput = redraw;
  var sw = body.querySelector('.v260-swatches');
  ['#131314','#FFFFFF','#A8C7FA','#F2B8C6','#81C995','#FDD663'].forEach(function(color){
    var b = document.createElement('button');
    b.type = 'button'; b.className = 'v260-swatch' + (color === bg ? ' active' : '');
    b.style.background = color;
    b.setAttribute('aria-label', 'Fundo ' + color);
    b.onclick = function(){
      bg = color;
      sw.querySelectorAll('.v260-swatch').forEach(function(x){ x.classList.toggle('active', x === b); });
      redraw();
    };
    sw.appendChild(b);
  });
  redraw();
  body.querySelector('#collageBack').onclick = openCollage;
  body.querySelector('#collageSave').onclick = function(){
    var btn = this;
    var st = body.querySelector('.v260-status');
    btn.disabled = true; btn.textContent = 'Salvando…';
    var out = document.createElement('canvas');
    drawCollage(out, imgs, {size:1440, spacing:Math.round(Number(gapEl.value) * 1440 / 1080), bg:bg});
    out.toBlob(async function(blob){
      try{
        if(!blob) throw new Error('não foi possível gerar a imagem');
        var name = 'Colagem Lumina ' + new Date().toISOString().slice(0,19).replace(/[:T]/g,'-') + '.jpg';
        var p = plugin();
        if(p && typeof p.saveEditedImage === 'function'){
          await p.saveEditedImage({base64: await toBase64(blob), name:name});
        } else if(p && typeof p.saveMediaFile === 'function'){
          await p.saveMediaFile({base64: await toBase64(blob), name:name, mime:'image/jpeg', folder:'Pictures/Lumina'});
        } else {
          var a = document.createElement('a');
          a.href = URL.createObjectURL(blob); a.download = name; a.click();
        }
        closeModal(); refreshGallery();
        safeToast('Colagem salva na galeria. 🧩');
      }catch(e){
        btn.disabled = false; btn.textContent = 'Salvar colagem';
        st.textContent = 'Não foi possível salvar: ' + (e && e.message ? e.message : e);
      }
    }, 'image/jpeg', 0.92);
  };
}

/* ---------- fiação dos cartões da aba Editar ---------- */
function wireCards(){
  var c = document.getElementById('btnCollageCard');
  if(c) c.onclick = openCollage;
  var g = document.getElementById('btnGifCard');
  if(g) g.onclick = openGifPicker;
}
if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireCards);
else wireCards();

window.LuminaV260 = {
  openGif: openGif,
  openGifPicker: openGifPicker,
  openCollage: openCollage,
  openWallpaper: openWallpaper,
  setWallpaper: setWallpaper,
  shareClean: shareClean,
  encodeGif: encodeGif,
  quantizeFrame: quantizeFrame,
  stripJpegMetadata: stripJpegMetadata,
  stripPngMetadata: stripPngMetadata,
  stripImageMetadata: stripImageMetadata,
  collageLayout: collageLayout,
  drawCollage: drawCollage,
  closeModal: closeModal
};
})();

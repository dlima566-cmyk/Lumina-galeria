/* Lumina Galeria — Cofre (Pasta Segura) v2.3.0, feature 2 de 6.
   Script clássico, sem import/export. Expõe UM único global:
   window.LuminaVault. Carregar DEPOIS de app.js.

   O que o Cofre faz:
   - Guarda só os ids dos itens no store 'lumina:vault' (localStorage).
     Itens importados continuam no IndexedDB e itens do MediaStore
     continuam no aparelho: mover para o cofre NÃO move nem apaga nenhum
     arquivo, só tira o id da grade. Remover do cofre só tira o id do
     store e re-renderiza.
   - Trava de PIN de 4 dígitos: na primeira vez cria o PIN (digitado 2x);
     depois pede o PIN para abrir. O PIN é guardado só como hash
     (FNV-1a com salt fixo) em 'lumina:vaultPin'.
   - NÃO é criptografia: é uma trava do app neste aparelho. Isso está
     escrito NA TELA do Cofre, em texto visível, e repetido aqui de
     propósito. NÃO há recuperação de PIN: "Esqueci o PIN" apenas
     explica isso e NÃO apaga nada.
   - Digital (2.6.0): opcional, liga/desliga dentro do Cofre já
     aberto. O PIN continua existindo e SEMPRE funciona: cancelar ou
     falhar a digital volta para a tela do PIN, nunca tranca o dono
     fora do Cofre.

   O filtro que esconde os itens do cofre da grade/busca/Memórias/álbuns
   NÃO vive aqui: é o coordenador quem aplica LuminaVault.isVaulted(id)
   nos pontos listados em INTEGRATION-vault.md. Este arquivo só expõe
   isVaulted() e as ações de mover/remover.

   Tudo protegido: se qualquer global necessário não existir, falha com
   console.warn + toast e nunca quebra o app na carga. */
'use strict';
(function(){
  /* ---------- Stores ---------- */
  var KEY_VAULT = 'lumina:vault';       // array de ids (JSON)
  var KEY_PIN = 'lumina:vaultPin';      // hash do PIN (string)
  var KEY_BIO = 'lumina:vaultBio';      // '1' = abrir com digital ativado (2.6.0)
  var PIN_SALT = 'lumina-vault-v1';     // salt fixo do hash (não é segredo)

  function loadIds(){
    try{
      var a = JSON.parse(localStorage.getItem(KEY_VAULT) || '[]');
      if(!Array.isArray(a)) return [];
      return a.filter(function(x){ return typeof x === 'string'; });
    }catch(e){ return []; }
  }
  function saveVault(){
    try{ localStorage.setItem(KEY_VAULT, JSON.stringify(Array.from(vault))); }
    catch(e){ console.warn('LuminaVault: não foi possível salvar o Cofre', e); }
  }
  var vault = new Set(loadIds());

  /* ---------- Hash do PIN (FNV-1a 32 bits, honesto e simples) ----------
     Só ofusca o PIN para ele não ficar em texto claro no aparelho. NÃO é
     criptografia e NÃO protege contra quem tem acesso ao aparelho. */
  function hashPin(pin){
    var h = 0x811c9dc5;
    var s = PIN_SALT + ':' + String(pin == null ? '' : pin);
    for(var i = 0; i < s.length; i++){
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return 'fnv1a:' + h.toString(16);
  }
  function hasPin(){
    try{ return !!localStorage.getItem(KEY_PIN); }catch(e){ return false; }
  }
  function verifyPin(pin){
    if(!hasPin()) return false;
    try{ return localStorage.getItem(KEY_PIN) === hashPin(pin); }
    catch(e){ return false; }
  }
  function savePin(pin){
    try{ localStorage.setItem(KEY_PIN, hashPin(pin)); return true; }
    catch(e){ console.warn('LuminaVault: não foi possível salvar o PIN', e); return false; }
  }

  /* ---------- Digital / biometria (2.6.0) ---------- */
  function bioEnabled(){
    try{ return localStorage.getItem(KEY_BIO) === '1'; }catch(e){ return false; }
  }
  function setBioEnabled(on){
    try{
      if(on) localStorage.setItem(KEY_BIO, '1');
      else localStorage.removeItem(KEY_BIO);
      return true;
    }catch(e){ return false; }
  }
  function bioPlugin(){
    try{ if(typeof LuminaMedia === 'function'){ var pl = LuminaMedia(); if(pl) return pl; } }catch(e){}
    try{
      if(window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.LuminaMedia)
        return window.Capacitor.Plugins.LuminaMedia;
    }catch(e){}
    return null;
  }
  /* Estado real no aparelho: {available, enrolled, reason}. */
  function biometricStatus(){
    var pl = bioPlugin();
    if(!pl || typeof pl.biometricStatus !== 'function')
      return Promise.resolve({available:false, enrolled:false, reason:'digital só funciona no app Android'});
    return pl.biometricStatus().catch(function(e){
      return {available:false, enrolled:false, reason:(e && e.message) || String(e)};
    });
  }
  /* Pede a digital. Sucesso abre o Cofre; cancelar/falhar mostra o
     motivo e mantém a tela do PIN (nunca tranca o dono fora). */
  var bioInFlight = false;
  function tryBiometric(){
    if(bioInFlight) return Promise.resolve(false);
    var pl = bioPlugin();
    if(!pl || typeof pl.authenticateBiometric !== 'function'){
      pinError = 'Digital indisponível aqui — use o PIN.';
      renderPinScreen();
      return Promise.resolve(false);
    }
    bioInFlight = true;
    return pl.authenticateBiometric({
      title: 'Abrir o Cofre',
      subtitle: 'Use sua impressão digital',
      negativeButtonText: 'Usar PIN'
    }).then(function(){
      bioInFlight = false;
      pinError = '';
      renderListScreen();
      return true;
    }).catch(function(e){
      bioInFlight = false;
      var msg = (e && e.message) ? e.message : String(e || '');
      pinError = /cancel/i.test(msg)
        ? 'Digital cancelada — digite o PIN.'
        : 'Digital não reconhecida (' + msg + ') — digite o PIN.';
      renderPinScreen();
      return false;
    });
  }

  /* ---------- Ajudantes (globais do app.js, sempre com guarda) ---------- */
  function safeToast(msg){
    if(typeof toast === 'function'){ try{ toast(msg); }catch(e){} }
  }
  function warnMissing(what){
    console.warn('LuminaVault: ' + what + ' indisponível — ação cancelada.');
    safeToast('Cofre indisponível no momento.');
  }
  /* Itens do cofre que ainda existem na grade (ids sem item somem da lista
     e não contam — ex.: item excluído para a Lixeira depois de cofrado). */
  function vaultedItems(){
    if(typeof items === 'undefined' || !Array.isArray(items)) return [];
    var list = items.filter(function(x){ return vault.has(x.id); });
    list.sort(function(a, b){ return (b.date || 0) - (a.date || 0); });
    return list;
  }
  /* Remove do store ids que não existem mais em `items` (lixeira/exclusão).
     Restaurar um item da Lixeira NÃO devolve a membership do Cofre. */
  function pruneStaleIds(){
    if(typeof items === 'undefined' || !Array.isArray(items)) return;
    var alive = new Set(items.map(function(x){ return x.id; }));
    var changed = false;
    vault.forEach(function(id){ if(!alive.has(id)){ vault.delete(id); changed = true; } });
    if(changed) saveVault();
  }

  /* ---------- API pública de store ---------- */
  function isVaulted(id){ return vault.has(id); }
  function count(){ return vaultedItems().length; }
  function addToVault(ids){
    if(!Array.isArray(ids)) ids = [ids];
    var alive = null;
    if(typeof items !== 'undefined' && Array.isArray(items)){
      alive = new Set(items.map(function(x){ return x.id; }));
    }
    var added = 0;
    ids.forEach(function(id){
      if(typeof id !== 'string' || !id) return;
      if(alive && !alive.has(id)) return; // só cofro o que existe na grade
      if(!vault.has(id)){ vault.add(id); added++; }
    });
    if(added) saveVault();
    return added;
  }
  function removeFromVault(ids){
    if(!Array.isArray(ids)) ids = [ids];
    var removed = 0;
    ids.forEach(function(id){
      if(vault.delete(id)) removed++;
    });
    if(removed) saveVault();
    return removed;
  }

  /* ---------- Modal do Cofre (criado dinamicamente) ---------- */
  var modal = null, bodyEl = null, prevOverflow = '';
  var pinBuffer = '', pinStep = 'create', firstPin = '', pinError = '';
  var DISCLAIMER = 'O Cofre é uma trava do app neste aparelho, não é criptografia.';

  function el(tag, cls, text){
    var n = document.createElement(tag);
    if(cls) n.className = cls;
    if(text != null) n.textContent = text;
    return n;
  }
  function ensureModal(){
    if(modal) return modal;
    modal = el('div', 'vault-modal');
    modal.id = 'vaultModal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Cofre');
    var card = el('div', 'vault-card');
    var head = el('div', 'vault-head');
    head.appendChild(el('h3', '', '🔒 Cofre'));
    var closeBtn = el('button', 'vault-close', '✕');
    closeBtn.setAttribute('aria-label', 'Fechar o Cofre');
    closeBtn.onclick = closeVault;
    head.appendChild(closeBtn);
    card.appendChild(head);
    bodyEl = el('div', 'vault-body');
    card.appendChild(bodyEl);
    card.appendChild(el('p', 'vault-note', DISCLAIMER));
    modal.appendChild(card);
    modal.addEventListener('click', function(e){ if(e.target === modal) closeVault(); });
    document.body.appendChild(modal);
    return modal;
  }
  function openModal(){
    ensureModal();
    prevOverflow = document.body.style.overflow || '';
    document.body.style.overflow = 'hidden';
    modal.classList.add('open');
  }
  function closeVault(){
    if(!modal) return;
    modal.classList.remove('open');
    document.body.style.overflow = prevOverflow;
  }

  /* ---------- Telas de PIN ---------- */
  function renderDots(container){
    var dots = el('div', 'vault-dots');
    for(var i = 0; i < 4; i++){
      var d = el('span', 'vault-dot' + (i < pinBuffer.length ? ' filled' : ''));
      dots.appendChild(d);
    }
    container.appendChild(dots);
  }
  function renderKeypad(container){
    var pad = el('div', 'vault-keypad');
    var keys = ['1','2','3','4','5','6','7','8','9','C','0','⌫'];
    keys.forEach(function(k){
      var b = el('button', 'vault-key', k);
      b.type = 'button';
      b.setAttribute('aria-label', k === '⌫' ? 'Apagar' : (k === 'C' ? 'Limpar' : 'Dígito ' + k));
      b.onclick = function(){
        if(k === 'C'){ pinBuffer = ''; }
        else if(k === '⌫'){ pinBuffer = pinBuffer.slice(0, -1); }
        else if(pinBuffer.length < 4){ pinBuffer += k; }
        if(pinBuffer.length === 4){ handlePinComplete(); return; }
        renderPinScreen();
      };
      pad.appendChild(b);
    });
    container.appendChild(pad);
  }
  function renderPinScreen(){
    if(!bodyEl) return;
    bodyEl.innerHTML = '';
    var titles = {
      create:  ['Criar PIN do Cofre', 'Escolha um PIN de 4 dígitos para proteger o Cofre.'],
      confirm: ['Confirmar PIN', 'Digite o mesmo PIN novamente para confirmar.'],
      enter:   ['Digitar PIN', 'Digite o PIN de 4 dígitos para abrir o Cofre.']
    };
    var t = titles[pinStep] || titles.enter;
    bodyEl.appendChild(el('h4', 'vault-title', t[0]));
    bodyEl.appendChild(el('p', 'vault-sub', t[1]));
    renderDots(bodyEl);
    if(pinError) bodyEl.appendChild(el('p', 'vault-error', pinError));
    renderKeypad(bodyEl);
    if(pinStep === 'enter' && bioEnabled()){
      var bioBtn = el('button', 'btn primary vault-bio-btn', '👆 Abrir com digital');
      bioBtn.type = 'button';
      bioBtn.onclick = function(){ tryBiometric(); };
      bodyEl.appendChild(bioBtn);
    }
    if(pinStep === 'enter'){
      var f = el('button', 'vault-link', 'Esqueci o PIN');
      f.type = 'button';
      f.onclick = renderForgotScreen;
      bodyEl.appendChild(f);
    }
  }
  function handlePinComplete(){
    var pin = pinBuffer;
    pinBuffer = '';
    if(pinStep === 'create'){
      firstPin = pin;
      pinStep = 'confirm';
      pinError = '';
      renderPinScreen();
      return;
    }
    if(pinStep === 'confirm'){
      if(pin === firstPin){
        firstPin = '';
        if(savePin(pin)){
          pinError = '';
          safeToast('PIN do Cofre criado.');
          renderListScreen();
        } else {
          pinError = 'Não foi possível salvar o PIN. Tente novamente.';
          pinStep = 'create';
          renderPinScreen();
        }
      } else {
        firstPin = '';
        pinError = 'Os PINs não coincidem. Comece novamente.';
        pinStep = 'create';
        renderPinScreen();
      }
      return;
    }
    /* pinStep === 'enter' */
    if(verifyPin(pin)){
      pinError = '';
      renderListScreen();
    } else {
      pinError = 'PIN incorreto. Tente novamente.';
      renderPinScreen();
    }
  }
  function renderForgotScreen(){
    if(!bodyEl) return;
    bodyEl.innerHTML = '';
    bodyEl.appendChild(el('h4', 'vault-title', 'Esqueci o PIN'));
    bodyEl.appendChild(el('p', 'vault-sub',
      'Sem o PIN não é possível abrir o Cofre — e não há como recuperar ' +
      'nem redefinir o PIN. Nada foi apagado: os itens continuam guardados ' +
      'no Cofre e no aparelho.'));
    bodyEl.appendChild(el('p', 'vault-sub',
      'Se você não lembrar o PIN, o Cofre permanecerá fechado neste aparelho.'));
    var back = el('button', 'btn', 'Voltar');
    back.type = 'button';
    back.onclick = function(){ pinStep = 'enter'; pinBuffer = ''; pinError = ''; renderPinScreen(); };
    bodyEl.appendChild(back);
  }

  /* ---------- Tela da lista do Cofre ---------- */
  function fmtItemDate(ms){
    if(typeof fmtDate === 'function'){ try{ return fmtDate(ms); }catch(e){} }
    if(!ms) return '—';
    return new Date(ms).toLocaleString('pt-BR');
  }
  /* Ligar/desligar a digital (só com o Cofre já aberto pelo PIN ou
     pela própria digital). Ativar confere se o aparelho tem digital
     cadastrada; sem isso, avisa o motivo real e não ativa. */
  function renderBioToggle(container){
    var row = el('div', 'vault-bio-row');
    var label = el('span', 'vault-bio-label',
      bioEnabled() ? '👆 Digital ativada para abrir' : '👆 Abrir com digital');
    var btn = el('button', 'btn', bioEnabled() ? 'Desativar' : 'Ativar');
    btn.type = 'button';
    btn.onclick = function(){
      if(bioEnabled()){
        setBioEnabled(false);
        safeToast('Digital desativada. O Cofre abre só com o PIN.');
        renderListScreen();
        return;
      }
      btn.disabled = true; btn.textContent = 'Verificando…';
      biometricStatus().then(function(st){
        if(st && st.available && st.enrolled){
          setBioEnabled(true);
          safeToast('Digital ativada! Na próxima abertura, o Cofre pede sua digital (o PIN continua valendo).');
          renderListScreen();
        } else {
          btn.disabled = false; btn.textContent = 'Ativar';
          safeToast('Digital indisponível: ' + ((st && st.reason) || 'nenhuma digital cadastrada neste aparelho') + '. O PIN continua valendo.');
        }
      });
    };
    row.appendChild(label);
    row.appendChild(btn);
    container.appendChild(row);
  }
  function renderListScreen(){
    if(!bodyEl) return;
    pruneStaleIds();
    bodyEl.innerHTML = '';
    var list = vaultedItems();
    bodyEl.appendChild(el('p', 'vault-count',
      list.length ? list.length + (list.length === 1 ? ' item no Cofre' : ' itens no Cofre')
                  : 'O Cofre está vazio.'));
    renderBioToggle(bodyEl);
    if(!list.length){
      bodyEl.appendChild(el('p', 'vault-sub',
        'Mova fotos e vídeos para o Cofre pelo menu ⋮ do visualizador ou pela seleção múltipla na grade.'));
      var closeBtn = el('button', 'btn', 'Fechar');
      closeBtn.type = 'button';
      closeBtn.onclick = closeVault;
      bodyEl.appendChild(closeBtn);
      return;
    }
    var rows = el('div', 'vault-list');
    list.forEach(function(it){
      var row = el('div', 'vault-row');
      var thumb = el('span', 'vault-thumb', it.type === 'video' ? '🎬' : '🖼️');
      row.appendChild(thumb);
      var info = el('span', 'vault-info');
      info.appendChild(el('strong', '', it.name || 'Sem nome'));
      info.appendChild(el('small', '', fmtItemDate(it.date)));
      row.appendChild(info);
      var rm = el('button', 'btn', 'Remover do cofre');
      rm.type = 'button';
      rm.onclick = function(){
        removeFromVault([it.id]);
        safeToast('"' + (it.name || 'Item') + '" voltou para a grade.');
        if(typeof render === 'function'){ try{ render(); }catch(e){} }
        renderListScreen();
      };
      row.appendChild(rm);
      rows.appendChild(row);
      /* Miniatura real quando o app souber gerá-la; o emoji fica de fallback. */
      if(typeof thumbFor === 'function'){
        try{
          thumbFor(it).then(function(src){
            if(!src || !thumb.parentNode) return;
            var img = document.createElement('img');
            img.src = src;
            img.alt = it.name || '';
            thumb.innerHTML = '';
            thumb.appendChild(img);
          }).catch(function(){});
        }catch(e){}
      }
    });
    bodyEl.appendChild(rows);
  }

  /* ---------- Abertura do Cofre ---------- */
  function openVault(){
    if(typeof document === 'undefined' || !document.body){
      console.warn('LuminaVault: documento indisponível.');
      return;
    }
    ensureModal();
    pinBuffer = '';
    pinError = '';
    firstPin = '';
    pinStep = hasPin() ? 'enter' : 'create';
    renderPinScreen();
    openModal();
    // Digital ativada: já pede a impressão ao abrir. Cancelar volta
    // para o PIN que já está na tela — sem travar ninguém fora.
    if(pinStep === 'enter' && bioEnabled()){
      setTimeout(function(){ tryBiometric(); }, 250);
    }
  }

  /* ---------- Ações de mover ---------- */
  function moveCurrentToVault(){
    if(typeof currentItem !== 'function'){ warnMissing('currentItem()'); return; }
    var it;
    try{ it = currentItem(); }catch(e){ warnMissing('currentItem()'); return; }
    if(!it || !it.id){ safeToast('Nenhum item aberto.'); return; }
    if(isVaulted(it.id)){ safeToast('"' + (it.name || 'Item') + '" já está no Cofre.'); return; }
    addToVault([it.id]);
    if(typeof closeViewer === 'function'){ try{ closeViewer(); }catch(e){} }
    if(typeof render === 'function'){ try{ render(); }catch(e){} }
    safeToast('"' + (it.name || 'Item') + '" movido para o Cofre.');
  }
  function moveSelectedToVault(){
    /* Duck-typing em vez de `instanceof Set`: `selected` é o Set global de
       app.js, mesmo realm no app real — mas o teste de tipo não deve
       depender da identidade do construtor. */
    if(typeof selected === 'undefined' || !selected || typeof selected.has !== 'function' || typeof selected.clear !== 'function'){
      warnMissing('a seleção múltipla (selected)');
      return;
    }
    var ids = Array.from(selected);
    if(!ids.length){ safeToast('Nenhum item selecionado.'); return; }
    var added = addToVault(ids);
    try{ selected.clear(); }catch(e){}
    if(typeof selecting !== 'undefined'){ try{ selecting = false; }catch(e){} }
    if(typeof render === 'function'){ try{ render(); }catch(e){} }
    safeToast(added ? added + (added === 1 ? ' item movido' : ' itens movidos') + ' para o Cofre.'
                    : 'Os itens selecionados já estavam no Cofre.');
  }

  /* ---------- Fechar com Escape (o app só trata Escape no visualizador) ---------- */
  if(typeof document !== 'undefined' && document.addEventListener){
    document.addEventListener('keydown', function(e){
      if(e.key === 'Escape' && modal && modal.classList.contains('open')) closeVault();
    });
  }

  window.LuminaVault = {
    isVaulted: isVaulted,
    addToVault: addToVault,
    removeFromVault: removeFromVault,
    openVault: openVault,
    closeVault: closeVault,
    moveCurrentToVault: moveCurrentToVault,
    moveSelectedToVault: moveSelectedToVault,
    count: count,
    bioEnabled: bioEnabled,
    setBioEnabled: setBioEnabled,
    biometricStatus: biometricStatus,
    tryBiometric: tryBiometric,
    hasPin: hasPin,
    verifyPin: verifyPin,
    hashPin: hashPin
  };
})();

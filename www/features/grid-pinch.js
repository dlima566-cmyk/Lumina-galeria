/* Lumina Galeria — pinça na grade (v2.3.0, feature 6/6)
   Script clássico, sem import/export; expõe um único global:
   window.LuminaGridPinch.

   O que faz: pinça com 2 dedos sobre a grade (#grid) muda a quantidade
   de colunas — abrir os dedos = MENOS colunas (miniaturas maiores),
   fechar os dedos = MAIS colunas (miniaturas menores). Faixa: 2 a 6
   colunas, com 1 troca a cada ~60px de variação acumulada de distância
   entre os dedos, para não trocar sem parar. A quantidade é salva em
   localStorage ('lumina:gridCols') e restaurada ao carregar.

   O que NÃO faz (de propósito):
   - Com 1 dedo não faz nada: a rolagem normal da grade continua intacta.
   - Não toca no zoom do visualizador: só atua dentro de #grid, nunca
     no #stage (o zoom de lá tem o próprio código em app.js).
   - Ao começar a pinça (2º dedo toca), cancela o toque longo do tile:
     despacha PointerEvent('pointercancel') no tile sob cada dedo, o que
     dispara o cancelLp() de makeTile() em app.js; e marca
     window.__luminaGridPinch = true durante a pinça (o coordenador usa
     essa flag como guarda no callback do timer do toque longo).
   - preventDefault só durante a pinça ativa (touchmove com 2 dedos):
     fora dela, o comportamento padrão do navegador não é impedido.

   Tudo é protegido: se #grid não existir, só registra console.warn e
   nunca quebra a carga do app. */
(function(){
  'use strict';

  var MIN_COLS = 2;
  var MAX_COLS = 6;
  var STEP_PX = 60;              // px de variação acumulada por troca de coluna
  var STORAGE_KEY = 'lumina:gridCols';
  var FLAG = '__luminaGridPinch';

  var raf = window.requestAnimationFrame || function(fn){ return setTimeout(fn, 16); };
  var caf = window.cancelAnimationFrame || function(id){ clearTimeout(id); };

  function clampCols(n){
    n = Math.round(Number(n) || 0);
    if(n < MIN_COLS) return MIN_COLS;
    if(n > MAX_COLS) return MAX_COLS;
    return n;
  }

  /* Lógica pura (testável sem DOM): consome a variação acumulada de
     distância e devolve {cols, acc}.
     delta > 0 (dedos se afastando) = menos colunas; delta < 0 = mais.
     Só consome os passos realmente aplicados; o resto fica acumulado
     (limitado a ±STEP_PX) para não gerar salto atrasado ao inverter. */
  function consumeDelta(cols, acc){
    var steps = Math.trunc(acc / STEP_PX);
    if(steps === 0) return {cols: cols, acc: acc};
    var next = steps > 0
      ? Math.max(MIN_COLS, cols - steps)
      : Math.min(MAX_COLS, cols + (-steps));
    var used = Math.abs(cols - next);              // passos de fato aplicados
    var rest = acc - (steps > 0 ? used : -used) * STEP_PX;
    if(rest > STEP_PX) rest = STEP_PX;
    if(rest < -STEP_PX) rest = -STEP_PX;
    return {cols: next, acc: rest};
  }

  function dist(t0, t1){
    return Math.hypot(t0.clientX - t1.clientX, t0.clientY - t1.clientY);
  }

  var grid = null;
  var cols = null;      // null = ainda sem valor (usa o CSS ou deriva na 1ª pinça)
  var pinching = false;
  var lastDist = 0;
  var acc = 0;
  var rafId = 0;
  var rafPending = false; // o id não basta: rAF síncrono rodaria o callback antes da atribuição

  function loadSaved(){
    try{
      var v = localStorage.getItem(STORAGE_KEY);
      if(v === null || v === undefined || v === '') return null;
      var n = parseInt(v, 10);
      if(isNaN(n)) return null;
      return clampCols(n);
    }catch(e){ return null; }
  }

  function saveCols(){
    try{ localStorage.setItem(STORAGE_KEY, String(cols)); }catch(e){}
  }

  /* Colunas efetivas hoje sem mexer no CSS: estima pela largura da grade
     (~120px por coluna, perto do minmax(110px,1fr) do CSS). Usada como
     ponto de partida da 1ª pinça quando não há valor salvo. */
  function derivedCols(){
    if(!grid || !grid.clientWidth) return 3;
    return clampCols(Math.round(grid.clientWidth / 120));
  }

  function currentCols(){
    return cols === null ? derivedCols() : cols;
  }

  function applyCols(n, save){
    cols = clampCols(n);
    if(grid) grid.style.gridTemplateColumns = 'repeat(' + cols + ', 1fr)';
    if(save !== false) saveCols();
  }

  /* Cancela o toque longo do tile sob o ponto (x, y): o pointercancel
     despachado dispara o cancelLp() de makeTile() em app.js, que limpa o
     timer de 450ms e remove a classe 'pressing'. */
  function cancelLongPressAt(x, y){
    try{
      if(!document.elementFromPoint) return;
      var el = document.elementFromPoint(x, y);
      if(!el) return;
      var tile = el.closest ? el.closest('.tile') : null;
      if(!tile) return;
      var ev;
      if(typeof PointerEvent === 'function'){
        ev = new PointerEvent('pointercancel', {bubbles: true, cancelable: true, pointerId: 0, pointerType: 'touch'});
      } else {
        ev = new Event('pointercancel', {bubbles: true, cancelable: true});
      }
      tile.dispatchEvent(ev);
    }catch(e){ /* nunca quebrar o app por causa do cancelamento */ }
  }

  function flush(){
    rafId = 0;
    rafPending = false;
    if(!pinching) return;
    var res = consumeDelta(currentCols(), acc);
    acc = res.acc;
    if(res.cols !== currentCols()) applyCols(res.cols);
  }

  function endPinch(){
    pinching = false;
    lastDist = 0;
    acc = 0;
    if(rafId){ caf(rafId); rafId = 0; }
    rafPending = false;
    window[FLAG] = false;
  }

  function onTouchStart(e){
    if(!grid) return;
    var t = e.touches;
    if(t.length !== 2) return;   // 1 dedo: não faz nada (rolagem intacta)
    // Início da pinça: cancela o toque longo dos tiles sob os dois dedos.
    cancelLongPressAt(t[0].clientX, t[0].clientY);
    cancelLongPressAt(t[1].clientX, t[1].clientY);
    window[FLAG] = true;
    pinching = true;
    lastDist = dist(t[0], t[1]);
    acc = 0;
    if(cols === null) cols = derivedCols(); // congela o ponto de partida
    // Impede o zoom do navegador e a rolagem enquanto a pinça durar.
    // Também suprime o click de compatibilidade que abriria o visualizador.
    if(e.cancelable) e.preventDefault();
  }

  function onTouchMove(e){
    if(!pinching) return;
    var t = e.touches;
    if(t.length !== 2) return;
    if(e.cancelable) e.preventDefault(); // página não rola durante a pinça
    var d = dist(t[0], t[1]);
    if(lastDist > 0) acc += d - lastDist;
    lastDist = d;
    if(!rafPending){
      rafPending = true;
      rafId = raf(function(){ rafId = 0; rafPending = false; flush(); }); // throttle leve via rAF
    }
  }

  function onTouchEnd(e){
    if(!pinching) return;
    if(e.touches && e.touches.length >= 2) return; // ainda há 2 dedos
    endPinch();
  }

  function init(){
    grid = document.getElementById('grid');
    if(!grid){
      console.warn('LuminaGridPinch: #grid não encontrado; pinça na grade desativada.');
      return false;
    }
    var saved = loadSaved();
    if(saved !== null) applyCols(saved, false); // restaura sem reescrever
    grid.addEventListener('touchstart', onTouchStart, {passive: false});
    grid.addEventListener('touchmove', onTouchMove, {passive: false});
    grid.addEventListener('touchend', onTouchEnd, {passive: true});
    grid.addEventListener('touchcancel', onTouchEnd, {passive: true});
    return true;
  }

  // API pública (mínima): init é chamado na carga; o resto serve para
  // testes e para o coordenador inspecionar o estado.
  window.LuminaGridPinch = {
    init: init,
    getCols: currentCols,
    setCols: function(n){ applyCols(n); },
    isPinching: function(){ return pinching; },
    MIN_COLS: MIN_COLS,
    MAX_COLS: MAX_COLS,
    STEP_PX: STEP_PX,
    STORAGE_KEY: STORAGE_KEY,
    _consumeDelta: consumeDelta
  };

  if(document.readyState === 'loading'){
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();

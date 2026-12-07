/* Lumina Galeria — Mapa de fotos (v2.3.0, feature 5/6).
   Script clássico, sem import/export. Expõe um único global: window.LuminaMap.
   Carregado DEPOIS de app.js (ver INTEGRATION-map.md).

   O que faz: mostra as fotos do aparelho que têm latitude/longitude num
   mapa do OpenStreetMap (Leaflet via CDN), agrupadas por lugar (coordenada
   arredondada para 3 casas decimais, ~100 m). Tocar num marcador mostra as
   fotos daquele lugar num painel abaixo do mapa; tocar numa miniatura abre
   o visualizador (openViewer) com as fotos do lugar como lista.

   Dependência: outro trabalhador da v2.3.0 adiciona `lat`/`lng` aos itens
   no scan nativo. Este módulo é defensivo: lat/lng ausentes, 0, inválidos
   ou fora do intervalo são tratados como "sem localização" e nunca
   quebram nada — se os campos ainda não existirem, o mapa só mostra o
   estado vazio. Fotos sem localização NÃO entram no mapa.

   Sem internet o Leaflet não carrega: mostra a mensagem de offline em vez
   de tela vazia ou erro. Tudo aqui é protegido: se um global necessário
   não existir, falha com console.warn + toast, nunca quebra o app na carga. */
(function () {
  'use strict';

  var LEAFLET_CSS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
  var LEAFLET_JS = 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
  var TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var TILE_ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
  var LOAD_TIMEOUT_MS = 8000;
  var PLACES_DECIMALS = 3; // 3 casas decimais ≈ 100 m: um marcador por lugar

  var MSG_NO_LOCATION = 'Nenhuma foto com localização encontrada. Permita a localização nas permissões do app para ver suas fotos no mapa.';
  var MSG_OFFLINE = 'O Mapa precisa de internet para carregar.';
  var MSG_UNAVAILABLE = 'O Mapa não está disponível no momento.';

  var leafletPromise = null; // cache: Leaflet só é carregado uma vez
  var modalEl = null;        // raiz do modal (null quando fechado)
  var map = null;            // instância L.Map (null quando fechado)
  var markersLayer = null;
  var groups = [];           // lugares da abertura atual
  var selectedGroup = null;  // lugar selecionado no painel
  var selectedMarker = null; // marcador selecionado (para o destaque)
  var bodyOverflowBefore = '';

  /* ---------- utilidades ---------- */

  function warn(msg) {
    try { if (typeof console !== 'undefined' && console.warn) console.warn('LuminaMap: ' + msg); } catch (e) {}
  }

  function showToast(msg) {
    try {
      if (typeof toast === 'function') { toast(msg); return; }
    } catch (e) {}
    warn(msg);
  }

  function esc(s) {
    // Usa o esc() global do app.js quando existe; senão, o local.
    try { if (typeof esc === 'function') return esc(s); } catch (e) {}
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- fonte de dados (defensiva) ---------- */

  // Itens com localização válida. `items` é um `let` de nível superior do
  // app.js: binding global léxico, acessível como `items` em scripts
  // clássicos carregados depois — mas NÃO é propriedade de window.
  function allItems() {
    try {
      if (typeof items !== 'undefined' && Array.isArray(items)) return items;
    } catch (e) {}
    try {
      if (typeof visibleItems === 'function') {
        var list = visibleItems();
        if (Array.isArray(list)) return list;
      }
    } catch (e) {}
    return [];
  }

  // Número válido dentro do intervalo, ou null. Aceita número ou string
  // numérica (o plugin nativo pode devolver string); 0 = sem localização.
  function validCoord(v, min, max) {
    if (v === null || v === undefined || v === '') return null;
    var n = (typeof v === 'number') ? v : Number(v);
    if (!isFinite(n) || n === 0) return null;
    if (n < min || n > max) return null;
    return n;
  }

  function hasLocation(it) {
    if (!it) return false;
    return validCoord(it.lat, -90, 90) !== null && validCoord(it.lng, -180, 180) !== null;
  }

  function locatedItems() {
    var out = [];
    var list = allItems();
    for (var i = 0; i < list.length; i++) {
      if (hasLocation(list[i])) out.push(list[i]);
    }
    return out;
  }

  /* ---------- agrupamento por lugar ---------- */

  // Chave = coordenada arredondada para 3 casas decimais (~100 m).
  function placeKey(lat, lng) {
    return Number(lat).toFixed(PLACES_DECIMALS) + ',' + Number(lng).toFixed(PLACES_DECIMALS);
  }

  // Agrupa itens por lugar. Devolve [{lat, lng, key, items:[...]}],
  // ordenado por quantidade de fotos (maior primeiro). Expõe para teste.
  function groupByPlace(list) {
    var byKey = {};
    var order = [];
    list = Array.isArray(list) ? list : [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!hasLocation(it)) continue;
      var lat = validCoord(it.lat, -90, 90);
      var lng = validCoord(it.lng, -180, 180);
      var key = placeKey(lat, lng);
      if (!byKey[key]) {
        byKey[key] = { lat: lat, lng: lng, key: key, items: [] };
        order.push(byKey[key]);
      }
      byKey[key].items.push(it);
    }
    for (var j = 0; j < order.length; j++) {
      order[j].items.sort(function (a, b) { return (b.date || 0) - (a.date || 0); });
    }
    order.sort(function (a, b) { return b.items.length - a.items.length; });
    return order;
  }

  function countLocated() {
    try { return locatedItems().length; } catch (e) { return 0; }
  }

  /* ---------- carregamento do Leaflet (CDN, com cache) ---------- */

  function loadLeaflet() {
    if (typeof L !== 'undefined' && L && L.map) return Promise.resolve();
    if (leafletPromise) return leafletPromise;

    leafletPromise = new Promise(function (resolve, reject) {
      // Sem internet detectada: nem tenta (evita esperar o timeout à toa).
      try {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          reject(new Error('offline'));
          return;
        }
      } catch (e) {}

      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error('timeout'));
      }, LOAD_TIMEOUT_MS);

      function done(err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else if (typeof L !== 'undefined' && L && L.map) resolve();
        else reject(new Error('leaflet indisponível'));
      }

      try {
        var head = document.head || document.getElementsByTagName('head')[0];
        if (head && !document.querySelector('link[data-lumina-leaflet]')) {
          var link = document.createElement('link');
          link.setAttribute('data-lumina-leaflet', '1');
          link.rel = 'stylesheet';
          link.href = LEAFLET_CSS;
          head.appendChild(link);
        }
        var script = document.createElement('script');
        script.src = LEAFLET_JS;
        script.async = true;
        script.onload = function () { done(null); };
        script.onerror = function () { done(new Error('falha ao carregar leaflet.js')); };
        (document.head || document.getElementsByTagName('head')[0]).appendChild(script);
      } catch (e) {
        done(e);
      }
    });

    // Falhou: limpa o cache para a próxima abertura poder tentar de novo.
    leafletPromise.catch(function () { leafletPromise = null; });
    return leafletPromise;
  }

  /* ---------- construção do modal ---------- */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function buildModal() {
    var root = el('div', 'lumina-map-modal');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Mapa de fotos');

    var header = el('div', 'lumina-map-header');
    var backBtn = el('button', 'lumina-map-back', '‹ Biblioteca');
    backBtn.setAttribute('aria-label', 'Voltar para a Biblioteca');
    backBtn.type = 'button';
    backBtn.onclick = function () { closeMap(); };
    var title = el('h2', 'lumina-map-title', 'Mapa');
    var closeBtn = el('button', 'lumina-map-close', '✕');
    closeBtn.setAttribute('aria-label', 'Fechar mapa');
    closeBtn.type = 'button';
    closeBtn.onclick = function () { closeMap(); };
    header.appendChild(backBtn);
    header.appendChild(title);
    header.appendChild(closeBtn);

    var body = el('div', 'lumina-map-body');
    var mapView = el('div', 'lumina-map-view');
    mapView.id = 'lumina-map';
    var panel = el('div', 'lumina-map-panel');
    panel.id = 'lumina-map-panel';
    body.appendChild(mapView);
    body.appendChild(panel);

    root.appendChild(header);
    root.appendChild(body);
    return { root: root, mapView: mapView, panel: panel };
  }

  // Estado de texto no lugar do mapa (sem localização / sem internet / erro).
  function showMapMessage(mapView, panel, msg) {
    if (mapView) {
      mapView.innerHTML = '';
      var m = el('div', 'lumina-map-empty', msg);
      mapView.appendChild(m);
    }
    if (panel) {
      panel.innerHTML = '';
      panel.appendChild(el('p', 'lumina-map-panel-hint', 'Feche o mapa para voltar à Biblioteca.'));
    }
  }

  /* ---------- painel do lugar ---------- */

  function renderPlacePanel(group) {
    selectedGroup = group || null;
    var panel = modalEl && modalEl.querySelector('#lumina-map-panel');
    if (!panel) return;
    panel.innerHTML = '';
    if (!group) {
      panel.appendChild(el('p', 'lumina-map-panel-hint', 'Toque num marcador para ver as fotos daquele lugar.'));
      return;
    }
    var n = group.items.length;
    var head = el('div', 'lumina-map-panel-head');
    head.appendChild(el('strong', '', n + (n === 1 ? ' foto neste lugar' : ' fotos neste lugar')));
    head.appendChild(el('small', '', group.lat.toFixed(3) + ', ' + group.lng.toFixed(3)));
    panel.appendChild(head);

    var thumbs = el('div', 'lumina-map-thumbs');
    panel.appendChild(thumbs);
    for (var i = 0; i < group.items.length; i++) {
      (function (item, idx) {
        var b = el('button', 'lumina-map-thumb');
        b.type = 'button';
        b.setAttribute('aria-label', item.name || 'Foto');
        b.appendChild(el('span', 'lumina-map-thumb-ph', item.type === 'video' ? '🎬' : '🖼️'));
        b.onclick = function () {
          try {
            if (typeof openViewer === 'function') openViewer(idx, group.items, false);
            else showToast('Não foi possível abrir o visualizador.');
          } catch (e) {
            warn('openViewer falhou: ' + e);
            showToast('Não foi possível abrir o visualizador.');
          }
        };
        thumbs.appendChild(b);
        try {
          if (typeof thumbFor === 'function') {
            thumbFor(item).then(function (src) {
              if (!src) return;
              var ph = b.querySelector('.lumina-map-thumb-ph');
              if (ph) ph.remove();
              if (b.querySelector('img')) return;
              var img = document.createElement('img');
              img.src = src;
              img.alt = item.name || '';
              img.loading = 'lazy';
              b.appendChild(img);
            }).catch(function () {});
          }
        } catch (e) {}
      })(group.items[i], i);
    }
  }

  /* ---------- mapa (Leaflet) ---------- */

  function initMap(mapView) {
    var m = L.map(mapView, { zoomControl: true, attributionControl: true });
    L.tileLayer(TILE_URL, {
      maxZoom: 19,
      attribution: TILE_ATTRIBUTION
    }).addTo(m);

    markersLayer = L.layerGroup().addTo(m);
    for (var i = 0; i < groups.length; i++) {
      (function (group) {
        var icon = L.divIcon({
          className: 'lumina-map-divicon',
          html: '<span class="lumina-map-marker">' + group.items.length + '</span>',
          iconSize: [38, 38],
          iconAnchor: [19, 19]
        });
        var marker = L.marker([group.lat, group.lng], { icon: icon, title: group.items.length + (group.items.length === 1 ? ' foto' : ' fotos') });
        marker.on('click', function () { selectPlace(group, marker); });
        marker.addTo(markersLayer);
      })(groups[i]);
    }

    if (groups.length === 1) {
      m.setView([groups[0].lat, groups[0].lng], 14);
    } else {
      var bounds = L.latLngBounds(groups.map(function (g) { return [g.lat, g.lng]; }));
      m.fitBounds(bounds, { padding: [32, 32] });
    }
    map = m;

    // O container acabou de entrar no DOM: recalcula o tamanho depois
    // que o layout assentar, senão o mapa pode nascer cinza/metade.
    function fixSize() { try { if (map) map.invalidateSize(); } catch (e) {} }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(fixSize);
    setTimeout(fixSize, 300);
    return m;
  }

  function selectPlace(group, marker) {
    try {
      if (selectedMarker && selectedMarker.getElement) {
        var prev = selectedMarker.getElement();
        if (prev) prev.classList.remove('lumina-map-marker-selected');
      }
    } catch (e) {}
    selectedMarker = marker || null;
    try {
      if (marker && marker.getElement) {
        var cur = marker.getElement();
        if (cur) cur.classList.add('lumina-map-marker-selected');
      }
    } catch (e) {}
    renderPlacePanel(group);
    // Rola o painel para o topo para as miniaturas ficarem visíveis.
    try {
      var panel = modalEl && modalEl.querySelector('#lumina-map-panel');
      if (panel) panel.scrollTop = 0;
    } catch (e) {}
  }

  /* ---------- abrir / fechar ---------- */

  function isOpen() {
    return !!(modalEl && modalEl.parentNode);
  }

  function openMap() {
    try {
      if (isOpen()) return; // já aberto: não empilha outro modal

      var built = buildModal();
      modalEl = built.root;
      var mapView = built.mapView;
      var panel = built.panel;

      bodyOverflowBefore = document.body ? document.body.style.overflow || '' : '';
      document.body.appendChild(modalEl);
      if (document.body) document.body.style.overflow = 'hidden';

      var located = locatedItems();
      groups = groupByPlace(located);
      selectedGroup = null;
      selectedMarker = null;

      if (!groups.length) {
        showMapMessage(mapView, panel, MSG_NO_LOCATION);
        renderPlacePanel(null);
        return;
      }

      renderPlacePanel(null);
      // Primeiro lugar já selecionado: o painel não nasce vazio.
      // (O marcador correspondente ganha o destaque ao clicar; aqui só o painel.)
      loadLeaflet().then(function () {
        if (!isOpen()) return; // fechou antes do Leaflet carregar
        try {
          initMap(mapView);
          selectPlace(groups[0], null);
        } catch (e) {
          warn('initMap falhou: ' + e);
          showMapMessage(mapView, panel, MSG_UNAVAILABLE);
        }
      }).catch(function (err) {
        if (!isOpen()) return;
        warn('Leaflet não carregou: ' + (err && err.message ? err.message : err));
        showMapMessage(mapView, panel, MSG_OFFLINE);
      });
    } catch (e) {
      warn('openMap falhou: ' + e);
      try { closeMap(); } catch (e2) {}
      showToast(MSG_UNAVAILABLE);
    }
  }

  function closeMap() {
    try {
      if (map) { try { map.remove(); } catch (e) {} map = null; }
    } catch (e) {}
    markersLayer = null;
    groups = [];
    selectedGroup = null;
    selectedMarker = null;
    try {
      if (modalEl && modalEl.parentNode) modalEl.parentNode.removeChild(modalEl);
    } catch (e) {}
    modalEl = null;
    try { if (document.body) document.body.style.overflow = bodyOverflowBefore; } catch (e) {}
  }

  // Tecla Esc fecha o mapa (no navegador/desktop). No Android, o botão
  // VOLTAR é do app.js — o coordenador pode chamar LuminaMap.closeMap()
  // na cadeia do handleBackButton (ver INTEGRATION-map.md).
  try {
    document.addEventListener('keydown', function (e) {
      if (e && e.key === 'Escape' && isOpen()) closeMap();
    });
  } catch (e) {}

  window.LuminaMap = {
    openMap: openMap,
    closeMap: closeMap,
    isOpen: isOpen,
    countLocated: countLocated,
    groupByPlace: groupByPlace,
    hasLocation: hasLocation
  };
})();

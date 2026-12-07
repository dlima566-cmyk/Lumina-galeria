# Lumina Galeria

Galeria de fotos e vídeos para Android — app **Lumina Galeria** (`com.lumina.galeria`).

App web offline (sem CDN) em `www/`, empacotado com Capacitor 6 para Android.
Tema escuro `#131314` (paleta do Google Fotos dark), em português.

## Layout (estilo Google Fotos, tema escuro)

- **Topo:** barra de busca em pílula ("Pesquisar no Lumina") — tocar abre a
  aba Pesquisa com o campo focado.
- **Memórias:** fileira horizontal de cartões com foto + rótulo ("Há 1 ano",
  mês/ano) a partir das fotos antigas do aparelho; tocar abre o visualizador
  naquela foto. Sem fotos antigas, a seção fica escondida.
- **Navegação inferior fixa:** Fotos, Coleções, Pesquisa e Biblioteca.
- **Fotos:** grade agrupada por data (Hoje / Ontem / mês), com filtro e
  ordenação numa linha compacta.
- **Coleções:** cartões de álbum (pastas do sistema + álbuns do usuário, com
  capa, nome e quantidade) e cartão "Novo álbum"; tocar num álbum filtra a
  grade e volta para Fotos.
- **Pesquisa:** campo grande + atalhos (Fotos, Vídeos, Favoritos, Capturas de
  tela, WhatsApp); o atalho aplica o filtro/busca e vai para Fotos.
- **Biblioteca:** Lixeira (com quantidade), Ocultos, Favoritos e Sobre o
  Lumina (com a versão do app).
- **Botão VOLTAR:** de outra aba, volta para Fotos; em Fotos vale a cadeia
  atual (visualizador → modal → seleção → busca/filtro/álbum → duplo toque
  para sair).

## O que o app faz

- **Acesso real à galeria do sistema (Android):** plugin nativo `LuminaMedia`
  (`native-plugin/LuminaMediaPlugin.java`, registrado na `MainActivity`) lê o
  MediaStore — fotos e vídeos, com nome, data, tamanho, álbum/pasta, resolução
  e duração. Permissões pedidas em runtime: `READ_MEDIA_IMAGES` e
  `READ_MEDIA_VIDEO` (Android 13+) ou `READ_EXTERNAL_STORAGE` (versões antigas).
  **O app carrega todas as fotos e vídeos automaticamente ao abrir**, sem o
  usuário precisar selecionar ou importar nada: verifica a permissão real,
  pede sozinho quando preciso e re-escaneia ao voltar ao primeiro plano. Se o
  Android conceder só acesso parcial (Android 14+, `READ_MEDIA_VISUAL_USER_SELECTED`),
  o app mostra um aviso com botões para permitir todas as mídias ou abrir as
  configurações do app.
- **Importação como fallback (web/PWA):** seletor de arquivos do sistema,
  com arquivos persistidos em IndexedDB.
- Grade com miniaturas e carregamento preguiçoso, indicador de vídeo/duração,
  miniaturas de vídeo (quadro do vídeo, com o selo de duração por cima),
  agrupada por data (Hoje / Ontem / mês) quando ordenada por data.
- Álbuns/pastas do sistema + álbuns criados pelo usuário, busca por nome/data,
  favoritos, ordenação por data/nome/tamanho, filtro fotos/vídeos/todos/favoritos/ocultos.
- Visualizador em tela cheia com zoom de verdade (pinça com dois dedos, toque
  duplo para 2.5x, botões +/−, arrastar quando ampliado — vale também para o
  quadro do vídeo), girar a foto em 90° (só na exibição), apresentação de
  slides (play/pause, 3s por foto), deslizar entre mídias, player de vídeo
  (o vídeo começa a tocar sozinho, com som, ao abrir o visualizador).
  As ações do visualizador (anterior/próxima, girar, ocultar, slides,
  favorito, compartilhar, detalhes, excluir) ficam no menu ⋮ no topo do
  visualizador, em vez de uma barra embaixo do vídeo/foto.
- Seleção múltipla (segurar numa foto para começar), compartilhar, detalhes
  (data, tamanho, resolução/duração). Excluir move para a **Lixeira**: os itens
  ficam 30 dias, podendo ser restaurados, e só depois são apagados de vez
  (aba Biblioteca → Lixeira). Na Lixeira, cada item tem miniatura e pode ser
  aberto no visualizador (deslizando entre os itens da Lixeira). Fotos e vídeos podem ser
  ocultados da grade (Biblioteca → Ocultos, sem apagar o arquivo). Favoritos, álbuns,
  ocultos e Lixeira persistidos localmente.
- **Botão VOLTAR do Android:** volta para a tela anterior em vez de fechar
  o app — de outra aba volta para Fotos; em Fotos fecha o visualizador, depois
  o modal aberto, depois cancela a
  seleção, depois limpa busca/filtro/álbum (um nível por vez). Na grade
  principal, é preciso apertar VOLTAR duas vezes em até 2 segundos para
  sair; um toque só mostra o aviso. (Plugin `@capacitor/app`.)
- **Carregamento rápido:** a grade abre com os ~200 mais recentes e completa
  o resto em lotes em segundo plano; a grade é paginada (~80 por vez, com
  rolagem infinita) e as miniaturas são menores (240px, JPEG 65) com no
  máximo 6 carregando ao mesmo tempo — sem travar a tela.
- **Compartilhar:** abre o seletor do sistema Android (Intent via FileProvider)
  com o arquivo de verdade — o plugin nativo `shareMedia` copia a mídia para
  o cache e gera a URI de conteúdo; importados vão em base64 (até 25 MB).
  O download só acontece se nenhum compartilhamento estiver disponível — e o
  aviso mostra o motivo real da falha. O rodapé da grade mostra a versão do
  app (ex.: v2.1.6) para confirmar qual APK está instalado.
- **Novidades da v2.3.0:** **editor de fotos** no visualizador (menu ⋮ →
  Editar: girar de verdade, espelhar, filtros, brilho/contraste/saturação e
  corte — salva uma cópia na galeria, sem tocar no original); **Cofre**
  (Biblioteca → Cofre: pasta trancada com PIN de 4 dígitos, os itens somem
  da grade, da busca, das Memórias e dos álbuns); **fotos duplicadas**
  (Biblioteca → Fotos duplicadas: encontra cópias iguais e manda as
  repetidas para a Lixeira); **liberar espaço** (Biblioteca → Liberar
  espaço: capturas antigas, vídeos grandes e Lixeira, tudo para a
  Lixeira); **Mapa** (Biblioteca → Mapa: fotos com localização no mapa,
  com marcadores por lugar); **pinça na grade** (dois dedos na grade
  mudam o tamanho das miniaturas, de 2 a 6 colunas). O scan também traz
  latitude/longitude das fotos (com a permissão de localização).

## Rodar na web (teste)

```bash
cd www && python3 -m http.server 8000
# abrir http://localhost:8000/
```

## Gerar o APK

```bash
npm install
npx cap sync android
cd android && ./gradlew assembleDebug
# APK em android/app/build/outputs/apk/debug/app-debug.apk
```

Também há build automático no GitHub Actions (`.github/workflows/build-apk.yml`):
a cada push na `main` ele gera o APK e o publica em `releases/Lumina-Galeria.apk`.

Notas de build:
- Os PNGs de ícone/splash e o `gradle-wrapper.jar` não ficam no repositório:
  os ícones são gerados por `python3 scripts/make-icons.py` (requer Pillow)
  e o Gradle é baixado no CI. Localmente, gere o wrapper com `gradle wrapper`.
- O `index.html` da raiz apenas redireciona para `www/index.html` (o app).

## Instalar no Android

1. Baixe o APK (`app-debug.apk` / `Lumina-Galeria.apk`).
2. No celular, toque no arquivo e permita **“Instalar apps desconhecidos”**
   quando o Android pedir.
3. Abra o **Lumina Galeria** e, quando o Android perguntar, escolha
   **"Permitir tudo"** (acesso a todas as fotos e vídeos). O app carrega tudo
   sozinho. Se você escolheu antes só algumas fotos, o app mostra um aviso
   no topo para liberar o acesso total.

## Limitações conhecidas

- No Android 10+, excluir uma foto/vídeo do sistema pode exigir confirmação
  do usuário: o app abre o diálogo do próprio Android (um só diálogo para
  esvaziar a Lixeira toda) e só exclui o que for confirmado. Se você
  cancelar, os arquivos continuam na Lixeira.
- O APK gerado aqui é **debug** (não assinado para a Play Store). Para publicar
  na Play Store é preciso gerar um APK/AAB release assinado.
- Na web/PWA, o app só vê os arquivos que você importar; o acesso total à
  galeria do sistema só existe no APK Android.

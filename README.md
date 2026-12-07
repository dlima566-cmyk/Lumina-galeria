# Lumina Galeria

Galeria de fotos e vídeos para Android — app **Lumina Galeria** (`com.lumina.galeria`).

App web offline (sem CDN) em `www/`, empacotado com Capacitor 6 para Android.
Tema escuro `#090B10`, em português.

## O que o app faz

- **Acesso real à galeria do sistema (Android):** plugin nativo `LuminaMedia`
  (`native-plugin/LuminaMediaPlugin.java`, registrado na `MainActivity`) lê o
  MediaStore — fotos e vídeos, com nome, data, tamanho, álbum/pasta, resolução
  e duração. Permissões pedidas em runtime: `READ_MEDIA_IMAGES` e
  `READ_MEDIA_VIDEO` (Android 13+) ou `READ_EXTERNAL_STORAGE` (versões antigas).
- **Importação como fallback (web/PWA):** seletor de arquivos do sistema,
  com arquivos persistidos em IndexedDB.
- Grade com miniaturas e carregamento preguiçoso, indicador de vídeo/duração.
- Álbuns/pastas do sistema + álbuns criados pelo usuário, busca por nome/data,
  favoritos, ordenação por data/nome/tamanho, filtro fotos/vídeos/todos.
- Visualizador em tela cheia com zoom (pinça e botões), deslizar entre mídias,
  player de vídeo.
- Seleção múltipla, compartilhar, excluir, detalhes (data, tamanho,
  resolução/duração). Favoritos e álbuns persistidos localmente.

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
3. Abra o **Lumina Galeria** e permita o acesso a **Fotos e vídeos**
   quando solicitado. Sem essa permissão, use o botão **Importar**.

## Limitações conhecidas

- No Android 10+, excluir uma foto/vídeo do sistema pode exigir confirmação
  do usuário no próprio Android — o app avisa quando isso acontece.
- O APK gerado aqui é **debug** (não assinado para a Play Store). Para publicar
  na Play Store é preciso gerar um APK/AAB release assinado.
- Na web/PWA, o app só vê os arquivos que você importar; o acesso total à
  galeria do sistema só existe no APK Android.

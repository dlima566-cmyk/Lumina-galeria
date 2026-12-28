package com.lumina.galeria;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.app.WallpaperManager;
import android.content.Context;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.Looper;
import java.util.Arrays;
import java.util.concurrent.Executor;
import android.app.PendingIntent;
import android.app.RecoverableSecurityException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.IntentSender;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.media.MediaMuxer;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Size;
import android.webkit.MimeTypeMap;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.ByteBuffer;
import java.util.HashMap;
import java.util.Map;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * LuminaMedia — acesso real à galeria do Android via MediaStore.
 * - listMedia: lista fotos e vídeos com metadados (nome, data, tamanho, álbum, duração).
 *   Aceita limit/offset para o scan progressivo (primeiro os mais recentes,
 *   o resto em lotes em segundo plano) e devolve hasMore.
 * - getThumbnail: miniatura JPEG em base64 (loadThumbnail, API 29+; sem miniatura em APIs antigas).
 *   Padrão 240px / qualidade 65 para a grade ser rápida; o visualizador usa o arquivo original.
 * - getFile: copia o arquivo para o cache do app e devolve o caminho (para o WebView abrir).
 * - saveEditedImage: salva uma imagem editada (base64 JPEG) na galeria, em
 *   Pictures/Lumina, via MediaStore (API 29+, com IS_PENDING) ou arquivo
 *   direto + MediaScanner (API < 29). Resolve {uri, name}.
 * - shareMedia: compartilha via seletor do sistema (ACTION_SEND / ACTION_SEND_MULTIPLE
 *   com FileProvider): URIs do MediaStore são copiadas para o cache e itens
 *   importados chegam em base64 — sem depender da Web Share API, que não
 *   existe no WebView do Android com arquivos.
 * - deleteMedia: exclui via MediaStore. No Android 10+, quando o sistema exige
 *   confirmação, abre o diálogo real do Android (RecoverableSecurityException)
 *   e só resolve depois da resposta do usuário — nada de "confirme no sistema"
 *   sem tela nenhuma.
 * - saveMediaFile (2.6.0): salva arquivo novo (GIF/colagem) na galeria.
 * - setWallpaper (2.6.0): papel de parede inicial/bloqueio/ambas.
 * - biometricStatus/authenticateBiometric (2.6.0): digital do Cofre
 *   via BiometricPrompt do framework (API 28+), sem dependência nova.
 * - deleteMediaBatch: exclui vários itens de uma vez; no Android 11+ (API 30)
 *   usa MediaStore.createDeleteRequest — UM único diálogo do sistema para
 *   todos os arquivos. Em APIs antigas, tenta excluir direto e pede
 *   confirmação por arquivo só para os que exigirem.
 * - getMediaPermissionState: devolve o estado REAL das permissões (granted / limited / denied).
 * - openSettings: abre as configurações do app para o usuário liberar o acesso total.
 *
 * Nomes dos métodos próprios são distintos dos da classe base do Capacitor
 * (Plugin já define checkPermissions/requestPermissions/hasPermission): usar
 * os mesmos nomes aqui faria o bridge do Capacitor chamar a implementação
 * da base — que devolve outro formato — em vez da nossa.
 *
 * Permissões em runtime: READ_MEDIA_IMAGES / READ_MEDIA_VIDEO (API 33+)
 * ou READ_EXTERNAL_STORAGE (API <= 32). No Android 14 (API 34+) o sistema pode
 * conceder acesso PARCIAL: nesse caso READ_MEDIA_VISUAL_USER_SELECTED fica
 * concedida e o MediaStore só devolve as mídias selecionadas — o app detecta
 * isso como "limited" e pede o acesso total.
 *
 * A localização (latitude/longitude) das mídias só vem no scan quando a
 * permissão ACCESS_MEDIA_LOCATION está concedida (Android 10+); sem ela,
 * lat/lng voltam 0.0 e o resto funciona normalmente — o JS não pode quebrar
 * se o usuário negar essa permissão.
 *
 * A consulta ao MediaStore NÃO usa LIMIT no sortOrder: alguns aparelhos /
 * versões do Android rejeitam "… DESC LIMIT n" no ContentResolver.query e o
 * cursor volta nulo/vazio. O limite é aplicado no loop Java.
 */
@CapacitorPlugin(
    name = "LuminaMedia",
    // Códigos de retorno do diálogo de confirmação de exclusão do Android:
    // o Bridge roteia o resultado para handleOnActivityResult() pelo código.
    // (Na anotação vão os literais: a anotação não pode referenciar as
    // constantes da própria classe. 9001 = REQUEST_DELETE_BATCH,
    // 9002 = REQUEST_DELETE_SINGLE — mantenha os dois lados iguais.)
    requestCodes = { 9001, 9002 },
    permissions = {
        @Permission(alias = "mediaImages", strings = { Manifest.permission.READ_MEDIA_IMAGES }),
        @Permission(alias = "mediaVideo", strings = { Manifest.permission.READ_MEDIA_VIDEO }),
        @Permission(alias = "mediaVisualUserSelected", strings = { Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED }),
        @Permission(alias = "mediaLocation", strings = { Manifest.permission.ACCESS_MEDIA_LOCATION }),
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class LuminaMediaPlugin extends Plugin {

    // Confirmação de exclusão do Android (diálogo do sistema): um PluginCall
    // só pode ser resolvido uma vez, então guardamos o call pendente e o
    // resolvemos em handleOnActivityResult(), quando o usuário responde.
    private static final int REQUEST_DELETE_BATCH = 9001;
    private static final int REQUEST_DELETE_SINGLE = 9002;
    private static final int DELETE_MODE_NONE = 0;
    private static final int DELETE_MODE_SINGLE = 1;
    private static final int DELETE_MODE_BATCH = 2;
    private static final int DELETE_MODE_BATCH_LEGACY = 3;
    private PluginCall pendingDeleteCall;
    private int pendingDeleteMode = DELETE_MODE_NONE;
    private int pendingDeleteTotal;
    private int pendingDeleteCount;
    private ArrayList<Uri> pendingDeleteUris; // lote API <30: URIs ainda aguardando confirmação
    private ArrayList<String> pendingDeleteUriStrings; // lote API 30+: URIs como vieram do JS (eco exato no resultado)
    private ArrayList<String> pendingDeletedUris; // URIs já excluídas de fato (para o JS remover só essas)
    private Uri pendingSingleUri;

    private boolean isPermissionGranted(String permission) {
        // API do framework (sem androidx): evita depender de androidx.core
        // no classpath de compilação do módulo :app.
        return getContext().checkSelfPermission(permission)
                == PackageManager.PERMISSION_GRANTED;
    }

    /** Estado real das permissões de mídia neste momento. */
    private JSObject permissionState() {
        boolean images = false;
        boolean video = false;
        boolean storage = false;
        boolean userSelected = false;
        if (Build.VERSION.SDK_INT >= 33) {
            images = isPermissionGranted(Manifest.permission.READ_MEDIA_IMAGES);
            video = isPermissionGranted(Manifest.permission.READ_MEDIA_VIDEO);
        } else {
            storage = isPermissionGranted(Manifest.permission.READ_EXTERNAL_STORAGE);
        }
        if (Build.VERSION.SDK_INT >= 34) {
            userSelected = isPermissionGranted(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED);
        }
        boolean location = false;
        if (Build.VERSION.SDK_INT >= 29) {
            location = isPermissionGranted(Manifest.permission.ACCESS_MEDIA_LOCATION);
        }
        boolean fullGranted = (Build.VERSION.SDK_INT >= 33) ? (images && video) : storage;
        // Android 14+: acesso parcial = usuário escolheu só algumas fotos/vídeos.
        boolean limited = !fullGranted && userSelected;
        String state = fullGranted ? "granted" : (limited ? "limited" : "denied");
        JSObject ret = new JSObject();
        ret.put("state", state);
        ret.put("granted", fullGranted);
        ret.put("limited", limited);
        ret.put("denied", !fullGranted && !limited);
        ret.put("images", images);
        ret.put("video", video);
        ret.put("storage", storage);
        ret.put("userSelected", userSelected);
        ret.put("location", location);
        return ret;
    }

    /** Nome distinto do método da base (Plugin.checkPermissions) — ver javadoc da classe. */
    @PluginMethod
    public void getMediaPermissionState(PluginCall call) {
        call.resolve(permissionState());
    }

    /** Nome distinto do método da base (Plugin.requestPermissions) — ver javadoc da classe. */
    @PluginMethod
    public void requestMediaPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33) {
            // ACCESS_MEDIA_LOCATION junto com as de mídia: sem ela o scan
            // volta sem lat/lng (0.0). Se o usuário negar só ela, o resto
            // continua funcionando — o callback resolve o estado real.
            requestPermissionForAliases(new String[]{"mediaImages", "mediaVideo", "mediaLocation"}, call, "permCallback");
        } else if (Build.VERSION.SDK_INT >= 29) {
            requestPermissionForAliases(new String[]{"storage", "mediaLocation"}, call, "permCallback");
        } else {
            requestPermissionForAlias("storage", call, "permCallback");
        }
    }

    @PermissionCallback
    private void permCallback(PluginCall call) {
        // Devolve o estado REAL após o diálogo do sistema — nunca "granted" fixo.
        // O diálogo do Android 13/14 pode resultar em acesso total, limitado ou negado.
        call.resolve(permissionState());
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            JSObject ret = new JSObject();
            ret.put("opened", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Não foi possível abrir as configurações: " + e.getMessage());
        }
    }

    @PluginMethod
    public void listMedia(PluginCall call) {
        int limit = call.getInt("limit", 2000);
        if (limit <= 0) limit = 2000;
        // Paginação (scan progressivo): offset pula as primeiras N mídias de
        // cada coleção, para o app mostrar os mais recentes primeiro e buscar
        // o resto em lotes em segundo plano, sem re-ler tudo a cada lote.
        int offset = call.getInt("offset", 0);
        if (offset < 0) offset = 0;
        JSArray out = new JSArray();
        List<String> errors = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        ContentResolver cr = getContext().getContentResolver();
        // Fotos e vídeos nas coleções próprias do MediaStore.
        int imagesCount = queryCollection(cr, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image", limit, offset, out, seen, errors);
        int videosCount = queryCollection(cr, MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "video", limit, offset, out, seen, errors);
        int filesCount = 0;
        boolean fallbackUsed = false;
        if (offset == 0 && out.length() == 0) {
            // Fallback: alguns aparelhos devolvem cursor vazio nas coleções
            // Images/Video mas respondem via MediaStore.Files.
            fallbackUsed = true;
            filesCount = queryFilesFallback(cr, limit * 2, 0, out, seen, errors);
        }
        // Alguma coleção bateu no limite da janela: pode haver mais lotes.
        boolean hasMore = imagesCount >= limit || videosCount >= limit || filesCount >= limit;
        JSObject ret = new JSObject();
        ret.put("items", out);
        ret.put("total", out.length());
        ret.put("hasMore", hasMore);
        ret.put("imagesCount", imagesCount);
        ret.put("videosCount", videosCount);
        ret.put("filesCount", filesCount);
        ret.put("fallbackUsed", fallbackUsed);
        JSArray errArr = new JSArray();
        for (String e : errors) errArr.put(e);
        ret.put("errors", errArr);
        call.resolve(ret);
    }

    /** Consulta uma coleção do MediaStore. Devolve quantos itens adicionou.
     *  O sort NÃO leva LIMIT (rejeitado em alguns aparelhos) — o limite é
     *  aplicado no loop. Erros são registrados em {@code errors}, nunca engolidos. */
    private int queryCollection(ContentResolver cr, Uri collection, String type, int limit, int offset, JSArray out, Set<String> seen, List<String> errors) {
        // path (2.6.0, filtros por origem): RELATIVE_PATH no Android 10+,
        // caminho absoluto (_data) nos anteriores. Pedir a coluna errada
        // para a versão derrubaria a consulta inteira.
        String pathColumn = Build.VERSION.SDK_INT >= 29
                ? MediaStore.MediaColumns.RELATIVE_PATH
                : MediaStore.MediaColumns.DATA;
        List<String> cols = new ArrayList<>(Arrays.asList(
                MediaStore.MediaColumns._ID,
                MediaStore.MediaColumns.DISPLAY_NAME,
                MediaStore.MediaColumns.MIME_TYPE,
                MediaStore.MediaColumns.SIZE,
                MediaStore.MediaColumns.DATE_TAKEN,
                MediaStore.MediaColumns.DATE_ADDED,
                MediaStore.MediaColumns.WIDTH,
                MediaStore.MediaColumns.HEIGHT,
                MediaStore.MediaColumns.BUCKET_DISPLAY_NAME,
                pathColumn));
        if ("image".equals(type)) {
            cols.add(MediaStore.Images.Media.LATITUDE);
            cols.add(MediaStore.Images.Media.LONGITUDE);
        } else {
            cols.add(MediaStore.Video.Media.DURATION);
            cols.add(MediaStore.Video.Media.LATITUDE);
            cols.add(MediaStore.Video.Media.LONGITUDE);
        }
        String[] projection = cols.toArray(new String[0]);
        String sort = MediaStore.MediaColumns.DATE_ADDED + " DESC";
        int added = 0;
        int skipped = 0;
        try (Cursor c = cr.query(collection, projection, null, null, sort)) {
            if (c == null) {
                errors.add(type + ": cursor nulo");
                return 0;
            }
            int idCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns._ID);
            int nameCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME);
            int mimeCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.MIME_TYPE);
            int sizeCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE);
            int takenCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_TAKEN);
            int addedCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_ADDED);
            int wCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.WIDTH);
            int hCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.HEIGHT);
            int bucketCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.BUCKET_DISPLAY_NAME);
            int pathCol = c.getColumnIndex(Build.VERSION.SDK_INT >= 29
                    ? MediaStore.MediaColumns.RELATIVE_PATH : MediaStore.MediaColumns.DATA);
            int durCol = "video".equals(type) ? c.getColumnIndexOrThrow(MediaStore.Video.Media.DURATION) : -1;
            // Localização: coluna pode não existir em alguns aparelhos — usa
            // getColumnIndex (>= 0) e nunca deixa o scan quebrar por isso.
            int latCol = c.getColumnIndex("image".equals(type) ? MediaStore.Images.Media.LATITUDE : MediaStore.Video.Media.LATITUDE);
            int lngCol = c.getColumnIndex("image".equals(type) ? MediaStore.Images.Media.LONGITUDE : MediaStore.Video.Media.LONGITUDE);
            while (c.moveToNext() && added < limit) {
                long id = c.getLong(idCol);
                String key = type + ":" + id;
                if (seen.contains(key)) continue;
                seen.add(key);
                // Paginação: pula as primeiras `offset` mídias desta coleção.
                if (skipped < offset) { skipped++; continue; }
                Uri uri = ContentUris.withAppendedId(collection, id);
                JSObject o = new JSObject();
                o.put("id", String.valueOf(id));
                o.put("uri", uri.toString());
                o.put("name", c.getString(nameCol));
                o.put("mimeType", c.getString(mimeCol));
                o.put("type", type);
                o.put("size", c.getLong(sizeCol));
                long taken = c.getLong(takenCol);
                long addedTs = c.getLong(addedCol);
                o.put("dateTaken", taken > 0 ? taken : addedTs * 1000L);
                o.put("dateAdded", addedTs);
                o.put("width", c.getInt(wCol));
                o.put("height", c.getInt(hCol));
                o.put("album", c.getString(bucketCol));
                o.put("path", pathCol >= 0 ? c.getString(pathCol) : "");
                // Sem ACCESS_MEDIA_LOCATION (ou sem GPS na foto), o MediaStore
                // devolve 0.0 — o JS trata como "sem localização".
                double lat = 0.0, lng = 0.0;
                if (latCol >= 0) { try { lat = c.getDouble(latCol); } catch (Exception ignored) {} }
                if (lngCol >= 0) { try { lng = c.getDouble(lngCol); } catch (Exception ignored) {} }
                o.put("lat", lat);
                o.put("lng", lng);
                if (durCol >= 0) o.put("duration", c.getLong(durCol) / 1000.0);
                out.put(o);
                added++;
            }
        } catch (Exception e) {
            errors.add(type + ": " + String.valueOf(e));
        }
        return added;
    }

    /** Fallback via MediaStore.Files quando Images/Video voltam vazios. */
    private int queryFilesFallback(ContentResolver cr, int limit, int offset, JSArray out, Set<String> seen, List<String> errors) {
        String[] projection = new String[]{
            MediaStore.Files.FileColumns._ID,
            MediaStore.Files.FileColumns.DISPLAY_NAME,
            MediaStore.Files.FileColumns.MIME_TYPE,
            MediaStore.Files.FileColumns.SIZE,
            MediaStore.Files.FileColumns.DATE_TAKEN,
            MediaStore.Files.FileColumns.DATE_ADDED,
            MediaStore.Files.FileColumns.WIDTH,
            MediaStore.Files.FileColumns.HEIGHT,
            MediaStore.Files.FileColumns.DURATION,
            // FileColumns/MediaColumns não definem LATITUDE/LONGITUDE (só
            // Images.ImageColumns e Video.VideoColumns as têm); o nome da
            // coluna subjacente na tabela Files é o mesmo: "latitude".
            "latitude",
            "longitude",
            MediaStore.Files.FileColumns.BUCKET_DISPLAY_NAME,
            MediaStore.Files.FileColumns.MEDIA_TYPE,
            Build.VERSION.SDK_INT >= 29
                    ? MediaStore.MediaColumns.RELATIVE_PATH
                    : MediaStore.MediaColumns.DATA
        };
        String selection = MediaStore.Files.FileColumns.MEDIA_TYPE + "=? OR "
                + MediaStore.Files.FileColumns.MEDIA_TYPE + "=?";
        String[] selectionArgs = new String[]{
            String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE),
            String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO)
        };
        String sort = MediaStore.Files.FileColumns.DATE_ADDED + " DESC";
        int added = 0;
        int skipped = 0;
        try (Cursor c = cr.query(MediaStore.Files.getContentUri("external"), projection, selection, selectionArgs, sort)) {
            if (c == null) {
                errors.add("files: cursor nulo");
                return 0;
            }
            int idCol = c.getColumnIndex(MediaStore.Files.FileColumns._ID);
            int nameCol = c.getColumnIndex(MediaStore.Files.FileColumns.DISPLAY_NAME);
            int mimeCol = c.getColumnIndex(MediaStore.Files.FileColumns.MIME_TYPE);
            int sizeCol = c.getColumnIndex(MediaStore.Files.FileColumns.SIZE);
            int takenCol = c.getColumnIndex(MediaStore.Files.FileColumns.DATE_TAKEN);
            int addedCol = c.getColumnIndex(MediaStore.Files.FileColumns.DATE_ADDED);
            int wCol = c.getColumnIndex(MediaStore.Files.FileColumns.WIDTH);
            int hCol = c.getColumnIndex(MediaStore.Files.FileColumns.HEIGHT);
            int durCol = c.getColumnIndex(MediaStore.Files.FileColumns.DURATION);
            int bucketCol = c.getColumnIndex(MediaStore.Files.FileColumns.BUCKET_DISPLAY_NAME);
            int mediaTypeCol = c.getColumnIndex(MediaStore.Files.FileColumns.MEDIA_TYPE);
            int latCol = c.getColumnIndex("latitude");
            int lngCol = c.getColumnIndex("longitude");
            int pathCol = c.getColumnIndex(Build.VERSION.SDK_INT >= 29
                    ? MediaStore.MediaColumns.RELATIVE_PATH : MediaStore.MediaColumns.DATA);
            if (idCol < 0 || mediaTypeCol < 0) {
                errors.add("files: colunas _ID/MEDIA_TYPE ausentes");
                return 0;
            }
            while (c.moveToNext() && added < limit) {
                long id = c.getLong(idCol);
                int mediaType = c.getInt(mediaTypeCol);
                String type = mediaType == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO ? "video" : "image";
                String key = type + ":" + id;
                if (seen.contains(key)) continue;
                seen.add(key);
                if (skipped < offset) { skipped++; continue; }
                Uri collection = "video".equals(type)
                        ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                        : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                Uri uri = ContentUris.withAppendedId(collection, id);
                JSObject o = new JSObject();
                o.put("id", String.valueOf(id));
                o.put("uri", uri.toString());
                o.put("name", nameCol >= 0 ? c.getString(nameCol) : null);
                o.put("mimeType", mimeCol >= 0 ? c.getString(mimeCol) : "");
                o.put("type", type);
                o.put("size", sizeCol >= 0 ? c.getLong(sizeCol) : 0);
                long taken = takenCol >= 0 ? c.getLong(takenCol) : 0;
                long addedTs = addedCol >= 0 ? c.getLong(addedCol) : 0;
                o.put("dateTaken", taken > 0 ? taken : addedTs * 1000L);
                o.put("dateAdded", addedTs);
                o.put("width", wCol >= 0 ? c.getInt(wCol) : 0);
                o.put("height", hCol >= 0 ? c.getInt(hCol) : 0);
                o.put("album", bucketCol >= 0 ? c.getString(bucketCol) : null);
                o.put("path", pathCol >= 0 ? c.getString(pathCol) : "");
                double lat = 0.0, lng = 0.0;
                if (latCol >= 0) { try { lat = c.getDouble(latCol); } catch (Exception ignored) {} }
                if (lngCol >= 0) { try { lng = c.getDouble(lngCol); } catch (Exception ignored) {} }
                o.put("lat", lat);
                o.put("lng", lng);
                if ("video".equals(type) && durCol >= 0) o.put("duration", c.getLong(durCol) / 1000.0);
                out.put(o);
                added++;
            }
        } catch (Exception e) {
            errors.add("files: " + String.valueOf(e));
        }
        return added;
    }

    @PluginMethod
    public void getThumbnail(PluginCall call) {
        String uriStr = call.getString("uri");
        // Miniatura da grade: 240px e JPEG 65 por padrão (antes 360px/72).
        // Menor e mais leve = grade abre mais rápido; o visualizador usa o
        // arquivo original (getFile), não a miniatura.
        int width = call.getInt("width", 240);
        if (width <= 0) width = 240;
        int quality = call.getInt("quality", 65);
        if (quality <= 0 || quality > 100) quality = 65;
        if (uriStr == null) { call.reject("uri ausente"); return; }
        try {
            Uri uri = Uri.parse(uriStr);
            Bitmap bmp = null;
            if (Build.VERSION.SDK_INT >= 29) {
                try {
                    bmp = getContext().getContentResolver().loadThumbnail(uri, new Size(width, width), null);
                } catch (Exception ignored) {
                    // Cai para o fallback com MediaMetadataRetriever abaixo.
                }
            }
            if (bmp == null) {
                // Fallback: loadThumbnail falha/devolve nulo em alguns vídeos
                // (e em fotos sem miniatura) — extrai um quadro do arquivo.
                bmp = frameFallback(uri, width);
            }
            if (bmp == null) { call.reject("Não foi possível gerar a miniatura"); return; }
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, quality, baos);
            bmp.recycle();
            JSObject ret = new JSObject();
            ret.put("base64", Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Não foi possível gerar a miniatura: " + e.getMessage());
        }
    }

    /** Quadro de vídeo (ou imagem) via MediaMetadataRetriever, reduzido para
     *  o width pedido, quando o loadThumbnail não devolve nada. Em vídeos,
     *  pega o quadro de ~1s (ou o primeiro, se o vídeo for mais curto). */
    private Bitmap frameFallback(Uri uri, int width) {
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(getContext(), uri);
            Bitmap frame = retriever.getFrameAtTime(1000000L, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
            if (frame == null) frame = retriever.getFrameAtTime(0, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
            if (frame == null) return null;
            int w = frame.getWidth(), h = frame.getHeight();
            if (w <= 0 || h <= 0) { frame.recycle(); return null; }
            float scale = Math.min((float) width / w, (float) width / h);
            if (scale >= 1f) return frame; // já é pequeno: usa como está
            Bitmap scaled = Bitmap.createScaledBitmap(frame, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), true);
            frame.recycle();
            return scaled;
        } catch (Exception e) {
            return null;
        } finally {
            try { retriever.release(); } catch (Exception ignored) {}
        }
    }

    @PluginMethod
    public void getFile(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null) { call.reject("uri ausente"); return; }
        try {
            Uri uri = Uri.parse(uriStr);
            String name = "lumina-" + System.currentTimeMillis() + "-" + Math.abs(uriStr.hashCode());
            String ext = "";
            String mime = getContext().getContentResolver().getType(uri);
            if (mime != null && mime.contains("video")) ext = ".mp4";
            else if (mime != null && mime.contains("png")) ext = ".png";
            else ext = ".jpg";
            File outFile = new File(getContext().getCacheDir(), name + ext);
            try (InputStream in = getContext().getContentResolver().openInputStream(uri);
                 OutputStream out = new FileOutputStream(outFile)) {
                if (in == null) { call.reject("Não foi possível abrir o arquivo"); return; }
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            }
            JSObject ret = new JSObject();
            ret.put("path", outFile.getAbsolutePath());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Não foi possível copiar o arquivo: " + e.getMessage());
        }
    }

    /**
     * Salva uma imagem editada (base64 JPEG) na galeria, em Pictures/Lumina.
     * Recebe {base64, name}. Resolve {uri, name} com a content:// da imagem
     * salva. Nome ausente vira "Lumina editada <timestamp>.jpg".
     * API 29+: insert no MediaStore com IS_PENDING=1 durante a escrita e
     * 0 ao final (a foto só aparece na galeria depois de pronta).
     * API < 29: escreve o arquivo direto em Pictures/Lumina e avisa o
     * MediaScanner para a foto aparecer na galeria.
     */
    @PluginMethod
    public void saveEditedImage(PluginCall call) {
        String base64 = call.getString("base64");
        String name = call.getString("name");
        if (base64 == null || base64.trim().isEmpty()) {
            call.reject("Imagem vazia: nenhum dado para salvar");
            return;
        }
        if (name == null || name.trim().isEmpty()) {
            name = "Lumina editada " + System.currentTimeMillis() + ".jpg";
        }
        // Nome seguro e sempre .jpg (a imagem editada chega como JPEG).
        String safe = sanitizeShareName(name);
        int dot = safe.lastIndexOf('.');
        if (dot > 0 && safe.length() - dot <= 5) safe = safe.substring(0, dot) + ".jpg";
        else safe = safe + ".jpg";
        byte[] data;
        try {
            data = Base64.decode(base64, Base64.DEFAULT);
        } catch (Exception e) {
            call.reject("Imagem inválida: não foi possível decodificar: " + e.getMessage());
            return;
        }
        if (data.length == 0) {
            call.reject("Imagem vazia: nenhum dado para salvar");
            return;
        }
        try {
            Uri savedUri;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
                values.put(MediaStore.MediaColumns.MIME_TYPE, "image/jpeg");
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, "Pictures/Lumina");
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                ContentResolver cr = getContext().getContentResolver();
                Uri uri = cr.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (uri == null) {
                    call.reject("Não foi possível salvar a imagem na galeria");
                    return;
                }
                try (OutputStream out = cr.openOutputStream(uri)) {
                    if (out == null) {
                        try { cr.delete(uri, null, null); } catch (Exception ignored) {}
                        call.reject("Não foi possível salvar a imagem na galeria");
                        return;
                    }
                    out.write(data);
                } catch (Exception e) {
                    // Escrita falhou: remove o registro vazio do MediaStore.
                    try { cr.delete(uri, null, null); } catch (Exception ignored) {}
                    throw e;
                }
                values.clear();
                values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                cr.update(uri, values, null, null);
                savedUri = uri;
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "Lumina");
                if (!dir.exists() && !dir.mkdirs()) {
                    call.reject("Não foi possível criar a pasta Lumina na galeria");
                    return;
                }
                File file = new File(dir, safe);
                int n = 1;
                while (file.exists()) {
                    file = new File(dir, safe.substring(0, safe.length() - 4) + "-" + (n++) + ".jpg");
                }
                try (OutputStream out = new FileOutputStream(file)) {
                    out.write(data);
                }
                MediaScannerConnection.scanFile(getContext(), new String[]{file.getAbsolutePath()}, new String[]{"image/jpeg"}, null);
                savedUri = Uri.fromFile(file);
            }
            JSObject ret = new JSObject();
            ret.put("uri", savedUri.toString());
            ret.put("name", safe);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Não foi possível salvar a imagem editada: " + e.getMessage());
        }
    }

    /**
     * Cortar vídeo (v2.5.0): remux sem recodificar (MediaExtractor ->
     * MediaMuxer) do trecho [startMs, endMs] para uma CÓPIA nova em
     * Movies/Lumina. O original nunca é alterado. Recebe
     * {uri, startMs, endMs, keepAudio, name}; resolve {uri, name}.
     * O corte começa no quadro-chave anterior ao início pedido (limite
     * do remux sem recodificar) — o JS avisa isso na tela. Formatos que
     * o muxer MP4 não aceita (ex.: vídeo não-H.264) rejeitam com o
     * motivo, sem salvar arquivo quebrado. Roda em thread própria para
     * não travar a ponte do Capacitor em vídeos longos.
     */
    @PluginMethod
    public void trimVideo(final PluginCall call) {
        final String uriStr = call.getString("uri");
        /* NÃO usar call.getLong aqui: o PluginCall.getLong do Capacitor só
           devolve o valor se ele for instanceof Long, mas número inteiro
           vindo do JS chega do org.json como Integer — getLong devolvia o
           default 0 para startMs E endMs, e todo corte caía em "trecho
           inválido" no aparelho (bug v2.7.3). Ler como Number coage
           Integer/Long/Double corretamente. */
        final long startMs = numberLong(call, "startMs", 0L);
        final long endMs = numberLong(call, "endMs", 0L);
        final boolean keepAudio = Boolean.TRUE.equals(call.getBoolean("keepAudio", true));
        String name = call.getString("name");
        if (uriStr == null || uriStr.isEmpty()) { call.reject("uri ausente"); return; }
        if (endMs <= startMs) {
            call.reject("Trecho inválido: o fim (" + endMs + " ms) precisa ser depois do início (" + startMs + " ms)");
            return;
        }
        if (name == null || name.trim().isEmpty()) name = "Lumina cortado " + System.currentTimeMillis() + ".mp4";
        String safe = sanitizeShareName(name);
        int dot = safe.lastIndexOf('.');
        if (dot > 0 && safe.length() - dot <= 5) safe = safe.substring(0, dot) + ".mp4";
        else safe = safe + ".mp4";
        final String outName = safe;
        new Thread(() -> {
            MediaExtractor extractor = new MediaExtractor();
            MediaMuxer muxer = null;
            File tmp = null;
            try {
                Uri uri = Uri.parse(uriStr);
                extractor.setDataSource(getContext(), uri, null);
                int trackCount = extractor.getTrackCount();
                Map<Integer, Integer> trackMap = new HashMap<>();
                int rotation = 0;
                // Primeiro descobre as trilhas; o muxer só é criado depois,
                // já sabendo se há vídeo (sem vídeo não há o que cortar).
                java.util.List<Integer> wanted = new ArrayList<>();
                boolean hasVideo = false;
                for (int i = 0; i < trackCount; i++) {
                    MediaFormat format = extractor.getTrackFormat(i);
                    String mime = format.getString(MediaFormat.KEY_MIME);
                    if (mime == null) continue;
                    if (mime.startsWith("video/")) { wanted.add(i); hasVideo = true; }
                    else if (mime.startsWith("audio/") && keepAudio) wanted.add(i);
                }
                if (!hasVideo) { call.reject("Este arquivo não tem trilha de vídeo para cortar"); return; }
                tmp = new File(getContext().getCacheDir(), "lumina-trim-" + System.currentTimeMillis() + ".mp4");
                muxer = new MediaMuxer(tmp.getAbsolutePath(), MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
                for (int i : wanted) {
                    MediaFormat format = extractor.getTrackFormat(i);
                    if (format.containsKey(MediaFormat.KEY_ROTATION)) {
                        rotation = format.getInteger(MediaFormat.KEY_ROTATION);
                    }
                    int muxTrack = muxer.addTrack(format);
                    trackMap.put(i, muxTrack);
                    extractor.selectTrack(i);
                }
                if (rotation != 0) muxer.setOrientationHint(rotation);
                long startUs = Math.max(0, startMs * 1000L);
                long endUs = endMs * 1000L;
                extractor.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
                muxer.start();
                ByteBuffer buffer = ByteBuffer.allocate(1024 * 1024);
                MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
                long offsetUs = -1;
                int written = 0;
                while (true) {
                    int track = extractor.getSampleTrackIndex();
                    if (track < 0) break;
                    long sampleTime = extractor.getSampleTime();
                    if (sampleTime > endUs) break;
                    Integer muxTrack = trackMap.get(track);
                    if (muxTrack == null) { extractor.advance(); continue; }
                    buffer.clear();
                    int size = extractor.readSampleData(buffer, 0);
                    if (size < 0) break;
                    if (offsetUs < 0) offsetUs = sampleTime;
                    info.offset = 0;
                    info.size = size;
                    info.presentationTimeUs = Math.max(0, sampleTime - offsetUs);
                    int flags = extractor.getSampleFlags();
                    info.flags = (flags & MediaExtractor.SAMPLE_FLAG_SYNC) != 0
                            ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0;
                    muxer.writeSampleData(muxTrack, buffer, info);
                    written++;
                    extractor.advance();
                }
                try { muxer.stop(); } catch (Exception ignored) {}
                muxer.release(); muxer = null;
                if (written == 0 || tmp.length() == 0) {
                    call.reject("Nenhum trecho foi cortado (início depois do fim do vídeo?)");
                    return;
                }
                Uri savedUri = saveVideoCopy(tmp, outName);
                JSObject ret = new JSObject();
                ret.put("uri", savedUri.toString());
                ret.put("name", outName);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Não foi possível cortar o vídeo: " + e.getMessage());
            } finally {
                try { extractor.release(); } catch (Exception ignored) {}
                if (muxer != null) { try { muxer.release(); } catch (Exception ignored) {} }
                if (tmp != null && tmp.exists()) { try { tmp.delete(); } catch (Exception ignored) {} }
            }
        }, "lumina-trim").start();
    }

    /** Copia o MP4 cortado para Movies/Lumina via MediaStore (API 29+,
     *  com IS_PENDING) ou arquivo direto + MediaScanner (API < 29). */
    private Uri saveVideoCopy(File src, String name) throws Exception {
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, "Movies/Lumina");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            ContentResolver cr = getContext().getContentResolver();
            Uri uri = cr.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new Exception("MediaStore recusou o vídeo cortado");
            try (InputStream in = new FileInputStream(src);
                 OutputStream out = cr.openOutputStream(uri)) {
                if (out == null) throw new Exception("Não foi possível escrever o vídeo cortado");
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
            } catch (Exception e) {
                try { cr.delete(uri, null, null); } catch (Exception ignored) {}
                throw e;
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, values, null, null);
            return uri;
        }
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), "Lumina");
        if (!dir.exists() && !dir.mkdirs()) throw new Exception("Não foi possível criar a pasta Lumina em Movies");
        File file = new File(dir, name);
        int n = 1;
        while (file.exists()) {
            file = new File(dir, name.substring(0, name.length() - 4) + "-" + (n++) + ".mp4");
        }
        try (InputStream in = new FileInputStream(src);
             OutputStream out = new FileOutputStream(file)) {
            byte[] buf = new byte[65536];
            int r;
            while ((r = in.read(buf)) != -1) out.write(buf, 0, r);
        }
        MediaScannerConnection.scanFile(getContext(), new String[]{file.getAbsolutePath()}, new String[]{"video/mp4"}, null);
        return Uri.fromFile(file);
    }

    /**
     * Compartilhar via seletor do sistema (ACTION_SEND / ACTION_SEND_MULTIPLE).
     * Recebe {items: [{uri, name, mime} | {base64, name, mime}]}: URIs do
     * MediaStore são copiadas do ContentResolver para o cache do app e itens
     * importados chegam em base64 e são escritos no cache. Os arquivos são
     * expostos via FileProvider (authority ${applicationId}.fileprovider, já
     * declarada no AndroidManifest com cache-path) com
     * FLAG_GRANT_READ_URI_PERMISSION, e o seletor do Android é aberto com
     * Intent.createChooser — sem depender da Web Share API, que não existe
     * no WebView com arquivos.
     */
    @PluginMethod
    public void shareMedia(PluginCall call) {
        JSArray items = call.getArray("items");
        if (items == null || items.length() == 0) {
            call.reject("Nenhum item para compartilhar");
            return;
        }
        try {
            File shareDir = new File(getContext().getCacheDir(), "share");
            if (!shareDir.exists() && !shareDir.mkdirs()) {
                call.reject("Não foi possível preparar o compartilhamento");
                return;
            }
            ArrayList<Uri> contentUris = new ArrayList<>();
            ArrayList<String> mimeTypes = new ArrayList<>();
            List<String> itemErrors = new ArrayList<>();
            for (int i = 0; i < items.length(); i++) {
                try {
                // JSONArray.getJSONObject devolve JSONObject (não JSObject):
                // JSArray não sobrescreve o método, então não dá para atribuir
                // direto a JSObject sem cast — e o cast falharia em runtime,
                // porque os elementos são JSONObject comuns.
                JSONObject item = items.getJSONObject(i);
                if (item == null) { itemErrors.add("item " + i + ": vazio"); continue; }
                // BUG CORRIGIDO (v2.1.6): JSONObject.getString() LANÇA
                // JSONException quando a chave não existe — e o JS nunca
                // manda as duas chaves juntas: itens da galeria vêm sem
                // "base64" e importados vêm sem "uri". Com getString, o
                // share nativo falhava SEMPRE e o app caía no fallback
                // "arquivo baixado". optString devolve "" quando falta.
                String name = item.optString("name", "");
                if (name == null || name.isEmpty()) name = "lumina-" + System.currentTimeMillis() + "-" + i;
                String mime = item.optString("mime", "");
                String uriStr = item.optString("uri", "");
                String base64 = item.optString("base64", "");
                File outFile;
                if (uriStr != null && !uriStr.isEmpty()) {
                    Uri uri = Uri.parse(uriStr);
                    if (mime == null || mime.isEmpty()) {
                        try { mime = getContext().getContentResolver().getType(uri); } catch (Exception ignored) {}
                    }
                    outFile = uniqueShareFile(shareDir, name, mime);
                    copyUriToFile(uri, outFile);
                } else if (base64 != null && !base64.isEmpty()) {
                    outFile = uniqueShareFile(shareDir, name, mime);
                    byte[] data = Base64.decode(base64, Base64.DEFAULT);
                    try (OutputStream out = new FileOutputStream(outFile)) {
                        out.write(data);
                    }
                } else {
                    itemErrors.add("item " + i + " (" + name + "): sem uri nem base64");
                    continue;
                }
                if (mime == null || mime.isEmpty()) mime = mimeFromName(outFile.getName());
                mimeTypes.add(mime == null ? "" : mime);
                contentUris.add(FileProvider.getUriForFile(
                        getContext(), getContext().getPackageName() + ".fileprovider", outFile));
                } catch (Exception e) {
                    // Um item ruim não mata o compartilhamento dos outros.
                    itemErrors.add("item " + i + ": " + e.getMessage());
                }
            }
            if (contentUris.isEmpty()) {
                String detail = itemErrors.isEmpty() ? "" : " (" + String.join("; ", itemErrors) + ")";
                call.reject("Não foi possível preparar os arquivos para compartilhar" + detail);
                return;
            }
            Intent intent = new Intent(contentUris.size() == 1 ? Intent.ACTION_SEND : Intent.ACTION_SEND_MULTIPLE);
            intent.setType(commonMimeType(mimeTypes));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (contentUris.size() == 1) {
                intent.putExtra(Intent.EXTRA_STREAM, contentUris.get(0));
                intent.setClipData(ClipData.newUri(getContext().getContentResolver(), "Mídia", contentUris.get(0)));
            } else {
                intent.putParcelableArrayListExtra(Intent.EXTRA_STREAM, contentUris);
                ClipData clip = ClipData.newUri(getContext().getContentResolver(), "Mídia", contentUris.get(0));
                for (int i = 1; i < contentUris.size(); i++) clip.addItem(new ClipData.Item(contentUris.get(i)));
                intent.setClipData(clip);
            }
            Intent chooser = Intent.createChooser(intent, "Compartilhar com");
            // Resolver DEPOIS de abrir o seletor — e um erro ao resolver não
            // pode mais virar reject: o seletor já abriu e o arquivo já está
            // a caminho do app escolhido. (Antes, o resolve estava dentro do
            // mesmo try do startActivity, então qualquer erro ali rejeitava
            // a promessa mesmo com o seletor já aberto.)
            if (getActivity() != null) {
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(chooser);
                    } catch (Exception e) {
                        call.reject("Não foi possível abrir o compartilhamento: " + e.getMessage());
                        return;
                    }
                    try {
                        JSObject ret = new JSObject();
                        ret.put("shared", true);
                        ret.put("count", contentUris.size());
                        call.resolve(ret);
                    } catch (Exception ignored) {}
                });
            } else {
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    getContext().startActivity(chooser);
                } catch (Exception e) {
                    call.reject("Não foi possível abrir o compartilhamento: " + e.getMessage());
                    return;
                }
                try {
                    JSObject ret = new JSObject();
                    ret.put("shared", true);
                    ret.put("count", contentUris.size());
                    call.resolve(ret);
                } catch (Exception ignored) {}
            }
        } catch (Exception e) {
            call.reject("Não foi possível preparar o compartilhamento: " + e.getMessage());
        }
    }

    /** Nome de arquivo seguro dentro do cache: sem barras nem caracteres estranhos. */
    /**
     * Lê um número inteiro do payload JS como long, coagindo qualquer
     * Number (Integer, Long, Double). Necessário porque o
     * PluginCall.getLong do Capacitor só aceita instanceof Long e
     * devolve o default para os Integer que o org.json produz a partir
     * dos números do JavaScript.
     */
    private static long numberLong(PluginCall call, String name, long defaultValue) {
        try {
            Object value = call.getData().opt(name);
            if (value instanceof Number) return ((Number) value).longValue();
            if (value instanceof String) return Long.parseLong(((String) value).trim());
        } catch (Exception ignored) {}
        return defaultValue;
    }

    private String sanitizeShareName(String name) {
        String safe = name.replaceAll("[^A-Za-z0-9._-]+", "_");
        if (safe.length() > 100) safe = safe.substring(0, 100);
        if (safe.isEmpty() || safe.equals(".") || safe.equals("..")) safe = "lumina-arquivo";
        return safe;
    }

    /** Extensão a partir do MIME (ou do próprio nome, se já tiver uma curta). */
    private String extensionFor(String mime, String name) {
        int dot = name.lastIndexOf('.');
        if (dot > 0 && dot > name.length() - 6 && name.length() - dot <= 5) {
            return name.substring(dot); // já tem extensão: mantém
        }
        if (mime != null && !mime.isEmpty()) {
            String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            if (ext != null && !ext.isEmpty()) return "." + ext;
        }
        return "";
    }

    /** Arquivo de destino no cache/share, com nome único (não sobrescreve). */
    private File uniqueShareFile(File dir, String name, String mime) {
        String safe = sanitizeShareName(name);
        String ext = extensionFor(mime, safe);
        String base = safe;
        int dot = safe.lastIndexOf('.');
        if (dot > 0) base = safe.substring(0, dot);
        File f = new File(dir, base + ext);
        int n = 1;
        while (f.exists()) {
            f = new File(dir, base + "-" + (n++) + ext);
        }
        return f;
    }

    /** Copia uma URI de conteúdo (MediaStore) ou de arquivo para o cache. */
    private void copyUriToFile(Uri uri, File outFile) throws Exception {
        InputStream in;
        if ("file".equals(uri.getScheme())) {
            in = new FileInputStream(new File(uri.getPath()));
        } else {
            in = getContext().getContentResolver().openInputStream(uri);
        }
        if (in == null) throw new Exception("não foi possível abrir " + uri);
        try (OutputStream out = new FileOutputStream(outFile)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
        } finally {
            try { in.close(); } catch (Exception ignored) {}
        }
    }

    private String mimeFromName(String name) {
        int dot = name.lastIndexOf('.');
        if (dot < 0) return "";
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase());
        return mime == null ? "" : mime;
    }

    /** MIME do Intent: image/* se tudo for imagem, video/* se tudo for vídeo, ou genérico se misturar. */
    private String commonMimeType(List<String> mimeTypes) {
        boolean allImage = true, allVideo = true;
        for (String m : mimeTypes) {
            if (m == null || !m.startsWith("image/")) allImage = false;
            if (m == null || !m.startsWith("video/")) allVideo = false;
        }
        if (allImage) return "image/*";
        if (allVideo) return "video/*";
        return "*/*";
    }

    @PluginMethod
    public void deleteMedia(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null) { call.reject("uri ausente"); return; }
        if (pendingDeleteCall != null) { call.reject("Já há uma exclusão aguardando confirmação"); return; }
        Uri uri = Uri.parse(uriStr);
        try {
            int deleted = getContext().getContentResolver().delete(uri, null, null);
            JSObject ret = new JSObject();
            ret.put("deleted", deleted > 0);
            call.resolve(ret);
        } catch (RecoverableSecurityException rse) {
            // Android 10+: o sistema exige confirmação — abre o diálogo DE VERDADE
            // com o IntentSender da exceção e resolve só depois da resposta.
            pendingDeleteCall = call;
            pendingDeleteMode = DELETE_MODE_SINGLE;
            pendingSingleUri = uri;
            pendingDeleteTotal = 1;
            pendingDeleteCount = 0;
            saveCall(call);
            try {
                IntentSender sender = rse.getUserAction().getActionIntent().getIntentSender();
                launchDeleteSender(sender, REQUEST_DELETE_SINGLE);
            } catch (Exception e) {
                clearPendingDelete();
                JSObject ret = new JSObject();
                ret.put("deleted", false);
                ret.put("needsConfirmation", true);
                call.resolve(ret);
            }
        } catch (SecurityException se) {
            // Exclusão negada e sem diálogo recuperável oferecido pelo sistema.
            JSObject ret = new JSObject();
            ret.put("deleted", false);
            ret.put("needsConfirmation", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Não foi possível excluir: " + e.getMessage());
        }
    }

    /**
     * Exclui vários itens de uma vez. Recebe {uris: ["content://..."]}.
     * No Android 11+ (API 30) usa MediaStore.createDeleteRequest — UM único
     * diálogo do sistema para todos os arquivos. Resolve {deleted, total,
     * canceled, deletedUris} só depois da resposta do usuário.
     */
    @PluginMethod
    public void deleteMediaBatch(PluginCall call) {
        JSArray uris = call.getArray("uris");
        if (uris == null || uris.length() == 0) { call.reject("Nenhum item para excluir"); return; }
        if (pendingDeleteCall != null) { call.reject("Já há uma exclusão aguardando confirmação"); return; }
        ArrayList<Uri> list = new ArrayList<>();
        ArrayList<String> listStrings = new ArrayList<>();
        for (int i = 0; i < uris.length(); i++) {
            try {
                String s = uris.getString(i);
                if (s != null && !s.isEmpty()) { list.add(Uri.parse(s)); listStrings.add(s); }
            } catch (Exception ignored) {}
        }
        if (list.isEmpty()) { call.reject("Nenhum item para excluir"); return; }
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                PendingIntent pi = MediaStore.createDeleteRequest(getContext().getContentResolver(), list);
                pendingDeleteCall = call;
                pendingDeleteMode = DELETE_MODE_BATCH;
                pendingDeleteTotal = list.size();
                pendingDeleteCount = 0;
                pendingDeleteUris = new ArrayList<>(list);
                pendingDeleteUriStrings = listStrings;
                pendingDeletedUris = new ArrayList<>();
                saveCall(call);
                launchDeleteSender(pi.getIntentSender(), REQUEST_DELETE_BATCH);
            } catch (Exception e) {
                call.reject("Não foi possível pedir a exclusão: " + e.getClass().getSimpleName() + ": " + e.getMessage());
            }
            return;
        }
        // API < 30: sem createDeleteRequest — exclui direto o que der e pede
        // confirmação por arquivo só para os que exigirem.
        pendingDeleteCall = call;
        pendingDeleteMode = DELETE_MODE_BATCH_LEGACY;
        pendingDeleteTotal = list.size();
        pendingDeleteCount = 0;
        pendingDeletedUris = new ArrayList<>();
        saveCall(call);
        batchLegacyDelete(list);
    }

    /** Lote em API < 30: tenta excluir direto; os que exigirem confirmação vão para a fila. */
    private void batchLegacyDelete(ArrayList<Uri> list) {
        ArrayList<Uri> needsConfirm = new ArrayList<>();
        for (Uri u : list) {
            try {
                if (getContext().getContentResolver().delete(u, null, null) > 0) {
                    pendingDeleteCount++;
                    pendingDeletedUris.add(u.toString());
                }
            } catch (RecoverableSecurityException rse) {
                needsConfirm.add(u);
            } catch (Exception ignored) {}
        }
        if (needsConfirm.isEmpty()) {
            PluginCall call = pendingDeleteCall;
            if (call != null) finishBatchDelete(call, false);
            return;
        }
        pendingDeleteUris = needsConfirm;
        launchSingleConfirmation(needsConfirm.get(0));
    }

    /** Tenta excluir UM arquivo; se o sistema exigir confirmação, abre o diálogo dele. */
    private void launchSingleConfirmation(Uri uri) {
        try {
            int n = getContext().getContentResolver().delete(uri, null, null);
            onSingleDeleteAttempted(uri, n > 0);
        } catch (RecoverableSecurityException rse) {
            try {
                pendingSingleUri = uri;
                launchDeleteSender(rse.getUserAction().getActionIntent().getIntentSender(), REQUEST_DELETE_SINGLE);
            } catch (Exception e) {
                onSingleDeleteAttempted(uri, false);
            }
        } catch (Exception ignored) {
            onSingleDeleteAttempted(uri, false);
        }
    }

    /** Avança a fila do lote API < 30 depois de uma tentativa por arquivo. */
    private void onSingleDeleteAttempted(Uri uri, boolean wasDeleted) {
        if (pendingDeleteMode != DELETE_MODE_BATCH_LEGACY) return;
        if (wasDeleted) {
            pendingDeleteCount++;
            pendingDeletedUris.add(uri.toString());
        }
        if (pendingDeleteUris != null) pendingDeleteUris.remove(uri);
        PluginCall call = pendingDeleteCall;
        if (pendingDeleteUris != null && !pendingDeleteUris.isEmpty()) {
            launchSingleConfirmation(pendingDeleteUris.get(0));
            return;
        }
        if (call != null) finishBatchDelete(call, false);
    }

    /** Abre o diálogo de confirmação do sistema na thread de UI. */
    private void launchDeleteSender(IntentSender sender, int requestCode) {
        Activity activity = getActivity();
        if (activity == null) {
            PluginCall call = pendingDeleteCall;
            clearPendingDelete();
            if (call != null) call.reject("Não foi possível abrir a confirmação do sistema");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                activity.startIntentSenderForResult(sender, requestCode, null, 0, 0, 0, null);
            } catch (Exception e) {
                PluginCall call = pendingDeleteCall;
                clearPendingDelete();
                if (call != null) call.reject("Não foi possível abrir a confirmação do sistema: " + e.getMessage());
            }
        });
    }

    private void clearPendingDelete() {
        pendingDeleteCall = null;
        pendingDeleteMode = DELETE_MODE_NONE;
        pendingDeleteTotal = 0;
        pendingDeleteCount = 0;
        pendingDeleteUris = null;
        pendingDeleteUriStrings = null;
        pendingDeletedUris = null;
        pendingSingleUri = null;
    }

    private void finishBatchDelete(PluginCall call, boolean canceled) {
        JSObject ret = new JSObject();
        ret.put("deleted", pendingDeleteCount);
        ret.put("total", pendingDeleteTotal);
        ret.put("canceled", canceled);
        JSArray gone = new JSArray();
        if (pendingDeletedUris != null) {
            for (String s : pendingDeletedUris) gone.put(s);
        }
        ret.put("deletedUris", gone);
        clearPendingDelete();
        call.resolve(ret);
    }

    private void finishSingleDelete(PluginCall call, boolean deleted, boolean userCanceled) {
        JSObject ret = new JSObject();
        ret.put("deleted", deleted);
        ret.put("userCanceled", userCanceled);
        clearPendingDelete();
        call.resolve(ret);
    }


    /**
     * Salva um arquivo NOVO na galeria (2.6.0: GIF da colagem/GIF).
     * Recebe {base64, name, mime, folder}; resolve {uri, name}.
     * Imagem (incl. GIF) vai para Pictures/Lumina; vídeo, Movies/Lumina.
     */
    @PluginMethod
    public void saveMediaFile(final PluginCall call) {
        final String base64 = call.getString("base64");
        final String mime = call.getString("mime", "image/gif");
        String name = call.getString("name");
        final String folder = call.getString("folder",
                mime != null && mime.startsWith("video") ? "Movies/Lumina" : "Pictures/Lumina");
        if (base64 == null || base64.trim().isEmpty()) {
            call.reject("Arquivo vazio: nenhum dado para salvar");
            return;
        }
        if (name == null || name.trim().isEmpty()) {
            name = "Lumina " + System.currentTimeMillis() + ".gif";
        }
        final String safe = sanitizeShareName(name);
        new Thread(() -> {
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                if (data.length == 0) {
                    call.reject("Arquivo vazio: nenhum dado para salvar");
                    return;
                }
                Uri savedUri;
                if (Build.VERSION.SDK_INT >= 29) {
                    Uri collection = mime != null && mime.startsWith("video")
                            ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI
                            : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safe);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, folder);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                    ContentResolver cr = getContext().getContentResolver();
                    Uri uri = cr.insert(collection, values);
                    if (uri == null) {
                        call.reject("Não foi possível salvar o arquivo na galeria");
                        return;
                    }
                    try (OutputStream out = cr.openOutputStream(uri)) {
                        if (out == null) throw new Exception("sem fluxo de escrita");
                        out.write(data);
                    } catch (Exception e) {
                        try { cr.delete(uri, null, null); } catch (Exception ignored) {}
                        throw e;
                    }
                    values.clear();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    cr.update(uri, values, null, null);
                    savedUri = uri;
                } else {
                    File dir = new File(Environment.getExternalStoragePublicDirectory(
                            mime != null && mime.startsWith("video")
                                    ? Environment.DIRECTORY_MOVIES
                                    : Environment.DIRECTORY_PICTURES), "Lumina");
                    if (!dir.exists() && !dir.mkdirs()) {
                        call.reject("Não foi possível criar a pasta Lumina na galeria");
                        return;
                    }
                    File file = new File(dir, safe);
                    int n = 1;
                    while (file.exists()) {
                        int dot = safe.lastIndexOf('.');
                        String stem = dot > 0 ? safe.substring(0, dot) : safe;
                        String ext = dot > 0 ? safe.substring(dot) : "";
                        file = new File(dir, stem + "-" + (n++) + ext);
                    }
                    try (OutputStream out = new FileOutputStream(file)) {
                        out.write(data);
                    }
                    MediaScannerConnection.scanFile(getContext(),
                            new String[]{file.getAbsolutePath()}, new String[]{mime}, null);
                    savedUri = Uri.fromFile(file);
                }
                JSObject ret = new JSObject();
                ret.put("uri", savedUri.toString());
                ret.put("name", safe);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Não foi possível salvar o arquivo: " + e.getMessage());
            }
        }).start();
    }

    /**
     * Papel de parede direto (2.6.0). Recebe {uri} ou {base64} e
     * target: "home" | "lock" | "both". Recorte central para o
     * tamanho que o sistema pede. Tela de bloqueio separada exige
     * Android 7+ (FLAG_LOCK); antes disso, rejeita com o motivo.
     */
    @PluginMethod
    public void setWallpaper(final PluginCall call) {
        final String uriStr = call.getString("uri");
        final String base64 = call.getString("base64");
        final String target = call.getString("target", "both");
        if ((uriStr == null || uriStr.isEmpty()) && (base64 == null || base64.isEmpty())) {
            call.reject("Nenhuma foto para usar como papel de parede");
            return;
        }
        new Thread(() -> {
            try {
                Bitmap bmp;
                if (base64 != null && !base64.isEmpty()) {
                    byte[] data = Base64.decode(base64, Base64.DEFAULT);
                    bmp = decodeSampled(data, null);
                } else {
                    bmp = decodeSampled(null, Uri.parse(uriStr));
                }
                if (bmp == null) {
                    call.reject("Não foi possível abrir a foto para o papel de parede");
                    return;
                }
                WallpaperManager wm = WallpaperManager.getInstance(getContext());
                int wantW = Math.max(1, wm.getDesiredMinimumWidth());
                int wantH = Math.max(1, wm.getDesiredMinimumHeight());
                Bitmap cropped = centerCrop(bmp, wantW, wantH);
                if (Build.VERSION.SDK_INT >= 24) {
                    int flags = 0;
                    if ("home".equals(target) || "both".equals(target)) flags |= WallpaperManager.FLAG_SYSTEM;
                    if ("lock".equals(target) || "both".equals(target)) flags |= WallpaperManager.FLAG_LOCK;
                    if (flags == 0) flags = WallpaperManager.FLAG_SYSTEM;
                    wm.setBitmap(cropped, null, true, flags);
                } else {
                    if ("lock".equals(target)) {
                        call.reject("Papel de parede só da tela de bloqueio exige Android 7 ou mais novo");
                        return;
                    }
                    wm.setBitmap(cropped);
                }
                JSObject ret = new JSObject();
                ret.put("applied", true);
                ret.put("target", target);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Não foi possível aplicar o papel de parede: " + e.getMessage());
            }
        }).start();
    }

    /** Decodifica com amostragem (maior lado <= 2048) para não estourar memória. */
    private Bitmap decodeSampled(byte[] data, Uri uri) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        if (data != null) {
            BitmapFactory.decodeByteArray(data, 0, data.length, bounds);
        } else {
            try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
                BitmapFactory.decodeStream(in, null, bounds);
            }
        }
        int sample = 1;
        int longest = Math.max(bounds.outWidth, bounds.outHeight);
        while (longest / sample > 2048) sample *= 2;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inSampleSize = sample;
        if (data != null) return BitmapFactory.decodeByteArray(data, 0, data.length, opts);
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            return BitmapFactory.decodeStream(in, null, opts);
        }
    }

    /** Recorte central cobrindo wantW x wantH (sem distorcer). */
    private Bitmap centerCrop(Bitmap src, int wantW, int wantH) {
        float scale = Math.max((float) wantW / src.getWidth(), (float) wantH / src.getHeight());
        int sw = Math.min(src.getWidth(), Math.round(wantW / scale));
        int sh = Math.min(src.getHeight(), Math.round(wantH / scale));
        int x = Math.max(0, (src.getWidth() - sw) / 2);
        int y = Math.max(0, (src.getHeight() - sh) / 2);
        Bitmap out = Bitmap.createBitmap(wantW, wantH, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        canvas.drawBitmap(src, new Rect(x, y, x + sw, y + sh), new Rect(0, 0, wantW, wantH), null);
        return out;
    }

    /**
     * Estado da digital para o Cofre (2.6.0): {available, enrolled, reason}.
     * BiometricManager.canAuthenticate é API 29+; no Android 9 (28) usa
     * o recurso de hardware + tela de bloqueio segura como aproximação.
     */
    @PluginMethod
    public void biometricStatus(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            if (Build.VERSION.SDK_INT < 28) {
                ret.put("available", false);
                ret.put("enrolled", false);
                ret.put("reason", "digital do Cofre exige Android 9 ou mais novo");
                call.resolve(ret);
                return;
            }
            if (Build.VERSION.SDK_INT >= 29) {
                BiometricManager bm = getContext().getSystemService(BiometricManager.class);
                int code = bm == null ? BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE
                        : bm.canAuthenticate();
                boolean available = code == BiometricManager.BIOMETRIC_SUCCESS;
                boolean enrolled = code != BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED
                        && code != BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE;
                String reason;
                switch (code) {
                    case BiometricManager.BIOMETRIC_SUCCESS:
                        reason = "digital pronta"; break;
                    case BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED:
                        reason = "nenhuma digital cadastrada nas Configurações do aparelho"; break;
                    case BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE:
                        reason = "este aparelho não tem leitor de digital"; break;
                    case BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE:
                        reason = "leitor de digital indisponível no momento"; break;
                    default:
                        reason = "digital indisponível (código " + code + ")";
                }
                ret.put("available", available);
                ret.put("enrolled", enrolled);
                ret.put("reason", reason);
                call.resolve(ret);
                return;
            }
            boolean hasHw = getContext().getPackageManager()
                    .hasSystemFeature(PackageManager.FEATURE_FINGERPRINT);
            KeyguardManager kg = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
            boolean secure = kg != null && kg.isDeviceSecure();
            ret.put("available", hasHw && secure);
            ret.put("enrolled", hasHw && secure);
            ret.put("reason", !hasHw ? "este aparelho não tem leitor de digital"
                    : (!secure ? "cadastre uma digital/bloqueio nas Configurações do aparelho"
                    : "digital pronta"));
            call.resolve(ret);
        } catch (Exception e) {
            ret.put("available", false);
            ret.put("enrolled", false);
            ret.put("reason", String.valueOf(e.getMessage()));
            call.resolve(ret);
        }
    }

    /**
     * Pede a digital (BiometricPrompt do framework, API 28+). Resolve
     * {authenticated:true} só no sucesso; cancelar/falhar rejeita com o
     * motivo — o JS volta para o PIN, que sempre continua valendo.
     */
    @PluginMethod
    public void authenticateBiometric(final PluginCall call) {
        if (Build.VERSION.SDK_INT < 28) {
            call.reject("Digital do Cofre exige Android 9 ou mais novo — use o PIN");
            return;
        }
        final Activity activity = getActivity();
        if (activity == null) {
            call.reject("Tela do app indisponível para pedir a digital — use o PIN");
            return;
        }
        final String title = call.getString("title", "Abrir o Cofre");
        final String subtitle = call.getString("subtitle", "Use sua impressão digital");
        final String negative = call.getString("negativeButtonText", "Usar PIN");
        activity.runOnUiThread(() -> {
            try {
                Executor executor = command -> new Handler(Looper.getMainLooper()).post(command);
                BiometricPrompt prompt = new BiometricPrompt.Builder(getContext())
                        .setTitle(title)
                        .setSubtitle(subtitle)
                        .setNegativeButton(negative, executor, (dialog, which) -> {
                            // O onAuthenticationError (código 13) resolve a rejeição.
                        })
                        .build();
                prompt.authenticate(new CancellationSignal(), executor,
                        new BiometricPrompt.AuthenticationCallback() {
                            @Override
                            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                                JSObject ret = new JSObject();
                                ret.put("authenticated", true);
                                call.resolve(ret);
                            }
                            @Override
                            public void onAuthenticationError(int errorCode, CharSequence errString) {
                                call.reject("cancelado (" + errorCode + "): " + errString);
                            }
                            @Override
                            public void onAuthenticationFailed() {
                                // Dedo não reconhecido: o sistema mantém o
                                // prompt aberto para tentar de novo.
                            }
                        });
            } catch (Exception e) {
                call.reject("Não foi possível pedir a digital: " + e.getMessage());
            }
        });
    }

    /**
     * Exportar vídeo (v2.7.0, Media3 Transformer — ver VideoEditEngine).
     * Recebe {jobId, items: [{uri, clipStartMs?, clipEndMs?,
     * imageDurationMs?}], options: {brightness, contrast, saturation,
     * temperature, filter, text, textStartMs, textEndMs, textPosition,
     * textColor, cropRatio, cropCenterX, cropCenterY, rotation, mirror,
     * removeAudio, volume, maxHeight, bitrateKbps, format,
     * secondsPerPhoto}} e resolve {jobId, uri, path, name, size, note?}
     * da cópia salva em Movies/Lumina. Progresso pelo evento
     * "videoExportProgress" {jobId, percent, state}. Um job por vez.
     */
    @PluginMethod
    public void exportVideo(final PluginCall call) {
        VideoEditEngine.shared().export(getContext(), call.getData(),
                (jobId, percent, state) -> {
                    JSObject data = new JSObject();
                    data.put("jobId", jobId);
                    data.put("percent", percent);
                    data.put("state", state);
                    notifyListeners("videoExportProgress", data);
                },
                new VideoEditEngine.Callback() {
                    @Override
                    public void onSuccess(JSONObject result) {
                        call.resolve(jsonToJSObject(result));
                    }

                    @Override
                    public void onError(String message) {
                        call.reject(message);
                    }
                });
    }

    /** Cancela a exportação em andamento. Recebe {jobId}; resolve {jobId, cancelled}. */
    @PluginMethod
    public void cancelVideoExport(PluginCall call) {
        String jobId = call.getString("jobId", "");
        boolean cancelled = VideoEditEngine.shared().cancel(jobId);
        JSObject ret = new JSObject();
        ret.put("jobId", jobId);
        ret.put("cancelled", cancelled);
        call.resolve(ret);
    }

    /**
     * Extrai o áudio (AAC, sem recodificar) para Music/Lumina/*.m4a.
     * Recebe {uri}; resolve {uri, path, name, size}.
     */
    @PluginMethod
    public void extractAudio(final PluginCall call) {
        final String uriStr = call.getString("uri");
        if (uriStr == null || uriStr.isEmpty()) { call.reject("uri ausente"); return; }
        new Thread(() -> {
            try {
                JSONObject result = VideoEditEngine.shared()
                        .extractAudio(getContext(), uriStr);
                call.resolve(jsonToJSObject(result));
            } catch (Exception e) {
                call.reject("Não foi possível extrair o áudio: " + e.getMessage());
            }
        }, "lumina-extract-audio").start();
    }

    /**
     * Informações do vídeo para a UI (estimativas/corte).
     * Recebe {uri}; resolve {durationMs, width, height, rotation,
     * displayWidth, displayHeight, hasAudio, bitrate, mime}.
     * width/height são as dimensões gravadas; displayWidth/Height já
     * consideram a rotação.
     */
    @PluginMethod
    public void getVideoInfo(final PluginCall call) {
        final String uriStr = call.getString("uri");
        if (uriStr == null || uriStr.isEmpty()) { call.reject("uri ausente"); return; }
        new Thread(() -> {
            try {
                JSONObject result = VideoEditEngine.shared()
                        .getVideoInfo(getContext(), uriStr);
                call.resolve(jsonToJSObject(result));
            } catch (Exception e) {
                call.reject("Não foi possível ler as informações do vídeo: "
                        + e.getMessage());
            }
        }, "lumina-video-info").start();
    }

    /** Converte o JSONObject do VideoEditEngine para JSObject do Capacitor. */
    private JSObject jsonToJSObject(JSONObject json) {
        JSObject out = new JSObject();
        java.util.Iterator<String> keys = json.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            try {
                out.put(key, json.get(key));
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    /**
     * Resposta do diálogo de confirmação de exclusão do Android.
     * O Bridge roteia para cá pelo requestCode (declarado na anotação
     * @CapacitorPlugin). RESULT_OK = usuário confirmou; qualquer outro
     * resultado = cancelou — e nada é excluído nesse caso.
     */
    @Override
    @SuppressWarnings("deprecation")
    protected void handleOnActivityResult(int requestCode, int resultCode, Intent data) {
        if (pendingDeleteCall == null) return;
        PluginCall call = getSavedCall();
        if (call == null) call = pendingDeleteCall;
        if (requestCode == REQUEST_DELETE_BATCH) {
            if (resultCode == Activity.RESULT_OK) {
                // O sistema excluiu tudo o que foi confirmado no diálogo.
                // Devolve as URIs exatamente como o JS mandou, para a
                // remoção da lista da Lixeira casar sem depender de
                // normalização de Uri.toString().
                pendingDeleteCount = pendingDeleteTotal;
                if (pendingDeleteUriStrings != null) {
                    pendingDeletedUris = new ArrayList<>(pendingDeleteUriStrings);
                } else if (pendingDeleteUris != null) {
                    pendingDeletedUris = new ArrayList<>();
                    for (Uri u : pendingDeleteUris) pendingDeletedUris.add(u.toString());
                }
                finishBatchDelete(call, false);
            } else {
                finishBatchDelete(call, true);
            }
        } else if (requestCode == REQUEST_DELETE_SINGLE) {
            Uri uri = pendingSingleUri;
            if (resultCode == Activity.RESULT_OK && uri != null) {
                boolean deleted = false;
                try { deleted = getContext().getContentResolver().delete(uri, null, null) > 0; } catch (Exception ignored) {}
                if (pendingDeleteMode == DELETE_MODE_BATCH_LEGACY) {
                    onSingleDeleteAttempted(uri, deleted);
                } else {
                    finishSingleDelete(call, deleted, false);
                }
            } else {
                if (pendingDeleteMode == DELETE_MODE_BATCH_LEGACY) {
                    finishBatchDelete(call, true);
                } else {
                    finishSingleDelete(call, false, true);
                }
            }
        }
    }
}

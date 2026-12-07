package com.lumina.galeria;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.util.Size;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * LuminaMedia — acesso real à galeria do Android via MediaStore.
 * - listMedia: lista fotos e vídeos com metadados (nome, data, tamanho, álbum, duração).
 * - getThumbnail: miniatura JPEG em base64 (loadThumbnail, API 29+; sem miniatura em APIs antigas).
 * - getFile: copia o arquivo para o cache do app e devolve o caminho (para o WebView abrir).
 * - deleteMedia: exclui via MediaStore (no Android 10+ pode exigir confirmação do usuário).
 * - checkPermissions: devolve o estado REAL das permissões (granted / limited / denied).
 * - openSettings: abre as configurações do app para o usuário liberar o acesso total.
 *
 * Permissões em runtime: READ_MEDIA_IMAGES / READ_MEDIA_VIDEO (API 33+)
 * ou READ_EXTERNAL_STORAGE (API <= 32). No Android 14 (API 34+) o sistema pode
 * conceder acesso PARCIAL: nesse caso READ_MEDIA_VISUAL_USER_SELECTED fica
 * concedida e o MediaStore só devolve as mídias selecionadas — o app detecta
 * isso como "limited" e pede o acesso total.
 */
@CapacitorPlugin(
    name = "LuminaMedia",
    permissions = {
        @Permission(alias = "mediaImages", strings = { Manifest.permission.READ_MEDIA_IMAGES }),
        @Permission(alias = "mediaVideo", strings = { Manifest.permission.READ_MEDIA_VIDEO }),
        @Permission(alias = "mediaVisualUserSelected", strings = { Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED }),
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class LuminaMediaPlugin extends Plugin {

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
        return ret;
    }

    @PluginMethod
    public void checkPermissions(PluginCall call) {
        call.resolve(permissionState());
    }

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33) {
            requestPermissionForAliases(new String[]{"mediaImages", "mediaVideo"}, call, "permCallback");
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
        JSArray out = new JSArray();
        ContentResolver cr = getContext().getContentResolver();
        // Fotos
        queryCollection(cr, MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image", limit, out);
        // Vídeos
        queryCollection(cr, MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "video", limit, out);
        JSObject ret = new JSObject();
        ret.put("items", out);
        call.resolve(ret);
    }

    private void queryCollection(ContentResolver cr, Uri collection, String type, int limit, JSArray out) {
        String[] projection;
        if ("image".equals(type)) {
            projection = new String[]{
                MediaStore.Images.Media._ID,
                MediaStore.Images.Media.DISPLAY_NAME,
                MediaStore.Images.Media.MIME_TYPE,
                MediaStore.Images.Media.SIZE,
                MediaStore.Images.Media.DATE_TAKEN,
                MediaStore.Images.Media.DATE_ADDED,
                MediaStore.Images.Media.WIDTH,
                MediaStore.Images.Media.HEIGHT,
                MediaStore.Images.Media.BUCKET_DISPLAY_NAME
            };
        } else {
            projection = new String[]{
                MediaStore.Video.Media._ID,
                MediaStore.Video.Media.DISPLAY_NAME,
                MediaStore.Video.Media.MIME_TYPE,
                MediaStore.Video.Media.SIZE,
                MediaStore.Video.Media.DATE_TAKEN,
                MediaStore.Video.Media.DATE_ADDED,
                MediaStore.Video.Media.WIDTH,
                MediaStore.Video.Media.HEIGHT,
                MediaStore.Video.Media.DURATION,
                MediaStore.Video.Media.BUCKET_DISPLAY_NAME
            };
        }
        String sort = MediaStore.MediaColumns.DATE_ADDED + " DESC LIMIT " + limit;
        try (Cursor c = cr.query(collection, projection, null, null, sort)) {
            if (c == null) return;
            int idCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns._ID);
            int nameCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.DISPLAY_NAME);
            int mimeCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.MIME_TYPE);
            int sizeCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.SIZE);
            int takenCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_TAKEN);
            int addedCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.DATE_ADDED);
            int wCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.WIDTH);
            int hCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.HEIGHT);
            int bucketCol = c.getColumnIndexOrThrow(MediaStore.MediaColumns.BUCKET_DISPLAY_NAME);
            int durCol = "video".equals(type) ? c.getColumnIndexOrThrow(MediaStore.Video.Media.DURATION) : -1;
            while (c.moveToNext()) {
                long id = c.getLong(idCol);
                Uri uri = ContentUris.withAppendedId(collection, id);
                JSObject o = new JSObject();
                o.put("id", String.valueOf(id));
                o.put("uri", uri.toString());
                o.put("name", c.getString(nameCol));
                o.put("mimeType", c.getString(mimeCol));
                o.put("type", type);
                o.put("size", c.getLong(sizeCol));
                long taken = c.getLong(takenCol);
                long added = c.getLong(addedCol);
                o.put("dateTaken", taken > 0 ? taken : added * 1000L);
                o.put("dateAdded", added);
                o.put("width", c.getInt(wCol));
                o.put("height", c.getInt(hCol));
                o.put("album", c.getString(bucketCol));
                if (durCol >= 0) o.put("duration", c.getLong(durCol) / 1000.0);
                out.put(o);
            }
        } catch (Exception e) {
            // Continua sem esta coleção; o JS mostra o fallback de importação.
        }
    }

    @PluginMethod
    public void getThumbnail(PluginCall call) {
        String uriStr = call.getString("uri");
        int width = call.getInt("width", 360);
        if (uriStr == null) { call.reject("uri ausente"); return; }
        try {
            Uri uri = Uri.parse(uriStr);
            if (Build.VERSION.SDK_INT >= 29) {
                Bitmap bmp = getContext().getContentResolver().loadThumbnail(uri, new Size(width, width), null);
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                bmp.compress(Bitmap.CompressFormat.JPEG, 72, baos);
                JSObject ret = new JSObject();
                ret.put("base64", Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP));
                call.resolve(ret);
            } else {
                call.reject("miniaturas exigem Android 10+");
            }
        } catch (Exception e) {
            call.reject("Não foi possível gerar a miniatura: " + e.getMessage());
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

    @PluginMethod
    public void deleteMedia(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null) { call.reject("uri ausente"); return; }
        try {
            Uri uri = Uri.parse(uriStr);
            int deleted = getContext().getContentResolver().delete(uri, null, null);
            JSObject ret = new JSObject();
            ret.put("deleted", deleted > 0);
            call.resolve(ret);
        } catch (SecurityException se) {
            // Android 10+: a exclusão pode exigir confirmação do usuário (RecoverableSecurityException).
            JSObject ret = new JSObject();
            ret.put("deleted", false);
            ret.put("needsConfirmation", true);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Não foi possível excluir: " + e.getMessage());
        }
    }
}

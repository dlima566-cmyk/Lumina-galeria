package com.lumina.galeria;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMetadataRetriever;
import android.media.MediaMuxer;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;

import androidx.annotation.OptIn;
import androidx.media3.common.Effect;
import androidx.media3.common.MediaItem;
import androidx.media3.common.audio.AudioProcessor;
import androidx.media3.common.audio.BaseAudioProcessor;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.effect.BitmapOverlay;
import androidx.media3.effect.Brightness;
import androidx.media3.effect.Contrast;
import androidx.media3.effect.Crop;
import androidx.media3.effect.HslAdjustment;
import androidx.media3.effect.OverlayEffect;
import androidx.media3.effect.OverlaySettings;
import androidx.media3.effect.Presentation;
import androidx.media3.effect.RgbAdjustment;
import androidx.media3.effect.RgbFilter;
import androidx.media3.effect.ScaleAndRotateTransformation;
import androidx.media3.effect.TextureOverlay;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.DefaultEncoderFactory;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.EditedMediaItemSequence;
import androidx.media3.transformer.Effects;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.ProgressHolder;
import androidx.media3.transformer.TransformationRequest;
import androidx.media3.transformer.Transformer;
import androidx.media3.transformer.VideoEncoderSettings;

import com.google.common.collect.ImmutableList;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Motor de exportação de vídeo do Lumina (v2.7.0), sobre o Media3
 * Transformer 1.4.1 (última linha compatível com compileSdk 34; a 1.5
 * exige compileSdk 35). O plugin (LuminaMediaPlugin) só traduz o
 * PluginCall para cá e devolve progresso via notifyListeners.
 *
 * Contrato (ver LuminaMediaPlugin.exportVideo):
 * - Um job por vez: exportação nova com outra rodando é rejeitada.
 * - Saída sempre uma CÓPIA nova em Movies/Lumina (MediaStore, visível
 *   na galeria); o original nunca é alterado nem sobrescrito.
 * - Teto de resolução: maior lado <= 1920 (moto g56); maxHeight pode
 *   reduzir mais. Quando algo é reduzido, o resultado traz "note".
 * - Slideshow (itens imagem): fundo preto (Presentation
 *   LAYOUT_SCALE_TO_FIT) e fade de 400 ms para preto entre fotos,
 *   via overlay preto com alpha variável no tempo.
 *
 * Threads: o Transformer é criado, iniciado, consultado (progresso) e
 * cancelado SEMPRE na main thread (exigência da API: uma única thread
 * com Looper). Preparação (metadados, bitmaps) e a cópia final para o
 * MediaStore rodam em thread própria.
 */
@OptIn(markerClass = UnstableApi.class)
public final class VideoEditEngine {

    public interface ProgressListener {
        void onProgress(String jobId, int percent, String state);
    }

    public interface Callback {
        void onSuccess(JSONObject result);
        void onError(String message);
    }

    private static final VideoEditEngine SHARED = new VideoEditEngine();

    public static VideoEditEngine shared() {
        return SHARED;
    }

    private static final int MAX_LONG_SIDE = 1920;
    private static final long PROGRESS_POLL_MS = 300L;
    private static final long FADE_MS = 400L;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object lock = new Object();
    private Job currentJob;

    private VideoEditEngine() {
    }

    // ------------------------------------------------------------------
    // Modelo interno
    // ------------------------------------------------------------------

    private static final class Job {
        final Context context;
        final JSONObject request;
        final String jobId;
        final ProgressListener progressListener;
        final Callback callback;
        final AtomicBoolean finished = new AtomicBoolean(false);
        volatile boolean cancelled = false;
        volatile Transformer transformer;
        volatile File tempFile;
        volatile String note = "";
        volatile int lastPercent = 0;
        Runnable pollRunnable;

        Job(Context context, JSONObject request, String jobId,
            ProgressListener progressListener, Callback callback) {
            this.context = context.getApplicationContext();
            this.request = request;
            this.jobId = jobId;
            this.progressListener = progressListener;
            this.callback = callback;
        }
    }

    private static final class Opts {
        double brightness = 0;      // -1..1
        double contrast = 0;        // -1..1
        double saturation = 1;      // 0..2 (1 = normal)
        double temperature = 0;     // -1..1
        String filter = "";         // '', vivid, warm, cool, mono, sepia
        String text = "";
        long textStartMs = 0;
        long textEndMs = -1;        // -1 = até o fim
        String textPosition = "bottom"; // top | center | bottom
        String textColor = "#FFFFFF";
        String cropRatio = "";      // '', 9:16, 1:1, 16:9, 4:5
        double cropCenterX = 0.5;   // 0..1
        double cropCenterY = 0.5;   // 0..1 (0 = topo)
        int rotation = 0;           // 0 | 90 | 180 | 270 (sentido horário)
        boolean mirror = false;
        boolean removeAudio = false;
        double volume = 1;          // 0..2
        int maxHeight = 0;          // 0 = original (respeitado o teto 1920)
        int bitrateKbps = 0;        // 0 = automático
        String format = "";         // slideshow: 9:16 | 16:9 | 1:1
        double secondsPerPhoto = 3;
    }

    private static final class ItemInfo {
        Uri uri;
        String mime = "";
        boolean isImage;
        int width;          // dimensões de exibição (rotação já aplicada)
        int height;
        long durationMs;    // vídeo: duração total; imagem: tempo em tela
        long clipStartMs = 0;
        long clipEndMs = -1; // -1 = até o fim
        long imageDurationMs = 0;

        long outputDurationMs() {
            if (isImage) return durationMs;
            long end = clipEndMs > 0 ? clipEndMs : durationMs;
            return Math.max(0, end - clipStartMs);
        }
    }

    // ------------------------------------------------------------------
    // API pública
    // ------------------------------------------------------------------

    /**
     * Inicia uma exportação assíncrona. Resolve via callback com
     * {jobId, uri, path, name, size, note?}; progresso via listener
     * com state running|done|error|cancelled.
     */
    public void export(Context context, JSONObject request,
                       ProgressListener progressListener, Callback callback) {
        String jobId = request.optString("jobId", "");
        if (jobId == null || jobId.trim().isEmpty()) {
            jobId = "job-" + System.currentTimeMillis();
        }
        if (Build.VERSION.SDK_INT < 23) {
            callback.onError("Exportar vídeo exige Android 6 ou mais novo neste aparelho");
            return;
        }
        JSONArray items = request.optJSONArray("items");
        if (items == null || items.length() == 0) {
            callback.onError("Nenhum vídeo ou foto para exportar");
            return;
        }
        Job job = new Job(context, request, jobId, progressListener, callback);
        synchronized (lock) {
            if (currentJob != null && !currentJob.finished.get()) {
                callback.onError("Já existe uma exportação em andamento; "
                        + "aguarde terminar ou cancele a atual");
                return;
            }
            currentJob = job;
        }
        notifyProgress(job, 0, "running");
        new Thread(() -> prepareAndStart(job), "lumina-video-export").start();
    }

    /**
     * Cancela o job indicado (se for o que está rodando). O arquivo
     * parcial é apagado, o progresso recebe state "cancelled" e a
     * Promise do exportVideo rejeita com "Exportação cancelada".
     * Devolve false se não há job com esse id rodando.
     */
    public boolean cancel(String jobId) {
        final Job job;
        synchronized (lock) {
            job = currentJob;
        }
        if (job == null || job.finished.get()) return false;
        if (jobId != null && !jobId.isEmpty() && !jobId.equals(job.jobId)) return false;
        job.cancelled = true;
        // Transformer só pode ser acessado na thread onde foi criado (main).
        mainHandler.post(() -> {
            Transformer t = job.transformer;
            if (t != null) {
                try { t.cancel(); } catch (Exception ignored) {}
            }
            finishWithError(job, "Exportação cancelada", "cancelled");
        });
        return true;
    }

    /** {durationMs,width,height,rotation,hasAudio,bitrate,displayWidth,displayHeight,mime} */
    public JSONObject getVideoInfo(Context context, String uriStr) throws Exception {
        Uri uri = Uri.parse(uriStr);
        MediaMetadataRetriever retriever = new MediaMetadataRetriever();
        try {
            retriever.setDataSource(context, uri);
            long durationMs = parseLong(retriever.extractMetadata(
                    MediaMetadataRetriever.METADATA_KEY_DURATION), 0);
            int width = (int) parseLong(retriever.extractMetadata(
                    MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH), 0);
            int height = (int) parseLong(retriever.extractMetadata(
                    MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT), 0);
            int rotation = (int) parseLong(retriever.extractMetadata(
                    MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION), 0);
            long bitrate = parseLong(retriever.extractMetadata(
                    MediaMetadataRetriever.METADATA_KEY_BITRATE), 0);
            boolean swap = rotation == 90 || rotation == 270;
            JSONObject out = new JSONObject();
            out.put("durationMs", durationMs);
            out.put("width", width);
            out.put("height", height);
            out.put("rotation", rotation);
            out.put("displayWidth", swap ? height : width);
            out.put("displayHeight", swap ? width : height);
            out.put("bitrate", bitrate);
            out.put("hasAudio", hasAudioTrack(context, uri));
            String mime = mimeOf(context, uri);
            out.put("mime", mime);
            return out;
        } finally {
            try { retriever.release(); } catch (Exception ignored) {}
        }
    }

    /**
     * Extrai a trilha de áudio (AAC) sem recodificar (remux
     * MediaExtractor -> MediaMuxer) para Music/Lumina/*.m4a.
     * Resolve {uri,path,name,size}; rejeita com o motivo real se não
     * houver áudio ou o codec não for AAC.
     */
    public JSONObject extractAudio(Context context, String uriStr) throws Exception {
        Uri uri = Uri.parse(uriStr);
        MediaExtractor extractor = new MediaExtractor();
        MediaMuxer muxer = null;
        File tmp = null;
        try {
            extractor.setDataSource(context, uri, null);
            int audioTrack = -1;
            MediaFormat audioFormat = null;
            String foundAudioMime = null;
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                MediaFormat format = extractor.getTrackFormat(i);
                String mime = format.getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) {
                    foundAudioMime = mime;
                    if ("audio/mp4a-latm".equals(mime) && audioTrack < 0) {
                        audioTrack = i;
                        audioFormat = format;
                    }
                }
            }
            if (foundAudioMime == null) {
                throw new Exception("Este vídeo não tem trilha de áudio");
            }
            if (audioTrack < 0) {
                throw new Exception("O áudio deste vídeo usa o codec " + foundAudioMime
                        + ", que não pode ser extraído sem recodificar (só AAC/.m4a)");
            }
            tmp = new File(context.getCacheDir(),
                    "lumina-audio-" + System.currentTimeMillis() + ".m4a");
            muxer = new MediaMuxer(tmp.getAbsolutePath(),
                    MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4);
            int muxTrack = muxer.addTrack(audioFormat);
            extractor.selectTrack(audioTrack);
            int bufferSize = 1024 * 1024;
            if (audioFormat.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
                bufferSize = Math.max(bufferSize,
                        audioFormat.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE));
            }
            ByteBuffer buffer = ByteBuffer.allocate(bufferSize);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            muxer.start();
            long offsetUs = -1;
            int written = 0;
            while (true) {
                int track = extractor.getSampleTrackIndex();
                if (track < 0) break;
                if (track != audioTrack) { extractor.advance(); continue; }
                buffer.clear();
                int size = extractor.readSampleData(buffer, 0);
                if (size < 0) break;
                long sampleTime = extractor.getSampleTime();
                if (offsetUs < 0) offsetUs = sampleTime;
                info.offset = 0;
                info.size = size;
                info.presentationTimeUs = Math.max(0, sampleTime - offsetUs);
                info.flags = (extractor.getSampleFlags()
                        & MediaExtractor.SAMPLE_FLAG_SYNC) != 0
                        ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0;
                muxer.writeSampleData(muxTrack, buffer, info);
                written++;
                extractor.advance();
            }
            try { muxer.stop(); } catch (Exception ignored) {}
            muxer.release();
            muxer = null;
            if (written == 0 || tmp.length() == 0) {
                throw new Exception("Nenhum áudio foi extraído deste vídeo");
            }
            String name = "Lumina audio " + System.currentTimeMillis() + ".m4a";
            return saveCopyToMediaStore(context, tmp, name, "audio/mp4",
                    "Music/Lumina", MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                    Environment.DIRECTORY_MUSIC);
        } finally {
            try { extractor.release(); } catch (Exception ignored) {}
            if (muxer != null) { try { muxer.release(); } catch (Exception ignored) {} }
            if (tmp != null && tmp.exists()) { try { tmp.delete(); } catch (Exception ignored) {} }
        }
    }

    // ------------------------------------------------------------------
    // Preparação (thread própria) e início (main thread)
    // ------------------------------------------------------------------

    private void prepareAndStart(Job job) {
        try {
            JSONObject optionsJson = job.request.optJSONObject("options");
            if (optionsJson == null) optionsJson = job.request; // tolerante
            Opts opts = parseOpts(optionsJson);
            JSONArray itemsJson = job.request.optJSONArray("items");
            if (itemsJson.length() > 50) {
                throw new Exception("Muitos itens de uma vez (máximo 50)");
            }
            List<ItemInfo> items = new ArrayList<>();
            boolean allImages = true;
            for (int i = 0; i < itemsJson.length(); i++) {
                JSONObject itemJson = itemsJson.optJSONObject(i);
                if (itemJson == null) throw new Exception("Item " + (i + 1) + " inválido");
                ItemInfo info = probeItem(job.context, itemJson, opts);
                items.add(info);
                if (!info.isImage) allImages = false;
            }
            boolean slideshow = allImages || !opts.format.isEmpty();

            List<String> notes = new ArrayList<>();
            int[] target = targetSize(items.get(0), opts, slideshow, notes);
            int targetW = target[0];
            int targetH = target[1];
            job.note = joinNotes(notes);

            List<EditedMediaItem> editedItems = new ArrayList<>();
            for (ItemInfo info : items) {
                editedItems.add(buildEditedItem(info, opts, slideshow));
            }
            EditedMediaItemSequence sequence =
                    new EditedMediaItemSequence(ImmutableList.copyOf(editedItems));

            // Efeitos da composição: tamanho final + overlays (texto/fade),
            // cujo tempo é o tempo da composição inteira.
            List<Effect> compositionEffects = new ArrayList<>();
            compositionEffects.add(Presentation.createForWidthAndHeight(
                    targetW, targetH, Presentation.LAYOUT_SCALE_TO_FIT));
            List<TextureOverlay> overlays = new ArrayList<>();
            if (slideshow && items.size() > 1) {
                long[] boundaries = new long[items.size() - 1];
                long acc = 0;
                long total = 0;
                for (int i = 0; i < items.size(); i++) {
                    total += items.get(i).outputDurationMs();
                    if (i < boundaries.length) {
                        acc += items.get(i).outputDurationMs();
                        boundaries[i] = acc;
                    }
                }
                Bitmap black = Bitmap.createBitmap(targetW, targetH, Bitmap.Config.ARGB_8888);
                black.eraseColor(Color.BLACK);
                overlays.add(TimedBitmapOverlay.fade(black, boundaries, total));
            }
            if (!opts.text.trim().isEmpty()) {
                Bitmap textBitmap = drawTextBitmap(opts, targetW, targetH);
                long endMs = opts.textEndMs;
                if (endMs >= 0 && endMs <= opts.textStartMs) {
                    throw new Exception("O texto precisa terminar depois de começar");
                }
                if (opts.textStartMs <= 0 && endMs < 0) {
                    overlays.add(BitmapOverlay.createStaticBitmapOverlay(textBitmap));
                } else {
                    overlays.add(TimedBitmapOverlay.window(textBitmap,
                            Math.max(0, opts.textStartMs), endMs));
                }
            }
            if (!overlays.isEmpty()) {
                compositionEffects.add(new OverlayEffect(ImmutableList.copyOf(overlays)));
            }
            Effects effects = new Effects(
                    ImmutableList.<AudioProcessor>of(),
                    ImmutableList.copyOf(compositionEffects));
            Composition composition = new Composition.Builder(sequence)
                    .setEffects(effects)
                    .build();

            File temp = new File(job.context.getCacheDir(),
                    "lumina-export-" + System.currentTimeMillis() + ".mp4");
            if (temp.exists()) { try { temp.delete(); } catch (Exception ignored) {} }
            job.tempFile = temp;

            if (job.cancelled || job.finished.get()) {
                finishWithError(job, "Exportação cancelada", "cancelled");
                return;
            }
            mainHandler.post(() -> startTransformer(job, composition, opts));
        } catch (Exception e) {
            if (job.cancelled) {
                finishWithError(job, "Exportação cancelada", "cancelled");
            } else {
                finishWithError(job, "Não foi possível exportar: " + messageOf(e), "error");
            }
        }
    }

    private void startTransformer(Job job, Composition composition, Opts opts) {
        if (job.finished.get()) return;
        if (job.cancelled) {
            finishWithError(job, "Exportação cancelada", "cancelled");
            return;
        }
        try {
            // Na 1.4.1 os MIME de saída vão no TransformationRequest
            // (os setters diretos no Builder só viraram o caminho
            // recomendado depois; o TransformationRequest foi removido
            // na 1.6, mas aqui ele é o caminho certo).
            TransformationRequest request = new TransformationRequest.Builder()
                    .setVideoMimeType("video/avc")
                    .setAudioMimeType("audio/mp4a-latm")
                    .build();
            Transformer.Builder builder = new Transformer.Builder(job.context)
                    .setTransformationRequest(request)
                    .addListener(new Transformer.Listener() {
                        @Override
                        public void onCompleted(Composition c, ExportResult result) {
                            onExportCompleted(job);
                        }

                        @Override
                        public void onError(Composition c, ExportResult result,
                                            ExportException exception) {
                            if (job.cancelled) {
                                finishWithError(job, "Exportação cancelada", "cancelled");
                            } else {
                                finishWithError(job,
                                        "Falha na exportação: " + messageOf(exception),
                                        "error");
                            }
                        }
                    });
            if (opts.bitrateKbps > 0) {
                VideoEncoderSettings settings = new VideoEncoderSettings.Builder()
                        .setBitrate(opts.bitrateKbps * 1000)
                        .build();
                builder.setEncoderFactory(new DefaultEncoderFactory.Builder(job.context)
                        .setRequestedVideoEncoderSettings(settings)
                        .setEnableFallback(true)
                        .build());
            }
            Transformer transformer = builder.build();
            job.transformer = transformer;
            transformer.start(composition, job.tempFile.getAbsolutePath());
            startPolling(job);
        } catch (Exception e) {
            finishWithError(job, "Não foi possível iniciar a exportação: "
                    + messageOf(e), "error");
        }
    }

    private void startPolling(Job job) {
        ProgressHolder holder = new ProgressHolder();
        job.pollRunnable = new Runnable() {
            @Override
            public void run() {
                if (job.finished.get()) return;
                Transformer t = job.transformer;
                if (t != null) {
                    try {
                        int state = t.getProgress(holder);
                        if (state == Transformer.PROGRESS_STATE_AVAILABLE) {
                            int percent = Math.max(0, Math.min(99, holder.progress));
                            job.lastPercent = percent;
                            notifyProgress(job, percent, "running");
                        }
                    } catch (Exception ignored) {
                    }
                }
                if (!job.finished.get()) {
                    mainHandler.postDelayed(this, PROGRESS_POLL_MS);
                }
            }
        };
        mainHandler.postDelayed(job.pollRunnable, PROGRESS_POLL_MS);
    }

    private void onExportCompleted(Job job) {
        // Copiar para o MediaStore fora da main thread.
        new Thread(() -> {
            try {
                if (job.cancelled || job.finished.get()) return;
                File temp = job.tempFile;
                if (temp == null || !temp.exists() || temp.length() == 0) {
                    throw new Exception("o arquivo exportado ficou vazio");
                }
                String name = "Lumina video " + System.currentTimeMillis() + ".mp4";
                JSONObject saved = saveCopyToMediaStore(job.context, temp, name,
                        "video/mp4", "Movies/Lumina",
                        MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
                        Environment.DIRECTORY_MOVIES);
                saved.put("jobId", job.jobId);
                if (!job.note.isEmpty()) saved.put("note", job.note);
                finishWithSuccess(job, saved);
            } catch (Exception e) {
                finishWithError(job, "Exportou, mas não foi possível salvar na galeria: "
                        + messageOf(e), "error");
            }
        }, "lumina-video-save").start();
    }

    private void finishWithSuccess(Job job, JSONObject result) {
        if (!job.finished.compareAndSet(false, true)) return;
        cleanup(job);
        notifyProgress(job, 100, "done");
        job.callback.onSuccess(result);
    }

    private void finishWithError(Job job, String message, String state) {
        if (!job.finished.compareAndSet(false, true)) return;
        cleanup(job);
        notifyProgress(job, job.lastPercent, state);
        job.callback.onError(message);
    }

    private void cleanup(Job job) {
        synchronized (lock) {
            if (currentJob == job) currentJob = null;
        }
        if (job.pollRunnable != null) mainHandler.removeCallbacks(job.pollRunnable);
        File temp = job.tempFile;
        if (temp != null && temp.exists()) {
            try { temp.delete(); } catch (Exception ignored) {}
        }
    }

    private void notifyProgress(Job job, int percent, String state) {
        try {
            job.progressListener.onProgress(job.jobId, percent, state);
        } catch (Exception ignored) {
        }
    }

    // ------------------------------------------------------------------
    // Opções, sondagem dos itens e tamanho de saída
    // ------------------------------------------------------------------

    private Opts parseOpts(JSONObject o) throws Exception {
        Opts opts = new Opts();
        opts.brightness = clamp(o.optDouble("brightness", 0), -1, 1);
        opts.contrast = clamp(o.optDouble("contrast", 0), -1, 1);
        opts.saturation = clamp(o.optDouble("saturation", 1), 0, 2);
        opts.temperature = clamp(o.optDouble("temperature", 0), -1, 1);
        opts.filter = o.optString("filter", "").trim().toLowerCase();
        if (!opts.filter.isEmpty()
                && !"vivid".equals(opts.filter) && !"warm".equals(opts.filter)
                && !"cool".equals(opts.filter) && !"mono".equals(opts.filter)
                && !"sepia".equals(opts.filter)) {
            throw new Exception("Filtro desconhecido: " + opts.filter);
        }
        opts.text = o.optString("text", "");
        opts.textStartMs = Math.max(0, o.optLong("textStartMs", 0));
        opts.textEndMs = o.optLong("textEndMs", -1);
        opts.textPosition = o.optString("textPosition", "bottom").trim().toLowerCase();
        if (!"top".equals(opts.textPosition) && !"center".equals(opts.textPosition)) {
            opts.textPosition = "bottom";
        }
        opts.textColor = o.optString("textColor", "#FFFFFF");
        opts.cropRatio = o.optString("cropRatio", "").trim();
        if (!opts.cropRatio.isEmpty() && parseRatio(opts.cropRatio) <= 0) {
            throw new Exception("Proporção de corte desconhecida: " + opts.cropRatio);
        }
        opts.cropCenterX = clamp(o.optDouble("cropCenterX", 0.5), 0, 1);
        opts.cropCenterY = clamp(o.optDouble("cropCenterY", 0.5), 0, 1);
        int rotation = o.optInt("rotation", 0);
        opts.rotation = ((rotation % 360) + 360) % 360;
        if (opts.rotation % 90 != 0) {
            throw new Exception("Rotação precisa ser 0, 90, 180 ou 270 graus");
        }
        opts.mirror = o.optBoolean("mirror", false);
        opts.removeAudio = o.optBoolean("removeAudio", false);
        opts.volume = clamp(o.optDouble("volume", 1), 0, 2);
        opts.maxHeight = Math.max(0, o.optInt("maxHeight", 0));
        opts.bitrateKbps = Math.max(0, Math.min(50000, o.optInt("bitrateKbps", 0)));
        opts.format = o.optString("format", "").trim();
        if (!opts.format.isEmpty() && parseRatio(opts.format) <= 0) {
            throw new Exception("Formato desconhecido: " + opts.format);
        }
        opts.secondsPerPhoto = o.optDouble("secondsPerPhoto", 3);
        if (opts.secondsPerPhoto <= 0) opts.secondsPerPhoto = 3;
        return opts;
    }

    private ItemInfo probeItem(Context context, JSONObject itemJson, Opts opts)
            throws Exception {
        String uriStr = itemJson.optString("uri", "");
        if (uriStr.isEmpty()) throw new Exception("Item sem uri");
        ItemInfo info = new ItemInfo();
        info.uri = Uri.parse(uriStr);
        info.mime = mimeOf(context, info.uri);
        info.clipStartMs = Math.max(0, itemJson.optLong("clipStartMs", 0));
        info.clipEndMs = itemJson.optLong("clipEndMs", -1);
        info.imageDurationMs = itemJson.optLong("imageDurationMs", 0);
        info.isImage = info.mime.startsWith("image/")
                || info.imageDurationMs > 0
                || (!opts.format.isEmpty() && !info.mime.startsWith("video/"));
        if (info.isImage) {
            long perPhoto = info.imageDurationMs > 0
                    ? info.imageDurationMs
                    : Math.round(opts.secondsPerPhoto * 1000.0);
            info.durationMs = Math.max(200, Math.min(60000, perPhoto));
            int[] dims = imageDims(context, info.uri);
            info.width = dims[0];
            info.height = dims[1];
        } else {
            MediaMetadataRetriever retriever = new MediaMetadataRetriever();
            try {
                retriever.setDataSource(context, info.uri);
                info.durationMs = parseLong(retriever.extractMetadata(
                        MediaMetadataRetriever.METADATA_KEY_DURATION), 0);
                int w = (int) parseLong(retriever.extractMetadata(
                        MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH), 0);
                int h = (int) parseLong(retriever.extractMetadata(
                        MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT), 0);
                int rotation = (int) parseLong(retriever.extractMetadata(
                        MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION), 0);
                if (rotation == 90 || rotation == 270) {
                    info.width = h;
                    info.height = w;
                } else {
                    info.width = w;
                    info.height = h;
                }
            } finally {
                try { retriever.release(); } catch (Exception ignored) {}
            }
            if (info.durationMs <= 0) {
                throw new Exception("Não foi possível ler este vídeo (formato não suportado?)");
            }
            if (info.clipStartMs >= info.durationMs) {
                throw new Exception("O início do corte está depois do fim do vídeo");
            }
            if (info.clipEndMs > info.durationMs) info.clipEndMs = info.durationMs;
            if (info.clipEndMs > 0 && info.clipEndMs <= info.clipStartMs) {
                throw new Exception("Trecho inválido: o fim precisa ser depois do início");
            }
        }
        if (info.width <= 0 || info.height <= 0) {
            info.width = 1080;
            info.height = 1920;
        }
        return info;
    }

    /**
     * Tamanho final: slideshow usa o formato (padrão 9:16); vídeo usa
     * as dimensões do primeiro item com corte/rotação aplicados.
     * Depois aplica maxHeight e o teto de 1920 no maior lado.
     */
    private int[] targetSize(ItemInfo first, Opts opts, boolean slideshow,
                             List<String> notes) {
        double w;
        double h;
        if (slideshow) {
            String format = opts.format.isEmpty() ? "9:16" : opts.format;
            if (opts.format.isEmpty()) {
                notes.add("Formato do slideshow não informado; usado 9:16.");
            }
            double ratio = parseRatio(format);
            if (ratio >= 1) { w = 1920; h = 1920 / ratio; }
            else { h = 1920; w = 1920 * ratio; }
            if ("1:1".equals(format)) { w = 1080; h = 1080; }
        } else {
            w = first.width;
            h = first.height;
            double crop = parseRatio(opts.cropRatio);
            if (crop > 0) {
                if (w / h > crop) w = h * crop;
                else h = w / crop;
            }
            if (opts.rotation == 90 || opts.rotation == 270) {
                double tmp = w; w = h; h = tmp;
            }
        }
        double scale = 1.0;
        double longest = Math.max(w, h);
        if (longest > MAX_LONG_SIDE) scale = Math.min(scale, MAX_LONG_SIDE / longest);
        if (opts.maxHeight > 0 && h > opts.maxHeight) {
            scale = Math.min(scale, opts.maxHeight / h);
        }
        if (scale < 1.0) {
            w *= scale;
            h *= scale;
            notes.add("Resolução reduzida para " + even(w) + "x" + even(h)
                    + " (limite do aparelho/maxHeight).");
        }
        return new int[]{even(w), even(h)};
    }

    // ------------------------------------------------------------------
    // EditedMediaItem por item (corte, cor, rotação, volume)
    // ------------------------------------------------------------------

    private EditedMediaItem buildEditedItem(ItemInfo info, Opts opts, boolean slideshow) {
        MediaItem.Builder mediaBuilder = new MediaItem.Builder().setUri(info.uri);
        if (!info.mime.isEmpty()) mediaBuilder.setMimeType(info.mime);
        if (info.isImage) {
            mediaBuilder.setImageDurationMs(info.durationMs);
        } else if (info.clipStartMs > 0 || info.clipEndMs > 0) {
            MediaItem.ClippingConfiguration.Builder clip =
                    new MediaItem.ClippingConfiguration.Builder()
                            .setStartPositionMs(info.clipStartMs);
            if (info.clipEndMs > 0) clip.setEndPositionMs(info.clipEndMs);
            mediaBuilder.setClippingConfiguration(clip.build());
        }

        List<Effect> videoEffects = new ArrayList<>();
        double crop = parseRatio(opts.cropRatio);
        if (crop > 0) {
            Crop cropEffect = cropEffect(info, crop, opts);
            if (cropEffect != null) videoEffects.add(cropEffect);
        }
        if (opts.rotation != 0 || opts.mirror) {
            // rotation do contrato é em sentido horário (como nos editores);
            // o Media3 gira em sentido anti-horário, daí o sinal trocado.
            videoEffects.add(new ScaleAndRotateTransformation.Builder()
                    .setScale(opts.mirror ? -1f : 1f, 1f)
                    .setRotationDegrees(-opts.rotation)
                    .build());
        }
        addColorEffects(videoEffects, opts);

        List<AudioProcessor> audioProcessors = new ArrayList<>();
        boolean removeAudio = opts.removeAudio || opts.volume <= 0;
        if (!info.isImage && !removeAudio && Math.abs(opts.volume - 1.0) > 0.001) {
            audioProcessors.add(new GainAudioProcessor((float) opts.volume));
        }

        EditedMediaItem.Builder builder = new EditedMediaItem.Builder(mediaBuilder.build())
                .setEffects(new Effects(
                        ImmutableList.copyOf(audioProcessors),
                        ImmutableList.copyOf(videoEffects)));
        if (info.isImage) {
            builder.setFrameRate(30);
        } else {
            builder.setRemoveAudio(removeAudio);
        }
        return builder.build();
    }

    /** Corte para a proporção pedida, centrado em cropCenterX/Y (NDC do Media3). */
    private Crop cropEffect(ItemInfo info, double targetRatio, Opts opts) {
        double sourceRatio = (double) info.width / (double) info.height;
        if (Math.abs(sourceRatio - targetRatio) < 0.01) return null;
        if (sourceRatio > targetRatio) {
            // Sobra largura: mantém uma fração da largura.
            double keep = targetRatio / sourceRatio;
            double leftFrac = clamp(opts.cropCenterX - keep / 2, 0, 1 - keep);
            float left = (float) (leftFrac * 2 - 1);
            float right = (float) ((leftFrac + keep) * 2 - 1);
            return new Crop(left, right, -1f, 1f);
        }
        // Sobra altura: mantém uma fração da altura (cropCenterY 0 = topo).
        double keep = sourceRatio / targetRatio;
        double topFrac = clamp(opts.cropCenterY - keep / 2, 0, 1 - keep);
        float top = (float) (1 - topFrac * 2);
        float bottom = (float) (1 - (topFrac + keep) * 2);
        return new Crop(-1f, 1f, bottom, top);
    }

    /**
     * Ajustes + filtro acumulados num conjunto só de efeitos:
     * Brightness/Contrast (-1..1), HslAdjustment (saturação -100..100)
     * e RgbAdjustment (temperatura/filtro). mono = RgbFilter cinza;
     * sepia = dessaturação + canais quentes (aproximação).
     */
    private void addColorEffects(List<Effect> effects, Opts opts) {
        double brightness = opts.brightness;
        double contrast = opts.contrast;
        double saturationAdj = (opts.saturation - 1.0) * 100.0;
        double r = 1.0, g = 1.0, b = 1.0;
        boolean mono = false;
        switch (opts.filter) {
            case "vivid":
                saturationAdj += 35;
                contrast += 0.15;
                break;
            case "warm":
                r *= 1.12; g *= 1.02; b *= 0.82;
                saturationAdj += 10;
                break;
            case "cool":
                r *= 0.85; g *= 0.98; b *= 1.15;
                saturationAdj += 5;
                break;
            case "mono":
                mono = true;
                break;
            case "sepia":
                saturationAdj -= 55;
                r *= 1.15; g *= 0.95; b *= 0.70;
                brightness += 0.03;
                break;
            default:
                break;
        }
        if (opts.temperature != 0) {
            r *= 1 + 0.22 * opts.temperature;
            b *= 1 - 0.22 * opts.temperature;
        }
        brightness = clamp(brightness, -1, 1);
        contrast = clamp(contrast, -1, 1);
        saturationAdj = clamp(saturationAdj, -100, 100);
        if (Math.abs(brightness) > 0.001) effects.add(new Brightness((float) brightness));
        if (Math.abs(contrast) > 0.001) effects.add(new Contrast((float) contrast));
        if (Math.abs(saturationAdj) > 0.5) {
            effects.add(new HslAdjustment.Builder()
                    .adjustSaturation((float) saturationAdj)
                    .build());
        }
        if (Math.abs(r - 1) > 0.001 || Math.abs(g - 1) > 0.001 || Math.abs(b - 1) > 0.001) {
            effects.add(new RgbAdjustment.Builder()
                    .setRedScale((float) clamp(r, 0, 2))
                    .setGreenScale((float) clamp(g, 0, 2))
                    .setBlueScale((float) clamp(b, 0, 2))
                    .build());
        }
        if (mono) effects.add(RgbFilter.createGrayscaleFilter());
    }

    // ------------------------------------------------------------------
    // Texto sobre o vídeo (bitmap do tamanho do quadro final)
    // ------------------------------------------------------------------

    /**
     * Desenha o texto num bitmap transparente do tamanho exato do
     * quadro de saída, já na posição pedida (top/center/bottom), com
     * contorno escuro para leitura. Assim o overlay usa as
     * configurações padrão (âncoras 0,0 e escala 1) sem matemática
     * de escala frágil.
     */
    private Bitmap drawTextBitmap(Opts opts, int width, int height) {
        Bitmap bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        float textSize = Math.max(28f, width * 0.058f);
        Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
        fill.setTypeface(Typeface.create(Typeface.DEFAULT, Typeface.BOLD));
        fill.setTextSize(textSize);
        fill.setTextAlign(Paint.Align.CENTER);
        int color = Color.WHITE;
        try {
            color = Color.parseColor(opts.textColor);
        } catch (Exception ignored) {
        }
        fill.setColor(color);
        Paint stroke = new Paint(fill);
        stroke.setStyle(Paint.Style.STROKE);
        stroke.setStrokeWidth(Math.max(3f, textSize / 9f));
        stroke.setColor(Color.argb(220, 0, 0, 0));

        float maxWidth = width * 0.9f;
        List<String> lines = wrapText(opts.text.trim(), fill, maxWidth);
        float lineHeight = textSize * 1.25f;
        float blockHeight = lineHeight * lines.size();
        float firstBaseline;
        if ("top".equals(opts.textPosition)) {
            firstBaseline = height * 0.06f + textSize;
        } else if ("center".equals(opts.textPosition)) {
            firstBaseline = (height - blockHeight) / 2f + textSize;
        } else {
            firstBaseline = height * 0.94f - blockHeight + textSize;
        }
        for (int i = 0; i < lines.size(); i++) {
            float y = firstBaseline + i * lineHeight;
            canvas.drawText(lines.get(i), width / 2f, y, stroke);
            canvas.drawText(lines.get(i), width / 2f, y, fill);
        }
        return bitmap;
    }

    private List<String> wrapText(String text, Paint paint, float maxWidth) {
        List<String> lines = new ArrayList<>();
        for (String paragraph : text.split("\n")) {
            StringBuilder current = new StringBuilder();
            for (String word : paragraph.split(" ")) {
                if (word.isEmpty()) continue;
                String candidate = current.length() == 0
                        ? word : current + " " + word;
                if (paint.measureText(candidate) <= maxWidth || current.length() == 0) {
                    current = new StringBuilder(candidate);
                } else {
                    lines.add(current.toString());
                    current = new StringBuilder(word);
                }
            }
            if (current.length() > 0) lines.add(current.toString());
        }
        if (lines.isEmpty()) lines.add(text);
        if (lines.size() > 6) {
            // Texto muito longo: mantém as 6 primeiras linhas.
            return new ArrayList<>(lines.subList(0, 6));
        }
        return lines;
    }

    /**
     * Overlay de bitmap com alpha dependente do tempo da composição:
     * modo janela (texto visível só entre startMs e endMs) ou modo
     * fade (preto que entra/sai nas fronteiras do slideshow, com
     * fade-in no início e fade-out no fim).
     */
    @OptIn(markerClass = UnstableApi.class)
    private static final class TimedBitmapOverlay extends BitmapOverlay {
        private final Bitmap bitmap;
        private final long startUs;
        private final long endUs;       // -1 = até o fim (modo janela)
        private final long[] boundariesMs; // null = modo janela
        private final long totalMs;

        private TimedBitmapOverlay(Bitmap bitmap, long startMs, long endMs,
                                   long[] boundariesMs, long totalMs) {
            this.bitmap = bitmap;
            this.startUs = startMs * 1000L;
            this.endUs = endMs < 0 ? -1 : endMs * 1000L;
            this.boundariesMs = boundariesMs;
            this.totalMs = totalMs;
        }

        static TimedBitmapOverlay window(Bitmap bitmap, long startMs, long endMs) {
            return new TimedBitmapOverlay(bitmap, startMs, endMs, null, 0);
        }

        static TimedBitmapOverlay fade(Bitmap black, long[] boundariesMs, long totalMs) {
            return new TimedBitmapOverlay(black, 0, -1, boundariesMs, totalMs);
        }

        @Override
        public Bitmap getBitmap(long presentationTimeUs) {
            return bitmap;
        }

        @Override
        public OverlaySettings getOverlaySettings(long presentationTimeUs) {
            float alpha;
            if (boundariesMs == null) {
                boolean visible = presentationTimeUs >= startUs
                        && (endUs < 0 || presentationTimeUs <= endUs);
                alpha = visible ? 1f : 0f;
            } else {
                alpha = fadeAlpha(presentationTimeUs / 1000L);
            }
            return new OverlaySettings.Builder()
                    .setAlphaScale(alpha)
                    .build();
        }

        private float fadeAlpha(long timeMs) {
            long half = FADE_MS / 2;
            // Fade-in no começo e fade-out no fim.
            if (timeMs < half) return 1f - (float) timeMs / (float) half;
            if (totalMs > 0 && timeMs > totalMs - half) {
                return clamp01((float) (timeMs - (totalMs - half)) / (float) half);
            }
            for (long boundary : boundariesMs) {
                long distance = Math.abs(timeMs - boundary);
                if (distance < half) return 1f - (float) distance / (float) half;
            }
            return 0f;
        }

        private static float clamp01(float v) {
            return Math.max(0f, Math.min(1f, v));
        }
    }

    /**
     * Ganho de volume em PCM (16-bit, float e 8-bit), com clamp para
     * não estourar. volume 0 vira removeAudio (sem trilha); aqui só
     * entram ganhos != 1.
     */
    @OptIn(markerClass = UnstableApi.class)
    private static final class GainAudioProcessor extends BaseAudioProcessor {
        private final float gain;

        GainAudioProcessor(float gain) {
            this.gain = gain;
        }

        @Override
        protected AudioProcessor.AudioFormat onConfigure(
                AudioProcessor.AudioFormat inputAudioFormat) {
            return inputAudioFormat;
        }

        @Override
        public void queueInput(ByteBuffer inputBuffer) {
            int remaining = inputBuffer.remaining();
            ByteBuffer output = replaceOutputBuffer(remaining);
            int encoding = inputAudioFormat.encoding;
            if (encoding == android.media.AudioFormat.ENCODING_PCM_FLOAT) {
                ByteBuffer in = inputBuffer.order(ByteOrder.nativeOrder());
                ByteBuffer out = output.order(ByteOrder.nativeOrder());
                while (in.remaining() >= 4) {
                    float sample = in.getFloat() * gain;
                    out.putFloat(Math.max(-1f, Math.min(1f, sample)));
                }
                while (in.hasRemaining()) out.put(in.get());
            } else if (encoding == android.media.AudioFormat.ENCODING_PCM_8BIT) {
                while (inputBuffer.hasRemaining()) {
                    int sample = (inputBuffer.get() & 0xFF) - 128;
                    int scaled = Math.round(sample * gain) + 128;
                    output.put((byte) Math.max(0, Math.min(255, scaled)));
                }
            } else {
                // PCM 16-bit (o caminho normal do Transformer).
                ByteBuffer in = inputBuffer.order(ByteOrder.nativeOrder());
                ByteBuffer out = output.order(ByteOrder.nativeOrder());
                while (in.remaining() >= 2) {
                    int sample = Math.round(in.getShort() * gain);
                    out.putShort((short) Math.max(-32768, Math.min(32767, sample)));
                }
                while (in.hasRemaining()) out.put(in.get());
            }
            inputBuffer.position(inputBuffer.limit());
            output.flip();
        }
    }

    // ------------------------------------------------------------------
    // Salvamento no MediaStore (mesmo caminho do trimVideo/saveMediaFile)
    // ------------------------------------------------------------------

    /**
     * Copia o arquivo pronto para a coleção/pasta pedida e resolve
     * {uri,path,name,size}. API 29+: insert com IS_PENDING; o nome
     * real é relido do MediaStore (ele pode renomear em colisão).
     * API < 29: arquivo direto + MediaScanner.
     */
    private JSONObject saveCopyToMediaStore(Context context, File src, String name,
                                            String mime, String relativePath,
                                            Uri collection, String legacyDirType)
            throws Exception {
        JSONObject out = new JSONObject();
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, relativePath);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            ContentResolver cr = context.getContentResolver();
            Uri uri = cr.insert(collection, values);
            if (uri == null) throw new Exception("MediaStore recusou o arquivo");
            try (InputStream in = new FileInputStream(src);
                 OutputStream os = cr.openOutputStream(uri)) {
                if (os == null) throw new Exception("sem fluxo de escrita no MediaStore");
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) != -1) os.write(buf, 0, n);
            } catch (Exception e) {
                try { cr.delete(uri, null, null); } catch (Exception ignored) {}
                throw e;
            }
            values.clear();
            values.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, values, null, null);
            String realName = name;
            String realPath = relativePath + "/" + name;
            try (Cursor c = cr.query(uri, new String[]{
                    MediaStore.MediaColumns.DISPLAY_NAME,
                    MediaStore.MediaColumns.RELATIVE_PATH}, null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    String dn = c.getString(0);
                    String rp = c.getString(1);
                    if (dn != null && !dn.isEmpty()) realName = dn;
                    if (rp != null && !rp.isEmpty()) {
                        realPath = (rp.endsWith("/") ? rp : rp + "/") + realName;
                    }
                }
            } catch (Exception ignored) {
            }
            out.put("uri", uri.toString());
            out.put("path", realPath);
            out.put("name", realName);
            out.put("size", src.length());
            return out;
        }
        File dir = new File(
                Environment.getExternalStoragePublicDirectory(legacyDirType), "Lumina");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new Exception("Não foi possível criar a pasta Lumina");
        }
        File file = new File(dir, name);
        int n = 1;
        while (file.exists()) {
            int dot = name.lastIndexOf('.');
            String stem = dot > 0 ? name.substring(0, dot) : name;
            String ext = dot > 0 ? name.substring(dot) : "";
            file = new File(dir, stem + "-" + (n++) + ext);
        }
        try (InputStream in = new FileInputStream(src);
             OutputStream os = new FileOutputStream(file)) {
            byte[] buf = new byte[65536];
            int r;
            while ((r = in.read(buf)) != -1) os.write(buf, 0, r);
        }
        MediaScannerConnection.scanFile(context,
                new String[]{file.getAbsolutePath()}, new String[]{mime}, null);
        out.put("uri", Uri.fromFile(file).toString());
        out.put("path", file.getAbsolutePath());
        out.put("name", file.getName());
        out.put("size", file.length());
        return out;
    }

    // ------------------------------------------------------------------
    // Utilidades
    // ------------------------------------------------------------------

    private boolean hasAudioTrack(Context context, Uri uri) {
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(context, uri, null);
            for (int i = 0; i < extractor.getTrackCount(); i++) {
                String mime = extractor.getTrackFormat(i)
                        .getString(MediaFormat.KEY_MIME);
                if (mime != null && mime.startsWith("audio/")) return true;
            }
        } catch (Exception ignored) {
        } finally {
            try { extractor.release(); } catch (Exception ignored) {}
        }
        return false;
    }

    private int[] imageDims(Context context, Uri uri) {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try {
            InputStream in = "file".equals(uri.getScheme())
                    ? new FileInputStream(new File(uri.getPath()))
                    : context.getContentResolver().openInputStream(uri);
            if (in != null) {
                try {
                    BitmapFactory.decodeStream(in, null, bounds);
                } finally {
                    try { in.close(); } catch (Exception ignored) {}
                }
            }
        } catch (Exception ignored) {
        }
        return new int[]{bounds.outWidth, bounds.outHeight};
    }

    private String mimeOf(Context context, Uri uri) {
        String mime = null;
        try {
            if ("content".equals(uri.getScheme())) {
                mime = context.getContentResolver().getType(uri);
            }
        } catch (Exception ignored) {
        }
        if (mime == null || mime.isEmpty()) {
            String path = uri.getPath();
            if (path != null) {
                int dot = path.lastIndexOf('.');
                if (dot >= 0 && dot < path.length() - 1) {
                    mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(
                            path.substring(dot + 1).toLowerCase());
                }
            }
        }
        return mime == null ? "" : mime;
    }

    /** "9:16" -> 0.5625; inválido -> -1. */
    private static double parseRatio(String ratio) {
        if (ratio == null || ratio.trim().isEmpty()) return -1;
        String[] parts = ratio.trim().split(":");
        if (parts.length != 2) return -1;
        try {
            double w = Double.parseDouble(parts[0].trim());
            double h = Double.parseDouble(parts[1].trim());
            if (w <= 0 || h <= 0) return -1;
            return w / h;
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private static int even(double value) {
        int v = (int) Math.round(value);
        if (v % 2 != 0) v -= 1;
        return Math.max(16, v);
    }

    private static double clamp(double value, double min, double max) {
        return Math.max(min, Math.min(max, value));
    }

    private static long parseLong(String value, long fallback) {
        if (value == null) return fallback;
        try {
            return Long.parseLong(value.trim());
        } catch (NumberFormatException e) {
            return fallback;
        }
    }

    private static String joinNotes(List<String> notes) {
        StringBuilder sb = new StringBuilder();
        for (String note : notes) {
            if (sb.length() > 0) sb.append(' ');
            sb.append(note);
        }
        return sb.toString();
    }

    private static String messageOf(Throwable e) {
        String message = e.getMessage();
        Throwable cause = e.getCause();
        if (cause != null && cause.getMessage() != null
                && !cause.getMessage().equals(message)) {
            message = (message == null ? "" : message + " — ") + cause.getMessage();
        }
        return message == null || message.isEmpty()
                ? e.getClass().getSimpleName() : message;
    }
}

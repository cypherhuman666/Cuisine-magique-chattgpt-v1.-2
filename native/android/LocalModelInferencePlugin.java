package fr.cuisinemagique.app.nativeai;

import android.app.ActivityManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.os.SystemClock;
import android.util.Log;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(name = "LocalModelInference")
public class LocalModelInferencePlugin extends Plugin {
    static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final String VISION_ID = "minicpm-v-4.7-1b";
    private static final long EXTRA_RAM_BYTES = 1024L * 1024L * 1024L;
    private static final String TAG = "CuisineMagiqueAI";
    private static final AtomicBoolean OPERATION_RUNNING = new AtomicBoolean();
    private static final AtomicBoolean CANCEL_REQUESTED = new AtomicBoolean();
    private static volatile String activeId;

    interface CheckProgress {
        void onStage(String stage, String state, String detail);
    }

    @PluginMethod
    public void status(PluginCall call) {
        String id = call.getString("id");
        JSObject result = new JSObject();
        result.put("id", id == null ? "" : id);
        result.put("active", id != null && id.equals(activeId));
        result.put("activeId", activeId == null ? "" : activeId);
        call.resolve(result);
    }

    @PluginMethod
    public void load(PluginCall call) {
        String id = call.getString("id");
        File model = modelFile(id);
        File projector = projectorFile(id);
        if (model == null || !model.isFile() || projector == null || !projector.isFile()) {
            call.reject("Installez et vérifiez d’abord les deux fichiers GGUF de ce modèle.");
            return;
        }

        EXECUTOR.execute(() -> {
            activeId = null;
            try {
                NativeLlama.unload();
                NativeLlama.resetCancellation();
                ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
                ActivityManager manager = (ActivityManager) getContext().getSystemService(android.content.Context.ACTIVITY_SERVICE);
                if (manager == null) throw new IOException("Impossible de vérifier la mémoire disponible de l’appareil.");
                manager.getMemoryInfo(memory);
                long weights = model.length() + projector.length();
                long required = weights + EXTRA_RAM_BYTES;
                if (memory.lowMemory || memory.availMem < required) {
                    throw new IOException(String.format(Locale.ROOT,
                        "RAM insuffisante : disponible=%s Mio, estimation minimale=%s Mio (poids+projecteur+réserve native de 1024 Mio).",
                        memory.availMem / (1024L * 1024L), required / (1024L * 1024L)));
                }

                String error = NativeLlama.load(model.getAbsolutePath(), projector.getAbsolutePath());
                if (error != null && !error.isEmpty()) throw new IOException(error);
                activeId = id;
                JSObject result = new JSObject();
                result.put("id", id);
                result.put("active", true);
                call.resolve(result);
            } catch (Exception e) {
                Log.e(TAG, "Chargement GGUF échoué: " + e.getMessage(), e);
                call.reject("Chargement GGUF impossible : " + e.getMessage(), e);
            } catch (OutOfMemoryError e) {
                NativeLlama.unload();
                call.reject("Mémoire native insuffisante pendant le chargement GGUF.",
                    new Exception("Mémoire native insuffisante pendant le chargement GGUF.", e));
            }
        });
    }

    @PluginMethod
    public void unload(PluginCall call) {
        String id = call.getString("id");
        EXECUTOR.execute(() -> {
            if (id == null || id.equals(activeId)) {
                NativeLlama.unload();
                activeId = null;
            }
            JSObject result = new JSObject();
            result.put("active", false);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void cancelOperation(PluginCall call) {
        cancelCheck();
        call.resolve(new JSObject());
    }

    @PluginMethod
    public void runVision(PluginCall call) {
        String prompt = call.getString("prompt");
        String encodedImage = call.getString("image");
        if (!VISION_ID.equals(activeId)) {
            call.reject("Chargez MiniCPM-V avant l’analyse d’image.");
            return;
        }
        if (prompt == null || encodedImage == null) {
            call.reject("Le prompt et l’image sont obligatoires.");
            return;
        }
        if (encodedImage.length() > 12 * 1024 * 1024) {
            call.reject("L’image est trop volumineuse après compression.");
            return;
        }
        if (!OPERATION_RUNNING.compareAndSet(false, true)) {
            call.reject("Une opération native est déjà en cours.");
            return;
        }
        CANCEL_REQUESTED.set(false);
        NativeLlama.resetCancellation();
        EXECUTOR.execute(() -> {
            try {
                byte[] image = Base64.decode(encodedImage, Base64.DEFAULT);
                if (image.length == 0) throw new IOException("L’image reçue est vide.");
                String text = NativeLlama.generateVision(prompt, image, 512);
                checkCancelled();
                JSObject result = new JSObject();
                result.put("text", text);
                call.resolve(result);
            } catch (Exception e) {
                Log.e(TAG, "Inférence vision échouée: " + e.getMessage(), e);
                call.reject("Inférence vision impossible : " + e.getMessage(), e);
            } catch (OutOfMemoryError e) {
                NativeLlama.unload();
                activeId = null;
                Log.e(TAG, "Mémoire native insuffisante pendant l’inférence vision.", e);
                call.reject("Mémoire native insuffisante pendant l’inférence vision.",
                    new Exception("Mémoire native insuffisante pendant l’inférence vision.", e));
            } finally {
                OPERATION_RUNNING.set(false);
            }
        });
    }

    static JSObject runCheck(Context context, String id, File model, File projector,
                             String expectedModelSha256, String expectedProjectorSha256, CheckProgress progress) throws IOException {
        if (!OPERATION_RUNNING.compareAndSet(false, true)) {
            throw new IOException("Un test de modèle est déjà en cours.");
        }
        activeId = null;
        JSObject result = new JSObject();
        long start = SystemClock.elapsedRealtime();
        String currentStage = "files";
        try {
            NativeLlama.unload();
            checkCancelled();

            long stageStart = beginStage(progress, "files");
            verifyGgufHeader(model);
            verifyGgufHeader(projector);
            String modelSha256 = sha256(model);
            String projectorSha256 = sha256(projector);
            if (expectedModelSha256 != null && !expectedModelSha256.isEmpty() && !expectedModelSha256.equals(modelSha256)) {
                throw new IOException("Le SHA-256 du GGUF modèle ne correspond plus au manifeste.");
            }
            if (expectedProjectorSha256 != null && !expectedProjectorSha256.isEmpty()
                && !expectedProjectorSha256.equals(projectorSha256)) {
                throw new IOException("Le SHA-256 du projecteur ne correspond plus au manifeste.");
            }
            result.put("modelBytes", model.length());
            result.put("projectorBytes", projector.length());
            result.put("modelSha256", modelSha256);
            result.put("projectorSha256", projectorSha256);
            completeStage(progress, result, "files", stageStart,
                "GGUF valides, tailles et SHA-256 calculés.");

            currentStage = "engine";
            stageStart = beginStage(progress, "engine");
            ActivityManager manager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
            if (manager == null) throw new IOException("Impossible de vérifier la mémoire disponible de l’appareil.");
            ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
            manager.getMemoryInfo(memory);
            long required = model.length() + projector.length() + EXTRA_RAM_BYTES;
            result.put("availableRamBytes", memory.availMem);
            result.put("totalRamBytes", memory.totalMem);
            result.put("estimatedMinimumRamBytes", required);
            Log.i(TAG, "test.memory availableBytes=" + memory.availMem + " totalBytes=" + memory.totalMem
                + " estimatedMinimumBytes=" + required + " lowMemory=" + memory.lowMemory);
            if (memory.lowMemory || memory.availMem < required) {
                throw new IOException(String.format(Locale.ROOT,
                    "RAM insuffisante : disponible=%s Mio, estimation minimale=%s Mio.",
                    memory.availMem / (1024L * 1024L), required / (1024L * 1024L)));
            }

            checkCancelled();
            String error = NativeLlama.load(model.getAbsolutePath(), projector.getAbsolutePath());
            if (error != null && !error.isEmpty()) throw new IOException(error);
            checkCancelled();
            activeId = id;
            result.put("contextTokens", 4096);
            result.put("threads", Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors() - 1)));
            completeStage(progress, result, "engine", stageStart,
                "llama.cpp, contexte 4096 et projecteur GGUF initialisés.");

            currentStage = "text";
            stageStart = beginStage(progress, "text");
            checkCancelled();
            String text = NativeLlama.generateText("Reply with the single word TEST.", 32);
            if (text == null || !text.toUpperCase(Locale.ROOT).contains("TEST")) {
                throw new IOException("Le moteur est chargé, mais la génération textuelle n’a pas répondu TEST : " + printable(text));
            }
            result.put("textResponse", printable(text));
            completeStage(progress, result, "text", stageStart, "Génération textuelle vérifiée.");

            currentStage = "vision";
            stageStart = beginStage(progress, "vision");
            checkCancelled();
            if (VISION_ID.equals(id)) {
                Bitmap bitmap = Bitmap.createBitmap(384, 384, Bitmap.Config.ARGB_8888);
                Canvas canvas = new Canvas(bitmap);
                canvas.drawColor(Color.WHITE);
                Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
                paint.setColor(Color.RED);
                canvas.drawCircle(112, 192, 72, paint);
                paint.setColor(Color.BLUE);
                canvas.drawRect(228, 112, 356, 272, paint);
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)) {
                    throw new IOException("Création de l’image de test impossible.");
                }
                bitmap.recycle();
                String vision = NativeLlama.generateVision(
                    "Name the two colored shapes in this image. Include both color and shape. Image : <__media__>",
                    bytes.toByteArray(), 64);
                String normalized = vision.toLowerCase(Locale.ROOT);
                boolean redCircle = (normalized.contains("red") || normalized.contains("rouge"))
                    && (normalized.contains("circle") || normalized.contains("circular") || normalized.contains("round")
                        || normalized.contains("cercle") || normalized.contains("rond"));
                boolean blueSquare = (normalized.contains("blue") || normalized.contains("bleu"))
                    && (normalized.contains("rectangle") || normalized.contains("rectangular") || normalized.contains("square"));
                if (!redCircle || !blueSquare) {
                    throw new IOException("Le projecteur a répondu, mais la description ne confirme pas les deux formes de l’image (cercle rouge et rectangle bleu) : " + printable(vision));
                }
                result.put("visionResponse", printable(vision));
            } else {
                result.put("visionResponse", "Non applicable à ce modèle.");
                JSObject step = new JSObject();
                step.put("status", "skipped");
                step.put("durationMs", 0);
                step.put("detail", "Ce modèle n’est pas destiné à l’analyse d’image.");
                result.put("vision", step);
                progress.onStage("vision", "skipped", "Ce modèle n’est pas destiné à l’analyse d’image.");
            }
            if (VISION_ID.equals(id)) {
                completeStage(progress, result, "vision", stageStart,
                    "Réponse vérifiée contre le cercle rouge et le rectangle bleu.");
            }
            result.put("success", true);
            result.put("totalDurationMs", SystemClock.elapsedRealtime() - start);
            return result;
        } catch (OutOfMemoryError e) {
            String detail = "Mémoire native insuffisante pendant le test.";
            reportFailure(progress, currentStage, detail);
            throw new IOException("Étape " + currentStage + " échouée : " + detail, e);
        } catch (IOException e) {
            reportFailure(progress, currentStage, e.getMessage());
            throw new IOException("Étape " + currentStage + " échouée : " + e.getMessage(), e);
        } catch (RuntimeException e) {
            reportFailure(progress, currentStage, e.getMessage());
            throw new IOException("Étape " + currentStage + " interrompue : " + e.getMessage(), e);
        } finally {
            NativeLlama.unload();
            activeId = null;
            CANCEL_REQUESTED.set(false);
            OPERATION_RUNNING.set(false);
        }
    }

    static void cancelCheck() {
        CANCEL_REQUESTED.set(true);
        NativeLlama.cancel();
    }

    static void prepareCheck() {
        CANCEL_REQUESTED.set(false);
        NativeLlama.resetCancellation();
    }

    private static long beginStage(CheckProgress progress, String stage) throws IOException {
        checkCancelled();
        Log.i(TAG, "test.stage.start stage=" + stage);
        progress.onStage(stage, "running", "");
        return SystemClock.elapsedRealtime();
    }

    private static void completeStage(CheckProgress progress, JSObject result, String stage, long start, String detail) {
        long duration = SystemClock.elapsedRealtime() - start;
        JSObject step = new JSObject();
        step.put("status", "passed");
        step.put("durationMs", duration);
        step.put("detail", detail);
        result.put(stage, step);
        Log.i(TAG, "test.stage.passed stage=" + stage + " durationMs=" + duration + " detail=" + detail);
        progress.onStage(stage, "passed", detail);
    }

    private static void reportFailure(CheckProgress progress, String stage, String detail) {
        Log.e(TAG, "test.stage.failed stage=" + stage + " detail=" + detail);
        progress.onStage(stage, "failed", detail);
    }

    private static void checkCancelled() throws IOException {
        if (CANCEL_REQUESTED.get()) throw new IOException("Test annulé; l’opération native a été interrompue.");
    }

    private static void verifyGgufHeader(File file) throws IOException {
        if (file == null || !file.isFile()) throw new IOException("Fichier GGUF absent.");
        if (file.length() < 24) throw new IOException("Fichier GGUF trop petit ou incomplet : " + file.getName() + ".");
        byte[] header = new byte[24];
        try (FileInputStream input = new FileInputStream(file)) {
            int offset = 0;
            while (offset < header.length) {
                int count = input.read(header, offset, header.length - offset);
                if (count < 0) throw new IOException("En-tête GGUF incomplet : " + file.getName() + ".");
                offset += count;
            }
        }
        ByteBuffer data = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN);
        if (data.get() != 'G' || data.get() != 'G' || data.get() != 'U' || data.get() != 'F') {
            throw new IOException("Signature GGUF invalide : " + file.getName() + ".");
        }
        int version = data.getInt();
        long tensors = data.getLong();
        long metadata = data.getLong();
        if ((version != 2 && version != 3) || tensors <= 0 || metadata <= 0) {
            throw new IOException("En-tête GGUF ou paramètres invalides : fichier=" + file.getName()
                + ", version=" + version + ", tenseurs=" + tensors + ", métadonnées=" + metadata + ".");
        }
    }

    private static String sha256(File file) throws IOException {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (FileInputStream input = new FileInputStream(file)) {
                byte[] buffer = new byte[1024 * 1024];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    checkCancelled();
                    digest.update(buffer, 0, count);
                }
            }
            StringBuilder result = new StringBuilder(64);
            for (byte value : digest.digest()) result.append(String.format(Locale.ROOT, "%02x", value & 0xff));
            return result.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("SHA-256 indisponible sur cet appareil.", e);
        }
    }

    private static String printable(String value) {
        if (value == null) return "";
        String text = value.trim().replaceAll("\\s+", " ");
        return text.length() <= 300 ? text : text.substring(0, 300) + "…";
    }

    @PluginMethod
    public void runAnalysis(PluginCall call) {
        String prompt = call.getString("prompt");
        if (activeId == null) {
            call.reject("Chargez un modèle GGUF avant l’analyse.");
            return;
        }
        if (prompt == null || prompt.length() > 64000) {
            call.reject("Le prompt d’analyse est absent ou trop volumineux.");
            return;
        }
        if (!OPERATION_RUNNING.compareAndSet(false, true)) {
            call.reject("Une opération native est déjà en cours.");
            return;
        }
        CANCEL_REQUESTED.set(false);
        NativeLlama.resetCancellation();
        EXECUTOR.execute(() -> {
            try {
                String text = NativeLlama.generateText(prompt, 768);
                checkCancelled();
                JSObject result = new JSObject();
                result.put("text", text);
                call.resolve(result);
            } catch (Exception e) {
                Log.e(TAG, "Inférence texte échouée: " + e.getMessage(), e);
                call.reject("Inférence texte impossible : " + e.getMessage(), e);
            } catch (OutOfMemoryError e) {
                NativeLlama.unload();
                activeId = null;
                Log.e(TAG, "Mémoire native insuffisante pendant l’inférence texte.", e);
                call.reject("Mémoire native insuffisante pendant l’inférence texte.",
                    new Exception("Mémoire native insuffisante pendant l’inférence texte.", e));
            } finally {
                OPERATION_RUNNING.set(false);
            }
        });
    }

    private File modelFile(String id) {
        if (!VISION_ID.equals(id) && !"gemma-4-e4b".equals(id)) return null;
        String name = VISION_ID.equals(id) ? "MiniCPM-V-4_7-1B-Q4_K_M.gguf" : "gemma-4-E4B-it-Q4_0.gguf";
        return new File(new File(getContext().getFilesDir(), "models/" + id), name);
    }

    private File projectorFile(String id) {
        if (VISION_ID.equals(id)) {
            return new File(new File(getContext().getFilesDir(), "models/" + id), "mmproj-model-f16.gguf");
        }
        if ("gemma-4-e4b".equals(id)) {
            return new File(new File(getContext().getFilesDir(), "models/" + id), "mmproj-gemma-4-E4B-it-BF16.gguf");
        }
        return null;
    }
}

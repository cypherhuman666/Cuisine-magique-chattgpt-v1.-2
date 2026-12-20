package fr.cuisinemagique.app.nativeai;

import android.app.ActivityManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LocalModelInference")
public class LocalModelInferencePlugin extends Plugin {
    interface CheckProgress {
        void onProgress(String message);
    }

    static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final String VISION_ID = "minicpm-v-4.7-1b";
    private static final String QWEN_4B_ID = "qwen35-4b";
    private static final String QWEN_2B_ID = "qwen35-2b";
    private static final long EXTRA_RAM_BYTES = 1024L * 1024L * 1024L;
    private static volatile String activeId;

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
        if (!QWEN_4B_ID.equals(id) && !QWEN_2B_ID.equals(id)) {
            call.reject("Seuls les profils Qwen3.5 actifs peuvent être chargés; les modèles archivés sont bloqués.");
            return;
        }
        File model = modelFile(id);
        File projector = projectorFile(id);
        if (model == null || !model.isFile() || projector == null || !projector.isFile()) {
            call.reject("Installez et vérifiez d’abord les deux fichiers GGUF de ce modèle.");
            return;
        }
        int nCtx = call.getInt("nCtx", contextSize(id));
        int nBatch = call.getInt("nBatch", batchSize(id));
        int nUbatch = call.getInt("nUbatch", ubatchSize(id));
        if (nCtx != contextSize(id) || nBatch != batchSize(id) || nUbatch != ubatchSize(id)) {
            call.reject("Les paramètres llama.cpp ne correspondent pas au profil actif " + id + ".");
            return;
        }

        EXECUTOR.execute(() -> {
            activeId = null;
            try {
                NativeLlama.unload();
                ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
                ActivityManager manager = (ActivityManager) getContext().getSystemService(android.content.Context.ACTIVITY_SERVICE);
                if (manager == null) throw new IOException("Impossible de vérifier la mémoire disponible de l’appareil.");
                manager.getMemoryInfo(memory);
                long weights = model.length() + projector.length();
                if (memory.availMem < weights + EXTRA_RAM_BYTES) {
                    throw new IOException("Mémoire vive insuffisante pour ce modèle. Choisissez un modèle plus petit ou un appareil avec davantage de RAM.");
                }

                NativeLlama.resetLoadCancellation();
                String error = NativeLlama.load(model.getAbsolutePath(), projector.getAbsolutePath(),
                    expectedArchitecture(id), nCtx, nBatch, nUbatch);
                if (error != null && !error.isEmpty()) throw new IOException(error);
                activeId = id;
                JSObject result = new JSObject();
                result.put("id", id);
                result.put("active", true);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Chargement GGUF impossible : " + e.getMessage(), e);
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
    public void runVision(PluginCall call) {
        String prompt = call.getString("prompt");
        String encodedImage = call.getString("image");
        if (!isVisionModel(activeId)) {
            call.reject("Chargez un modèle multimodal avant l’analyse d’image.");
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
        EXECUTOR.execute(() -> {
            try {
                byte[] image = Base64.decode(encodedImage, Base64.DEFAULT);
                if (image.length == 0) throw new IOException("L’image reçue est vide.");
                String text = NativeLlama.generateVision(prompt, image, 512);
                JSObject result = new JSObject();
                result.put("text", text);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Inférence vision impossible : " + e.getMessage(), e);
            }
        });
    }

    static void runCheck(Context context, String id, File model, File projector,
            java.util.concurrent.atomic.AtomicBoolean cancelled, CheckProgress progress,
            int nCtx, int nBatch, int nUbatch) throws IOException {
        if (!QWEN_4B_ID.equals(id) && !QWEN_2B_ID.equals(id)) {
            throw new IOException("Test refusé : " + id + " n’est pas un profil Qwen3.5 actif.");
        }
        if (nCtx != contextSize(id) || nBatch != batchSize(id) || nUbatch != ubatchSize(id)) {
            throw new IOException("Paramètres llama.cpp incohérents pour le profil " + id + ".");
        }
        if (!model.isFile() || !projector.isFile()) throw new IOException("Fichier modèle ou mmproj absent.");
        File modelDirectory = new File(context.getFilesDir(), "models/" + id);
        String expectedModelName = QWEN_4B_ID.equals(id) ? "Qwen3.5-4B-Q4_K_M.gguf" : "Qwen3.5-2B-Q4_K_M.gguf";
        if (!model.getAbsoluteFile().equals(new File(modelDirectory, expectedModelName).getAbsoluteFile())
                || !projector.getAbsoluteFile().equals(new File(modelDirectory, "mmproj-F16.gguf").getAbsoluteFile())) {
            throw new IOException("Chemins modèle/mmproj incohérents avec le slot actif " + id + ".");
        }
        if (cancelled.get()) throw new IOException("Test natif annulé.");
        activeId = null;
        NativeLlama.unload();
        ActivityManager manager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
        if (manager == null) throw new IOException("Impossible de vérifier la mémoire disponible de l’appareil.");
        ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
        manager.getMemoryInfo(memory);
        if (memory.totalMem < minimumRamGb(id) * 1024L * 1024L * 1024L) {
            throw new IOException("Ce modèle recommande au moins " + minimumRamGb(id) +
                " Go de RAM totale. Choisissez le profil Android standard si l’appareil a moins de mémoire.");
        }
        if (memory.availMem < model.length() + projector.length() + EXTRA_RAM_BYTES) {
            throw new IOException("Mémoire vive insuffisante pour exécuter ce modèle sur cet appareil.");
        }
        report(progress, "Ressources disponibles : " + (memory.availMem / (1024L * 1024L)) +
            " Mio; modèle " + (model.length() / (1024L * 1024L)) + " Mio; projecteur " +
            (projector.length() / (1024L * 1024L)) + " Mio.");
        try {
            NativeLlama.resetLoadCancellation();
            checkCancelled(cancelled);
            report(progress, "Diagnostic texte : chargement du GGUF sans mmproj…");
            ensureLoadedWithStage(NativeLlama.load(model.getAbsolutePath(), "", expectedArchitecture(id),
                nCtx, nBatch, nUbatch), "Chargement GGUF texte", id);
            checkCancelled(cancelled);
            report(progress, "Diagnostic texte : génération du mot de contrôle…");
            String textResult = NativeLlama.generateText("Réponds uniquement par TEST.", 16);
            ensureTestOutput(textResult, "TEST", id + " n’a pas produit la réponse de test texte attendue.");
            NativeLlama.unload();

            NativeLlama.resetLoadCancellation();
            checkCancelled(cancelled);
            report(progress, "Diagnostic vision : chargement du GGUF et du mmproj " +
                projector.getName() + " (" + (projector.length() / (1024L * 1024L)) + " Mio)…");
            ensureLoadedWithStage(NativeLlama.load(model.getAbsolutePath(), projector.getAbsolutePath(),
                expectedArchitecture(id), nCtx, nBatch, nUbatch), "Chargement du projecteur mmproj", id);
            activeId = id;
            Bitmap bitmap = Bitmap.createBitmap(224, 224, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            canvas.drawColor(Color.WHITE);
            Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
            paint.setColor(Color.BLACK);
            paint.setTextSize(64f);
            paint.setTextAlign(Paint.Align.CENTER);
            canvas.drawText("TEST", 112f, 132f, paint);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)) {
                bitmap.recycle();
                throw new IOException("Création de l’image de test impossible.");
            }
            bitmap.recycle();
            checkCancelled(cancelled);
            report(progress, "Diagnostic vision : reconnaissance du mot dans l’image…");
            String result = NativeLlama.generateVisionDiagnostic(
                "Lis le mot écrit au centre de l’image. Réponds uniquement par ce mot. Image : <__media__>",
                bytes.toByteArray(), 16, message -> report(progress, message));
            ensureTestOutput(result, "TEST", id + " n’a pas reconnu le mot de test avec le mmproj.");
        } finally {
            NativeLlama.unload();
            activeId = null;
        }
    }

    private static void ensureLoadedWithStage(String error, String stage, String id) throws IOException {
        if (error != null && !error.isEmpty()) throw new IOException(stage + " pour " + id + " : " + error);
    }

    private static void ensureTestOutput(String result, String expected, String error) throws IOException {
        if (result == null || !result.toUpperCase(Locale.ROOT).contains(expected)) {
            throw new IOException(error);
        }
    }

    private static boolean isVisionModel(String id) {
        return VISION_ID.equals(id) || QWEN_4B_ID.equals(id) || QWEN_2B_ID.equals(id)
            || "gemma-4-e2b".equals(id) || "gemma-4-e4b".equals(id);
    }

    private static int contextSize(String id) {
        return QWEN_2B_ID.equals(id) ? 1536 : "gemma-4-e4b".equals(id) ? 4096 : 2048;
    }

    private static int batchSize(String id) {
        return QWEN_4B_ID.equals(id) ? 256 : 128;
    }

    private static int ubatchSize(String id) {
        return 128;
    }

    private static int minimumRamGb(String id) {
        return QWEN_4B_ID.equals(id) ? 8 : QWEN_2B_ID.equals(id) ? 6 : "gemma-4-e4b".equals(id) ? 12 : 8;
    }

    private static String expectedArchitecture(String id) {
        return QWEN_4B_ID.equals(id) || QWEN_2B_ID.equals(id) ? "qwen35" : "";
    }

    private static void checkCancelled(java.util.concurrent.atomic.AtomicBoolean cancelled) throws IOException {
        if (cancelled.get()) throw new IOException("Test natif annulé.");
    }

    private static void report(CheckProgress progress, String message) {
        if (progress != null) progress.onProgress(message);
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
        EXECUTOR.execute(() -> {
            try {
                String text = NativeLlama.generateText(prompt, 768);
                JSObject result = new JSObject();
                result.put("text", text);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Inférence texte impossible : " + e.getMessage(), e);
            }
        });
    }

    private File modelFile(String id) {
        String name;
        if (VISION_ID.equals(id)) name = "MiniCPM-V-4_7-1B-Q4_K_M.gguf";
        else if (QWEN_4B_ID.equals(id)) name = "Qwen3.5-4B-Q4_K_M.gguf";
        else if (QWEN_2B_ID.equals(id)) name = "Qwen3.5-2B-Q4_K_M.gguf";
        else if ("gemma-4-e2b".equals(id)) name = "gemma-4-E2B-it-Q4_0.gguf";
        else if ("gemma-4-e4b".equals(id)) name = "gemma-4-E4B-it-Q4_0.gguf";
        else return null;
        return new File(new File(getContext().getFilesDir(), "models/" + id), name);
    }

    private File projectorFile(String id) {
        if (QWEN_4B_ID.equals(id) || QWEN_2B_ID.equals(id)) {
            return new File(new File(getContext().getFilesDir(), "models/" + id), "mmproj-F16.gguf");
        }
        if (VISION_ID.equals(id)) {
            return new File(new File(getContext().getFilesDir(), "models/" + id), "mmproj-model-f16.gguf");
        }
        if ("gemma-4-e2b".equals(id)) {
            return new File(new File(getContext().getFilesDir(), "models/" + id), "mmproj-gemma-4-E2B-it-Q8_0.gguf");
        }
        if ("gemma-4-e4b".equals(id)) {
            return new File(new File(getContext().getFilesDir(), "models/" + id), "mmproj-gemma-4-E4B-it-BF16.gguf");
        }
        return null;
    }
}

package fr.cuisinemagique.app.nativeai;

import android.app.ActivityManager;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "LocalModelInference")
public class LocalModelInferencePlugin extends Plugin {
    static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final String VISION_ID = "minicpm-v-4.7-1b";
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
                ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
                ActivityManager manager = (ActivityManager) getContext().getSystemService(android.content.Context.ACTIVITY_SERVICE);
                if (manager == null) throw new IOException("Impossible de vérifier la mémoire disponible de l’appareil.");
                manager.getMemoryInfo(memory);
                long weights = model.length() + projector.length();
                if (memory.availMem < weights + EXTRA_RAM_BYTES) {
                    throw new IOException("Mémoire vive insuffisante pour ce modèle. Choisissez un modèle plus petit ou un appareil avec davantage de RAM.");
                }

                String error = NativeLlama.load(model.getAbsolutePath(), projector.getAbsolutePath());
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

    @PluginMethod
    public void runAnalysis(PluginCall call) {
        String prompt = call.getString("prompt");
        if (activeId == null) {
            call.reject("Chargez un modèle GGUF avant l’analyse.");
            return;
        }

        static void runCheck(Context context, String id, File model, File projector) throws IOException {
            activeId = null;
            NativeLlama.unload();
            ActivityManager manager = (ActivityManager) context.getSystemService(Context.ACTIVITY_SERVICE);
            if (manager == null) throw new IOException("Impossible de vérifier la mémoire disponible de l’appareil.");
            ActivityManager.MemoryInfo memory = new ActivityManager.MemoryInfo();
            manager.getMemoryInfo(memory);
            if (memory.availMem < model.length() + projector.length() + EXTRA_RAM_BYTES) {
                throw new IOException("Mémoire vive insuffisante pour exécuter ce modèle sur cet appareil.");
            }
            String error = NativeLlama.load(model.getAbsolutePath(), projector.getAbsolutePath());
            if (error != null && !error.isEmpty()) throw new IOException(error);
            activeId = id;
            try {
                String result;
                if (VISION_ID.equals(id)) {
                    Bitmap bitmap = Bitmap.createBitmap(224, 224, Bitmap.Config.ARGB_8888);
                    Canvas canvas = new Canvas(bitmap);
                    canvas.drawColor(Color.WHITE);
                    ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                    if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes)) {
                        throw new IOException("Création de l’image de test impossible.");
                    }
                    bitmap.recycle();
                    result = NativeLlama.generateVision("Décris brièvement cette image de test. Image : <__media__>", bytes.toByteArray(), 16);
                } else {
                    result = NativeLlama.generateText("Réponds uniquement par TEST.", 16);
                }
                if (result == null || result.trim().isEmpty()) throw new IOException("Le modèle n’a produit aucune réponse.");
            } finally {
                NativeLlama.unload();
                activeId = null;
            }
        }

        static void clearActiveModel() {
            activeId = null;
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

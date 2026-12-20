package fr.cuisinemagique.app.nativeai;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.net.Uri;
import android.provider.OpenableColumns;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;

@CapacitorPlugin(name = "ModelManager")
public class ModelManagerPlugin extends Plugin {
    static final ExecutorService EXECUTOR = LocalModelInferencePlugin.EXECUTOR;
    private static final long RESERVE_BYTES = 64L * 1024L * 1024L;
    private static final String VISION_ID = "minicpm-v-4.7-1b";
    private static final String ANALYSIS_ID = "gemma-4-e2b";
    private final AtomicReference<AtomicBoolean> activeCheckCancellation = new AtomicReference<>();
    private final AtomicReference<String> activeCheckModelId = new AtomicReference<>();
    private static final ConcurrentHashMap<String, String> GGUF_HEADER_CACHE = new ConcurrentHashMap<>();

    private static final class ModelFiles {
        final String id;
        final String modelName;
        final String modelUrl;
        final String projectorName;
        final String projectorUrl;
        final long modelBytes;
        final long projectorBytes;
        final int minRamGb;
        final int nCtx;
        final int nBatch;
        final int nUbatch;
        final boolean downloadable;

        ModelFiles(String id, String modelName, String modelUrl, String projectorName, String projectorUrl) {
            this(id, modelName, modelUrl, projectorName, projectorUrl, 0, 0, 6, 2048, 128, 128, true);
        }

        ModelFiles(String id, String modelName, String modelUrl, String projectorName, String projectorUrl,
                long modelBytes, long projectorBytes, int minRamGb, int nCtx, int nBatch, int nUbatch,
                boolean downloadable) {
            this.id = id;
            this.modelName = modelName;
            this.modelUrl = modelUrl;
            this.projectorName = projectorName;
            this.projectorUrl = projectorUrl;
            this.modelBytes = modelBytes;
            this.projectorBytes = projectorBytes;
            this.minRamGb = minRamGb;
            this.nCtx = nCtx;
            this.nBatch = nBatch;
            this.nUbatch = nUbatch;
            this.downloadable = downloadable;
        }
    }

    private static final ModelFiles[] MODELS = {
        new ModelFiles(
            "qwen35-4b",
            "Qwen3.5-4B-Q4_K_M.gguf",
            "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf?download=true",
            "mmproj-F16.gguf",
            "https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/mmproj-F16.gguf?download=true",
            2740937888L, 672423616L, 8, 2048, 256, 128, true
        ),
        new ModelFiles(
            "qwen35-2b",
            "Qwen3.5-2B-Q4_K_M.gguf",
            "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf?download=true",
            "mmproj-F16.gguf",
            "https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/mmproj-F16.gguf?download=true",
            1280835840L, 668227264L, 6, 1536, 128, 128, true
        ),
        new ModelFiles(
            VISION_ID,
            "MiniCPM-V-4_7-1B-Q4_K_M.gguf",
            "https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf/resolve/main/MiniCPM-V-4_7-1B-Q4_K_M.gguf?download=true",
            "mmproj-model-f16.gguf",
            "https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf/resolve/main/mmproj-model-f16.gguf?download=true",
            0, 0, 12, 2048, 128, 128, false
        ),
        new ModelFiles(
            ANALYSIS_ID,
            "gemma-4-E2B-it-Q4_0.gguf",
            "https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/main/gemma-4-E2B-it-Q4_0.gguf?download=true",
            "mmproj-gemma-4-E2B-it-Q8_0.gguf",
            "https://huggingface.co/ggml-org/gemma-4-E2B-it-GGUF/resolve/main/mmproj-gemma-4-E2B-it-Q8_0.gguf?download=true",
            0, 0, 8, 2048, 128, 128, false
        ),
        new ModelFiles(
            "gemma-4-e4b",
            "gemma-4-E4B-it-Q4_0.gguf",
            "",
            "mmproj-gemma-4-E4B-it-BF16.gguf",
            "",
            0, 0, 12, 4096, 128, 128, false
        )
    };

    @PluginMethod
    public void checkModelsStatus(PluginCall call) {
        EXECUTOR.execute(() -> {
            JSObject slots = new JSObject();
            boolean ready = false;
            for (ModelFiles model : MODELS) {
                JSObject status = statusFor(model);
                slots.put(model.id, status);
                if (("qwen35-4b".equals(model.id) || "qwen35-2b".equals(model.id))
                    && status.getBoolean("ready", false)) ready = true;
            }
            JSObject result = new JSObject();
            result.put("slots", slots);
            result.put("ready", ready);
            call.resolve(result);
        });
    }

    @PluginMethod
    public void selectModelDocument(PluginCall call) {
        ModelFiles model = findModel(call.getString("slot"));
        if (model == null) {
            call.reject("Slot IA inconnu.");
            return;
        }
        if (!model.downloadable) {
            call.reject("Ce modèle expérimental est archivé et n’est pas proposé à l’installation.");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, new String[] { "application/octet-stream", "application/x-gguf" });
        startActivityForResult(call, intent, "handleSelectedDocument");
    }

    @ActivityCallback
    private void handleSelectedDocument(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null
            || result.getData().getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }
        JSObject selection = new JSObject();
        selection.put("uri", result.getData().getData().toString());
        call.resolve(selection);
    }

    @PluginMethod
    public void importModelFromUri(PluginCall call) {
        ModelFiles model = findModel(call.getString("slot"));
        String uriText = call.getString("uri");
        if (model == null || uriText == null || uriText.isEmpty()) {
            call.reject("Un slot et une URI de fichier sont obligatoires.");
            return;
        }
        if (!model.downloadable) {
            call.reject("Ce modèle expérimental est archivé et ne peut pas être importé.");
            return;
        }
        EXECUTOR.execute(() -> {
            try {
                Uri uri = Uri.parse(uriText);
                String name = displayName(uri);
                File directory = modelDirectory(model);
                if (!directory.exists() && !directory.mkdirs()) throw new IOException("Création du dossier modèles impossible.");
                String expectedName = fileNameFor(model, name);
                if (expectedName == null) throw new IOException("Fichier inattendu pour ce slot : " + name + ".");
                File destination = new File(directory, expectedName);
                File partial = new File(directory, destination.getName() + ".part");
                InputStream source = getContext().getContentResolver().openInputStream(uri);
                if (source == null) throw new IOException("Impossible d’ouvrir le fichier sélectionné.");
                try (InputStream input = new BufferedInputStream(source);
                     FileOutputStream file = new FileOutputStream(partial);
                     BufferedOutputStream output = new BufferedOutputStream(file)) {
                    byte[] buffer = new byte[1024 * 1024];
                    int count;
                    while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
                    output.flush();
                    file.getFD().sync();
                } catch (IOException e) {
                    partial.delete();
                    throw e;
                }
                verifyGguf(partial);
                invalidateInstall(model);
                atomicReplace(partial, destination);
                updateManifestIfComplete(model);
                call.resolve(statusFor(model));
            } catch (Exception e) {
                call.reject("Importation interrompue : " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void downloadModel(PluginCall call) {
        ModelFiles model = findModel(call.getString("slot"));
        String source = call.getString("url");
        long expectedSize = call.getLong("expectedSize", 0L);
        if (model == null || source == null || expectedSize < 0) {
            call.reject("Slot, URL et taille attendue valides sont obligatoires.");
            return;
        }
        if (!model.downloadable) {
            call.reject("Ce modèle expérimental est archivé et n’est pas proposé au téléchargement.");
            return;
        }
        File destination = fileForUrl(model, source);
        if (destination == null) {
            call.reject("L’URL ne correspond pas à l’un des fichiers autorisés pour ce modèle.");
            return;
        }
        EXECUTOR.execute(() -> {
            HttpURLConnection connection = null;
            File partial = new File(destination.getParentFile(), destination.getName() + ".part");
            try {
                if (!destination.getParentFile().exists() && !destination.getParentFile().mkdirs()) {
                    throw new IOException("Création du dossier modèles impossible.");
                }
                long partialBytes = partial.isFile() ? partial.length() : 0L;
                connection = (HttpURLConnection) new URL(source).openConnection();
                connection.setInstanceFollowRedirects(true);
                connection.setConnectTimeout(30000);
                connection.setReadTimeout(90000);
                connection.setRequestProperty("Accept-Encoding", "identity");
                connection.setRequestProperty("User-Agent", "CuisineMagique/1.0");
                if (partialBytes > 0) connection.setRequestProperty("Range", "bytes=" + partialBytes + "-");
                int response = connection.getResponseCode();
                boolean reprise = partialBytes > 0 && response == HttpURLConnection.HTTP_PARTIAL;
                if (!reprise && partialBytes > 0 && response >= 200 && response < 300) partial.delete();
                if (response == 416) {
                    partial.delete();
                    throw new IOException("Le fichier partiel est déjà complet ou obsolète. Recommencez l’installation.");
                }
                if (response < 200 || response >= 300) throw new IOException("Le serveur a répondu HTTP " + response + ".");
                long contentLength = connection.getContentLengthLong();
                long targetSize = expectedSize > 0 ? expectedSize : (reprise && contentLength > 0 ? partialBytes + contentLength : contentLength);
                if (expectedSize > 0 && !reprise && contentLength > 0 && expectedSize != contentLength) {
                    throw new IOException("La taille annoncée ne correspond pas à la taille attendue.");
                }
                if (targetSize > 0 && getContext().getFilesDir().getUsableSpace() < targetSize + RESERVE_BYTES) {
                    throw new IOException("Espace libre insuffisant pour télécharger " + destination.getName() + ".");
                }
                long received = reprise ? partialBytes : 0L;
                try (InputStream input = new BufferedInputStream(connection.getInputStream());
                     FileOutputStream file = new FileOutputStream(partial, reprise);
                     BufferedOutputStream output = new BufferedOutputStream(file)) {
                    byte[] buffer = new byte[1024 * 1024];
                    int count;
                    long lastReport = received;
                    while ((count = input.read(buffer)) != -1) {
                        output.write(buffer, 0, count);
                        received += count;
                        if (received - lastReport >= 4L * 1024L * 1024L || (targetSize > 0 && received == targetSize)) {
                            JSObject progress = new JSObject();
                            progress.put("slot", model.id);
                            progress.put("fileName", destination.getName());
                            progress.put("receivedBytes", received);
                            progress.put("totalBytes", targetSize);
                            notifyListeners("downloadProgress", progress);
                            lastReport = received;
                        }
                    }
                    output.flush();
                    file.getFD().sync();
                }
                if (received <= 4 || (targetSize > 0 && received != targetSize)) {
                    throw new IOException("Taille téléchargée invalide pour " + destination.getName() + ".");
                }
                verifyGguf(partial);
                invalidateInstall(model);
                atomicReplace(partial, destination);
                updateManifestIfComplete(model);
                call.resolve(statusFor(model));
            } catch (Exception e) {
                partial.delete();
                call.reject("Téléchargement interrompu : " + e.getMessage(), e);
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    @PluginMethod
    public void uninstallModel(PluginCall call) {
        ModelFiles model = findModel(call.getString("slot"));
        if (model == null) {
            call.reject("Modèle IA inconnu.");
            return;
        }
        EXECUTOR.execute(() -> {
            try {
                deleteModelDirectory(modelDirectory(model));
                invalidateInstall(model);
                JSObject result = new JSObject();
                result.put("id", model.id);
                result.put("installed", false);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Désinstallation impossible : " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void runSequentialCheck(PluginCall call) {
        ModelFiles model = findModel(call.getString("slot"));
        if (model == null) {
            call.reject("Slot IA inconnu.");
            return;
        }
        if (!model.downloadable) {
            call.reject("Ce modèle expérimental est archivé et ne peut pas être testé dans cette version.");
            return;
        }
        AtomicBoolean cancelled = new AtomicBoolean();
        if (!activeCheckCancellation.compareAndSet(null, cancelled)) {
            call.reject("Un test natif est déjà en cours.");
            return;
        }
        activeCheckModelId.set(model.id);
        EXECUTOR.execute(() -> {
            File modelFile = null;
            File projectorFile = null;
            try {
                if (cancelled.get()) throw new IOException("Test natif annulé.");
                JSObject status = statusFor(model);
                if (!status.getBoolean("installed", false)) throw new IOException("Importez ou installez les deux GGUF vérifiés avant le test.");
                if (!model.id.equals(status.getString("id"))) throw new IOException("Le statut du slot natif ne correspond pas au modèle demandé.");
                modelFile = new File(status.getString("modelPath"));
                projectorFile = new File(status.getString("projectorPath"));
                final File checkedModelFile = modelFile;
                final File checkedProjectorFile = projectorFile;
                notifyCheckDiagnostic(model, "Vérification des fichiers et ressources…", modelFile, projectorFile, null, null);
                LocalModelInferencePlugin.runCheck(getContext(), model.id, modelFile, projectorFile, cancelled, phase -> {
                    notifyCheckDiagnostic(model, phase, checkedModelFile, checkedProjectorFile, null, null);
                }, model.nCtx, model.nBatch, model.nUbatch);
                notifyCheckDiagnostic(model, "Test natif terminé : texte et mmproj vérifiés.", modelFile, projectorFile, null, null);
                String fingerprint = fingerprint(modelFile, projectorFile);
                getContext().getSharedPreferences("model-manager", Context.MODE_PRIVATE)
                    .edit().putString("tested:" + model.id, fingerprint).apply();
                JSObject result = statusFor(model);
                result.put("tested", true);
                call.resolve(result);
            } catch (Exception e) {
                notifyCheckDiagnostic(model, "Échec du test natif.", modelFile, projectorFile,
                    e.getClass().getSimpleName(), e.getMessage());
                call.reject("Test séquentiel " + model.id + " échoué : " + e.getMessage(), e);
            } finally {
                activeCheckCancellation.compareAndSet(cancelled, null);
                activeCheckModelId.compareAndSet(model.id, null);
            }
        });
    }

    @PluginMethod
    public void cancelSequentialCheck(PluginCall call) {
        AtomicBoolean cancellation = activeCheckCancellation.get();
        if (cancellation != null) {
            cancellation.set(true);
            NativeLlama.cancelLoad();
            JSObject diagnostic = new JSObject();
            diagnostic.put("modelId", activeCheckModelId.get() == null ? "" : activeCheckModelId.get());
            diagnostic.put("phase", "Annulation native demandée.");
            notifyListeners("downloadProgress", diagnostic);
        }
        JSObject result = new JSObject();
        result.put("cancelled", cancellation != null);
        call.resolve(result);
    }

    private void notifyCheckDiagnostic(ModelFiles model, String phase, File modelFile, File projectorFile, String errorCode, String error) {
        JSObject diagnostic = new JSObject();
        diagnostic.put("slot", model.id);
        diagnostic.put("modelId", model.id);
        diagnostic.put("phase", phase);
        diagnostic.put("modelPath", modelFile == null ? "" : modelFile.getAbsolutePath());
        diagnostic.put("modelBytes", modelFile == null || !modelFile.isFile() ? 0L : modelFile.length());
        diagnostic.put("projectorPath", projectorFile == null ? "" : projectorFile.getAbsolutePath());
        diagnostic.put("projectorBytes", projectorFile == null || !projectorFile.isFile() ? 0L : projectorFile.length());
        diagnostic.put("nCtx", model.nCtx);
        diagnostic.put("nBatch", model.nBatch);
        diagnostic.put("nUbatch", model.nUbatch);
        if (errorCode != null) diagnostic.put("errorCode", errorCode);
        if (error != null) {
            diagnostic.put("errorMessage", error);
        }
        notifyListeners("downloadProgress", diagnostic);
    }

    private ModelFiles findModel(String slot) {
        if (slot == null) return null;
        for (ModelFiles model : MODELS) {
            if (slot.equals(model.id) || slot.equals("vision") && model.id.equals(VISION_ID)
                || slot.equals("analyse") && model.id.equals(ANALYSIS_ID)) return model;
        }
        return null;
    }

    private File modelsRoot() {
        return new File(getContext().getFilesDir(), "models");
    }

    private void removeLegacyGemmaE4B() throws IOException {
        File legacyDirectory = new File(modelsRoot(), "gemma-4-e4b");
        File legacyModel = new File(legacyDirectory, "gemma-4-E4B-it-Q4_0.gguf");
        File legacyProjector = new File(legacyDirectory, "mmproj-gemma-4-E4B-it-BF16.gguf");
        File manifest = new File(legacyDirectory, "manifest.json");
        if (!manifest.isFile()) return;
        try (FileInputStream input = new FileInputStream(manifest)) {
            byte[] bytes = new byte[(int) Math.min(manifest.length(), 8192L)];
            int count = input.read(bytes);
            JSONObject saved = new JSONObject(new String(bytes, 0, Math.max(count, 0), "UTF-8"));
            if (!"gemma-4-e4b".equals(saved.optString("id"))
                || !legacyModel.getName().equals(saved.optString("modelName"))
                || !legacyProjector.getName().equals(saved.optString("projectorName"))
                || !legacyModel.isFile() || !legacyProjector.isFile()
                || legacyModel.length() != saved.optLong("modelBytes", -1)
                || legacyProjector.length() != saved.optLong("projectorBytes", -1)
                || !hasGgufMagic(legacyModel) || !hasGgufMagic(legacyProjector)) return;
        } catch (org.json.JSONException e) {
            return;
        }
        if (!legacyModel.delete() || !legacyProjector.delete() || !manifest.delete()) {
            throw new IOException("Impossible de remplacer l’ancien modèle Gemma E4B.");
        }
        File[] remaining = legacyDirectory.listFiles();
        if (remaining != null && remaining.length == 0 && !legacyDirectory.delete()) {
            throw new IOException("Impossible de nettoyer l’ancien dossier Gemma E4B.");
        }
    }

    private File modelDirectory(ModelFiles model) {
        return new File(modelsRoot(), model.id);
    }

    private static String fileNameFor(ModelFiles model, String name) {
        if (name == null) return null;
        String normalized = name.toLowerCase(Locale.ROOT).replaceFirst(" \\(\\d+\\)(?=\\.gguf$)", "");
        if (normalized.equals(model.modelName.toLowerCase(Locale.ROOT))) return model.modelName;
        if (normalized.equals(model.projectorName.toLowerCase(Locale.ROOT))) return model.projectorName;
        return null;
    }

    private File fileForUrl(ModelFiles model, String source) {
        if (source.equals(model.modelUrl)) return new File(modelDirectory(model), model.modelName);
        if (source.equals(model.projectorUrl)) return new File(modelDirectory(model), model.projectorName);
        return null;
    }

    private JSObject statusFor(ModelFiles model) {
        File directory = modelDirectory(model);
        File modelFile = new File(directory, model.modelName);
        File projectorFile = new File(directory, model.projectorName);
        File manifest = new File(directory, "manifest.json");
        boolean installed = false;
        if (manifest.isFile() && modelFile.isFile() && projectorFile.isFile()) {
            try (FileInputStream input = new FileInputStream(manifest)) {
                byte[] bytes = new byte[(int) Math.min(manifest.length(), 8192L)];
                int count = input.read(bytes);
                JSONObject saved = new JSONObject(new String(bytes, 0, Math.max(count, 0), "UTF-8"));
                installed = model.id.equals(saved.optString("id"))
                    && model.modelName.equals(saved.optString("modelName"))
                    && model.projectorName.equals(saved.optString("projectorName"))
                    && modelFile.length() == saved.optLong("modelBytes", -1)
                    && projectorFile.length() == saved.optLong("projectorBytes", -1)
                    && hasGgufMagicCached(modelFile) && hasGgufMagicCached(projectorFile);
            } catch (Exception ignored) {
                installed = false;
            }
        }
        String currentFingerprint = installed ? fingerprint(modelFile, projectorFile) : "";
        String testedFingerprint = getContext().getSharedPreferences("model-manager", Context.MODE_PRIVATE)
            .getString("tested:" + model.id, "");
        JSObject result = new JSObject();
        result.put("id", model.id);
        result.put("installed", installed);
        result.put("tested", installed && currentFingerprint.equals(testedFingerprint));
        result.put("ready", installed && currentFingerprint.equals(testedFingerprint));
        result.put("modelPath", installed ? modelFile.getAbsolutePath() : "");
        result.put("projectorPath", installed ? projectorFile.getAbsolutePath() : "");
        result.put("modelBytes", installed ? modelFile.length() : 0L);
        result.put("projectorBytes", installed ? projectorFile.length() : 0L);
        result.put("minRamGb", model.minRamGb);
        result.put("nCtx", model.nCtx);
        result.put("nBatch", model.nBatch);
        result.put("nUbatch", model.nUbatch);
        result.put("downloadable", model.downloadable);
        return result;
    }

    private void updateManifestIfComplete(ModelFiles model) throws IOException {
        File directory = modelDirectory(model);
        File modelFile = new File(directory, model.modelName);
        File projectorFile = new File(directory, model.projectorName);
        if (!modelFile.isFile() || !projectorFile.isFile()) return;
        verifyGguf(modelFile);
        verifyGguf(projectorFile);
        JSObject manifest = new JSObject();
        manifest.put("id", model.id);
        manifest.put("modelName", model.modelName);
        manifest.put("projectorName", model.projectorName);
        manifest.put("modelBytes", modelFile.length());
        manifest.put("projectorBytes", projectorFile.length());
        File partial = new File(directory, "manifest.json.part");
        try (FileOutputStream output = new FileOutputStream(partial)) {
            output.write(manifest.toString().getBytes("UTF-8"));
            output.getFD().sync();
        }
        atomicReplace(partial, new File(directory, "manifest.json"));
    }

    private void invalidateInstall(ModelFiles model) throws IOException {
        File manifest = new File(modelDirectory(model), "manifest.json");
        if (manifest.exists() && !manifest.delete()) throw new IOException("Impossible d’invalider l’ancien manifeste.");
        GGUF_HEADER_CACHE.remove(new File(modelDirectory(model), model.modelName).getAbsolutePath());
        GGUF_HEADER_CACHE.remove(new File(modelDirectory(model), model.projectorName).getAbsolutePath());
        getContext().getSharedPreferences("model-manager", Context.MODE_PRIVATE)
            .edit().remove("tested:" + model.id).apply();
    }

    private String displayName(Uri uri) throws IOException {
        try (Cursor cursor = getContext().getContentResolver().query(uri, null, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (column >= 0) return cursor.getString(column);
            }
        }
        throw new IOException("Impossible de lire le nom du fichier sélectionné.");
    }

    private static String fingerprint(File model, File projector) {
        return model.length() + ":" + model.lastModified() + ":" + projector.length() + ":" + projector.lastModified();
    }

    private static void verifyGguf(File file) throws IOException {
        if (!hasGgufMagic(file)) throw new IOException("Le fichier n’est pas un GGUF valide : " + file.getName() + ".");
    }

    private static boolean hasGgufMagic(File file) {
        if (!file.isFile() || file.length() < 24) return false;
        try (FileInputStream input = new FileInputStream(file)) {
            byte[] header = new byte[8];
            int offset = 0;
            while (offset < header.length) {
                int count = input.read(header, offset, header.length - offset);
                if (count < 0) return false;
                offset += count;
            }
            if (header[0] != 'G' || header[1] != 'G' || header[2] != 'U' || header[3] != 'F') return false;
            long version = (header[4] & 0xffL) | ((header[5] & 0xffL) << 8)
                | ((header[6] & 0xffL) << 16) | ((header[7] & 0xffL) << 24);
            return version == 2 || version == 3;
        } catch (IOException e) {
            return false;
        }
    }

    private static boolean hasGgufMagicCached(File file) {
        String path = file.getAbsolutePath();
        String signature = file.length() + ":" + file.lastModified();
        String cached = GGUF_HEADER_CACHE.get(path);
        if (cached != null && cached.startsWith(signature + ":")) {
            return "true".equals(cached.substring(signature.length() + 1));
        }
        boolean valid = hasGgufMagic(file);
        GGUF_HEADER_CACHE.put(path, signature + ":" + valid);
        return valid;
    }

    private static void deleteModelDirectory(File directory) throws IOException {
        if (!directory.exists()) return;
        File[] children = directory.listFiles();
        if (children != null) {
            for (File child : children) {
                if (child.isDirectory()) deleteModelDirectory(child);
                else if (!child.delete()) throw new IOException("Suppression impossible : " + child.getName());
            }
        }
        if (!directory.delete()) throw new IOException("Suppression impossible : " + directory.getName());
    }

    private static void atomicReplace(File partial, File destination) throws IOException {
        File backup = new File(destination.getParentFile(), destination.getName() + ".previous");
        if (backup.exists() && !backup.delete()) throw new IOException("Nettoyage d’un ancien fichier temporaire impossible.");
        if (destination.exists() && !destination.renameTo(backup)) throw new IOException("Remplacement atomique impossible.");
        if (!partial.renameTo(destination)) {
            if (backup.exists()) backup.renameTo(destination);
            throw new IOException("Enregistrement atomique impossible.");
        }
        if (backup.exists() && !backup.delete()) throw new IOException("Nettoyage du fichier remplacé impossible.");
    }
}

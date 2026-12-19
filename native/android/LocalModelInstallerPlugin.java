package fr.cuisinemagique.app.nativeai;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(name = "LocalModelInstaller")
public class LocalModelInstallerPlugin extends Plugin {
    private static final ExecutorService EXECUTOR = Executors.newSingleThreadExecutor();
    private static final long RESERVE_BYTES = 64L * 1024L * 1024L;

    private static final class ModelFiles {
        final String id;
        final String modelName;
        final String modelUrl;
        final String projectorName;
        final String projectorUrl;

        ModelFiles(String id, String modelName, String modelUrl, String projectorName, String projectorUrl) {
            this.id = id;
            this.modelName = modelName;
            this.modelUrl = modelUrl;
            this.projectorName = projectorName;
            this.projectorUrl = projectorUrl;
        }
    }

    private static final ModelFiles[] MODELS = {
        new ModelFiles(
            "minicpm-v-4.7-1b",
            "MiniCPM-V-4_7-1B-Q4_K_M.gguf",
            "https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf/resolve/main/MiniCPM-V-4_7-1B-Q4_K_M.gguf?download=true",
            "mmproj-model-f16.gguf",
            "https://huggingface.co/openbmb/MiniCPM-V-4.7-1B-gguf/resolve/main/mmproj-model-f16.gguf?download=true"
        ),
        new ModelFiles(
            "gemma-4-e4b",
            "gemma-4-E4B-it-Q4_0.gguf",
            "https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF/resolve/main/gemma-4-E4B-it-Q4_0.gguf?download=true",
            "mmproj-gemma-4-E4B-it-BF16.gguf",
            "https://huggingface.co/ggml-org/gemma-4-E4B-it-GGUF/resolve/main/mmproj-gemma-4-E4B-it-BF16.gguf?download=true"
        )
    };

    @PluginMethod
    public void status(PluginCall call) {
        ModelFiles model = findModel(call.getString("id"));
        if (model == null) {
            call.reject("Identifiant de modèle inconnu.");
            return;
        }
        EXECUTOR.execute(() -> call.resolve(statusFor(model)));
    }

    @PluginMethod
    public void install(PluginCall call) {
        ModelFiles model = findModel(call.getString("id"));
        if (model == null) {
            call.reject("Identifiant de modèle inconnu.");
            return;
        }
        EXECUTOR.execute(() -> {
            File stage = modelDirectory(model.id + ".installing");
            try {
                JSObject existing = statusFor(model);
                if (existing.getBoolean("installed", false)) {
                    call.resolve(existing);
                    return;
                }

                deleteTree(stage);
                if (!stage.mkdirs()) throw new IOException("Impossible de créer le dossier temporaire des modèles.");
                File modelFile = new File(stage, model.modelName);
                File projectorFile = new File(stage, model.projectorName);
                download(model, model.modelUrl, model.modelName, modelFile, 0);
                download(model, model.projectorUrl, model.projectorName, projectorFile, 1);
                verifyGguf(modelFile);
                verifyGguf(projectorFile);
                writeManifest(stage, model, modelFile, projectorFile);

                File installed = modelDirectory(model.id);
                File backup = modelDirectory(model.id + ".previous");
                deleteTree(backup);
                if (installed.exists() && !installed.renameTo(backup)) {
                    throw new IOException("Impossible de remplacer l’installation existante.");
                }
                if (!stage.renameTo(installed)) {
                    if (backup.exists()) backup.renameTo(installed);
                    throw new IOException("Impossible de finaliser l’installation des modèles.");
                }
                deleteTree(backup);
                JSObject installedStatus = statusFor(model);
                if (!installedStatus.getBoolean("installed", false)) {
                    throw new IOException("Les fichiers installés n’ont pas passé la vérification finale.");
                }
                call.resolve(installedStatus);
            } catch (Exception e) {
                try {
                    deleteTree(stage);
                } catch (IOException cleanupError) {
                    e.addSuppressed(cleanupError);
                }
                call.reject("Installation interrompue : " + e.getMessage(), e);
            }
        });
    }

    @PluginMethod
    public void uninstall(PluginCall call) {
        ModelFiles model = findModel(call.getString("id"));
        if (model == null) {
            call.reject("Identifiant de modèle inconnu.");
            return;
        }
        EXECUTOR.execute(() -> {
            try {
                deleteTree(modelDirectory(model.id));
                JSObject result = new JSObject();
                result.put("id", model.id);
                result.put("installed", false);
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Suppression des modèles impossible : " + e.getMessage(), e);
            }
        });
    }

    private ModelFiles findModel(String id) {
        if (id == null) return null;
        for (ModelFiles model : MODELS) if (model.id.equals(id)) return model;
        return null;
    }

    private File modelsRoot() {
        return new File(getContext().getFilesDir(), "models");
    }

    private File modelDirectory(String name) {
        return new File(modelsRoot(), name);
    }

    private JSObject statusFor(ModelFiles model) {
        File directory = modelDirectory(model.id);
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
                    && hasGgufMagic(modelFile)
                    && hasGgufMagic(projectorFile);
            } catch (Exception ignored) {
                installed = false;
            }
        }
        JSObject result = new JSObject();
        result.put("id", model.id);
        result.put("installed", installed);
        result.put("modelPath", installed ? modelFile.getAbsolutePath() : "");
        result.put("projectorPath", installed ? projectorFile.getAbsolutePath() : "");
        result.put("modelBytes", installed ? modelFile.length() : 0L);
        result.put("projectorBytes", installed ? projectorFile.length() : 0L);
        return result;
    }

    private void download(ModelFiles model, String source, String name, File destination, int fileIndex) throws IOException {
        HttpURLConnection connection = null;
        File partial = new File(destination.getParentFile(), name + ".part");
        try {
            connection = (HttpURLConnection) new URL(source).openConnection();
            connection.setInstanceFollowRedirects(true);
            connection.setConnectTimeout(30000);
            connection.setReadTimeout(60000);
            connection.setRequestProperty("Accept-Encoding", "identity");
            connection.setRequestProperty("User-Agent", "CuisineMagique/1.0");
            int response = connection.getResponseCode();
            if (response < 200 || response >= 300) throw new IOException("Le serveur a répondu HTTP " + response + ".");

            long expected = parseLength(connection.getHeaderField("Content-Length"));
            if (expected > 0 && modelsRoot().getUsableSpace() < expected + RESERVE_BYTES) {
                throw new IOException("Espace libre insuffisant pour télécharger " + name + ".");
            }
            long received = 0;
            long lastReport = 0;
            byte[] buffer = new byte[1024 * 1024];
            try (InputStream input = new BufferedInputStream(connection.getInputStream());
                 FileOutputStream file = new FileOutputStream(partial);
                 BufferedOutputStream output = new BufferedOutputStream(file)) {
                int count;
                while ((count = input.read(buffer)) != -1) {
                    output.write(buffer, 0, count);
                    received += count;
                    if (received - lastReport >= 4L * 1024L * 1024L || (expected > 0 && received == expected)) {
                        JSObject progress = new JSObject();
                        progress.put("id", model.id);
                        progress.put("fileName", name);
                        progress.put("receivedBytes", received);
                        progress.put("totalBytes", expected);
                        progress.put("fileIndex", fileIndex);
                        notifyListeners("downloadProgress", progress);
                        lastReport = received;
                    }
                }
                output.flush();
                file.getFD().sync();
            }
            if (received <= 4 || (expected > 0 && received != expected)) {
                throw new IOException("Taille téléchargée invalide pour " + name + ".");
            }
            if (!partial.renameTo(destination)) throw new IOException("Impossible d’enregistrer " + name + ".");
            verifyGguf(destination);
        } finally {
            if (connection != null) connection.disconnect();
            if (partial.exists()) partial.delete();
        }
    }

    private static long parseLength(String value) {
        if (value == null) return -1;
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException ignored) {
            return -1;
        }
    }

    private static void verifyGguf(File file) throws IOException {
        if (!hasGgufMagic(file)) throw new IOException("Le fichier reçu n’est pas un GGUF valide : " + file.getName() + ".");
    }

    private static boolean hasGgufMagic(File file) {
        if (!file.isFile() || file.length() <= 4) return false;
        try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
            return input.readByte() == 'G' && input.readByte() == 'G'
                && input.readByte() == 'U' && input.readByte() == 'F';
        } catch (IOException ignored) {
            return false;
        }
    }

    private static void writeManifest(File directory, ModelFiles model, File modelFile, File projectorFile) throws IOException {
        JSObject manifest = new JSObject();
        manifest.put("id", model.id);
        manifest.put("modelName", model.modelName);
        manifest.put("projectorName", model.projectorName);
        manifest.put("modelBytes", modelFile.length());
        manifest.put("projectorBytes", projectorFile.length());
        try (FileOutputStream output = new FileOutputStream(new File(directory, "manifest.json"))) {
            output.write(manifest.toString().getBytes("UTF-8"));
            output.getFD().sync();
        }
    }

    private static void deleteTree(File file) throws IOException {
        if (!file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteTree(child);
        }
        if (!file.delete()) throw new IOException("Impossible de supprimer " + file.getName() + ".");
    }
}

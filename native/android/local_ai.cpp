#include <jni.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <climits>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#include "chat.h"
#include "gguf.h"
#include "llama.h"
#include "mtmd-helper.h"
#include "mtmd.h"

namespace {

constexpr int32_t kMaxGenerationTokens = 1024;
constexpr int32_t kMaxContextSize = 8192;
constexpr int32_t kMaxBatchSize = 512;

std::mutex g_mutex;
std::atomic<bool> g_cancel_load{false};
std::once_flag g_backend_once;
llama_model * g_model = nullptr;
llama_context * g_context = nullptr;
mtmd_context * g_vision = nullptr;
common_chat_templates_ptr g_templates;
int32_t g_n_batch = 128;

bool continue_loading(float, void *) {
    return !g_cancel_load.load(std::memory_order_relaxed);
}

bool abort_inference(void *) {
    return g_cancel_load.load(std::memory_order_relaxed);
}

void report_stage(JNIEnv * env, jobject listener, const std::string & message) {
    if (env == nullptr || listener == nullptr) return;
    jclass type = env->GetObjectClass(listener);
    if (type == nullptr) return;
    jmethodID method = env->GetMethodID(type, "onStage", "(Ljava/lang/String;)V");
    if (method != nullptr) {
        jstring value = env->NewStringUTF(message.c_str());
        if (value != nullptr) {
            env->CallVoidMethod(listener, method, value);
            env->DeleteLocalRef(value);
        }
    }
    env->DeleteLocalRef(type);
}

std::string from_java(JNIEnv * env, jstring value) {
    if (value == nullptr) return {};
    const char * chars = env->GetStringUTFChars(value, nullptr);
    if (chars == nullptr) throw std::runtime_error("Texte JNI indisponible.");
    std::string result(chars);
    env->ReleaseStringUTFChars(value, chars);
    return result;
}

void free_runtime() {
    g_templates.reset();
    if (g_vision != nullptr) {
        mtmd_free(g_vision);
        g_vision = nullptr;
    }
    if (g_context != nullptr) {
        llama_free(g_context);
        g_context = nullptr;
    }
    if (g_model != nullptr) {
        llama_model_free(g_model);
        g_model = nullptr;
    }
}

std::string format_prompt(const std::string & content) {
    if (g_templates == nullptr) throw std::runtime_error("Le modèle n’a pas de template conversationnel compatible.");
    common_chat_msg message;
    message.role = "user";
    message.content = content;
    const std::vector<common_chat_msg> history;
    std::string formatted = common_chat_format_single(g_templates.get(), history, message, true, true);
    if (formatted.empty()) throw std::runtime_error("Le template conversationnel a produit un prompt vide.");
    return formatted;
}

std::vector<llama_token> tokenize(const std::string & prompt) {
    const llama_vocab * vocab = llama_model_get_vocab(g_model);
    const int32_t required = llama_tokenize(vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()),
                                            nullptr, 0, false, true);
    if (required == INT32_MIN) throw std::runtime_error("Le prompt dépasse la limite de tokens.");
    const int32_t capacity = required < 0 ? -required : required;
    if (capacity <= 0) throw std::runtime_error("Le prompt ne contient aucun token.");
    std::vector<llama_token> tokens(static_cast<size_t>(capacity));
    const int32_t count = llama_tokenize(vocab, prompt.c_str(), static_cast<int32_t>(prompt.size()),
                                         tokens.data(), capacity, false, true);
    if (count < 0) throw std::runtime_error("Tokenisation du prompt impossible.");
    tokens.resize(static_cast<size_t>(count));
    return tokens;
}

std::string read_architecture(const std::string & path) {
    gguf_init_params params{};
    params.no_alloc = true;
    gguf_context * metadata = gguf_init_from_file(path.c_str(), params);
    if (metadata == nullptr) throw std::runtime_error("En-tête GGUF illisible : " + path);
    const int64_t key = gguf_find_key(metadata, "general.architecture");
    if (key < 0 || gguf_get_kv_type(metadata, key) != GGUF_TYPE_STRING) {
        gguf_free(metadata);
        throw std::runtime_error("La clé GGUF general.architecture est absente ou invalide.");
    }
    const char * value = gguf_get_val_str(metadata, key);
    const std::string architecture = value == nullptr ? "" : value;
    gguf_free(metadata);
    if (architecture.empty()) throw std::runtime_error("L’architecture du modèle GGUF est vide.");
    return architecture;
}

void decode_tokens(const std::vector<llama_token> & tokens, llama_pos start_pos) {
    for (size_t offset = 0; offset < tokens.size(); offset += static_cast<size_t>(g_n_batch)) {
        const int32_t count = static_cast<int32_t>(std::min<size_t>(static_cast<size_t>(g_n_batch), tokens.size() - offset));
        llama_batch batch = llama_batch_init(count, 0, 1);
        batch.n_tokens = count;
        for (int32_t i = 0; i < count; ++i) {
            const size_t index = offset + static_cast<size_t>(i);
            batch.token[i] = tokens[index];
            batch.pos[i] = start_pos + static_cast<llama_pos>(index);
            batch.n_seq_id[i] = 1;
            batch.seq_id[i][0] = 0;
            batch.logits[i] = i == count - 1 ? 1 : 0;
        }
        const int32_t result = llama_decode(g_context, batch);
        llama_batch_free(batch);
        if (result != 0) throw std::runtime_error("Décodage des tokens du prompt impossible.");
    }
}

void decode_token(llama_token token, llama_pos pos) {
    llama_batch batch = llama_batch_init(1, 0, 1);
    batch.n_tokens = 1;
    batch.token[0] = token;
    batch.pos[0] = pos;
    batch.n_seq_id[0] = 1;
    batch.seq_id[0][0] = 0;
    batch.logits[0] = 1;
    const int32_t result = llama_decode(g_context, batch);
    llama_batch_free(batch);
    if (result != 0) throw std::runtime_error("Décodage du token généré impossible.");
}

std::string generate(llama_pos n_past, int32_t max_tokens) {
    const llama_vocab * vocab = llama_model_get_vocab(g_model);
    const int32_t limit = std::clamp(max_tokens, 1, kMaxGenerationTokens);
    if (n_past + limit >= static_cast<llama_pos>(llama_n_ctx(g_context))) {
        throw std::runtime_error("Le prompt et la réponse dépassent la fenêtre de contexte du modèle.");
    }

    llama_sampler_chain_params params = llama_sampler_chain_default_params();
    llama_sampler * sampler = llama_sampler_chain_init(params);
    llama_sampler_chain_add(sampler, llama_sampler_init_temp(0.15f));
    llama_sampler_chain_add(sampler, llama_sampler_init_dist(42));

    std::string output;
    output.reserve(static_cast<size_t>(limit) * 8);
    for (int32_t i = 0; i < limit; ++i) {
        const llama_token token = llama_sampler_sample(sampler, g_context, -1);
        if (llama_vocab_is_eog(vocab, token)) break;
        char piece[256];
        int32_t size = llama_token_to_piece(vocab, token, piece, sizeof(piece), 0, false);
        if (size < 0) {
            std::vector<char> larger(static_cast<size_t>(-size));
            size = llama_token_to_piece(vocab, token, larger.data(), static_cast<int32_t>(larger.size()), 0, false);
            if (size < 0) {
                llama_sampler_free(sampler);
                throw std::runtime_error("Conversion du token généré impossible.");
            }
            output.append(larger.data(), static_cast<size_t>(size));
        } else if (size > 0) {
            output.append(piece, static_cast<size_t>(size));
        }
        if (output.size() > 128 * 1024) {
            llama_sampler_free(sampler);
            throw std::runtime_error("La réponse du modèle dépasse la limite autorisée.");
        }
        decode_token(token, n_past++);
    }
    llama_sampler_free(sampler);
    if (output.empty()) throw std::runtime_error("Le modèle n’a généré aucune réponse.");
    return output;
}

std::string infer_text(const std::string & content, int32_t max_tokens) {
    if (g_model == nullptr || g_context == nullptr) throw std::runtime_error("Aucun modèle n’est chargé.");
    llama_memory_clear(llama_get_memory(g_context), true);
    const std::vector<llama_token> tokens = tokenize(format_prompt(content));
    if (tokens.size() + static_cast<size_t>(max_tokens) >= static_cast<size_t>(llama_n_ctx(g_context))) {
        throw std::runtime_error("Le texte fourni est trop long pour le modèle.");
    }
    decode_tokens(tokens, 0);
    return generate(static_cast<llama_pos>(tokens.size()), max_tokens);
}

std::string infer_vision(const std::string & content, const unsigned char * image, size_t image_size,
                         int32_t max_tokens, JNIEnv * env = nullptr, jobject listener = nullptr) {
    if (g_model == nullptr || g_context == nullptr || g_vision == nullptr) {
        throw std::runtime_error("Le modèle chargé ne possède pas de projecteur d’image.");
    }
    if (content.find(mtmd_default_marker()) == std::string::npos) {
        throw std::runtime_error("Le prompt ne contient pas le marqueur d’image.");
    }

    auto stage_start = std::chrono::steady_clock::now();
    report_stage(env, listener, "Étape 4/7 : décodage et prétraitement image en cours.");
    mtmd_helper_init_opt options = mtmd_helper_init_opt_default();
    mtmd_helper_bitmap_wrapper bitmap_wrapper =
        mtmd_helper_bitmap_init_from_buf(g_vision, image, image_size, false, options);
    if (bitmap_wrapper.bitmap == nullptr) throw std::runtime_error("Décodage de l’image impossible.");
    std::unique_ptr<mtmd_helper_video, decltype(&mtmd_helper_video_free)> video(
        bitmap_wrapper.video_ctx, mtmd_helper_video_free);
    std::unique_ptr<mtmd_bitmap, decltype(&mtmd_bitmap_free)> bitmap(bitmap_wrapper.bitmap, mtmd_bitmap_free);
    if (g_cancel_load.load(std::memory_order_relaxed)) throw std::runtime_error("Test natif annulé pendant le décodage image.");
    const auto decoded_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - stage_start).count();
    report_stage(env, listener, "Étape 4/7 : image décodée " + std::to_string(mtmd_bitmap_get_nx(bitmap.get())) + "x" +
        std::to_string(mtmd_bitmap_get_ny(bitmap.get())) + " (" + std::to_string(image_size) + " octets), " +
        std::to_string(decoded_ms) + " ms.");

    std::unique_ptr<mtmd_input_chunks, decltype(&mtmd_input_chunks_free)> chunks(
        mtmd_input_chunks_init(), mtmd_input_chunks_free);
    if (chunks == nullptr) throw std::runtime_error("Allocation du contexte multimodal impossible.");

    std::string formatted = format_prompt(content);
    mtmd_input_text text{formatted.c_str(), formatted.size(), false, true};
    const mtmd_bitmap * bitmaps[] = { bitmap.get() };
    stage_start = std::chrono::steady_clock::now();
    report_stage(env, listener, "Étape 5/7 : préparation des chunks multimodaux en cours.");
    const int32_t tokenized = mtmd_tokenize(g_vision, chunks.get(), &text, bitmaps, 1);
    if (tokenized != 0) throw std::runtime_error("Préparation du prompt image impossible.");
    if (g_cancel_load.load(std::memory_order_relaxed)) throw std::runtime_error("Test natif annulé pendant la préparation multimodale.");
    const auto tokenized_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - stage_start).count();
    report_stage(env, listener, "Étape 5/7 : " + std::to_string(mtmd_input_chunks_size(chunks.get())) +
        " chunks préparés en " + std::to_string(tokenized_ms) + " ms.");

    llama_memory_clear(llama_get_memory(g_context), true);
    llama_pos n_past = 0;
    stage_start = std::chrono::steady_clock::now();
    report_stage(env, listener, "Étape 6/7 : encodage visuel et évaluation du prompt en cours.");
    const int32_t evaluated = mtmd_helper_eval_chunks(g_vision, g_context, chunks.get(), 0, 0,
                                                       g_n_batch, true, &n_past);
    if (g_cancel_load.load(std::memory_order_relaxed)) throw std::runtime_error("Test natif annulé pendant l’encodage visuel.");
    if (evaluated != 0) throw std::runtime_error("Évaluation des images impossible.");
    const auto encoded_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - stage_start).count();
    report_stage(env, listener, "Étape 6/7 : encodage visuel terminé, " + std::to_string(n_past) +
        " positions évaluées en " + std::to_string(encoded_ms) + " ms.");

    stage_start = std::chrono::steady_clock::now();
    report_stage(env, listener, "Étape 7/7 : génération multimodale limitée à " + std::to_string(max_tokens) + " tokens en cours.");
    const std::string result = generate(n_past, max_tokens);
    const auto generated_ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - stage_start).count();
    report_stage(env, listener, "Étape 7/7 : génération terminée en " + std::to_string(generated_ms) + " ms.");
    return result;
}

void throw_java(JNIEnv * env, const std::string & message) {
    jclass exception = env->FindClass("java/lang/IllegalStateException");
    if (exception != nullptr) env->ThrowNew(exception, message.c_str());
}

} // namespace

extern "C" JNIEXPORT jstring JNICALL
Java_fr_cuisinemagique_app_nativeai_NativeLlama_load(
    JNIEnv * env, jclass, jstring model_path, jstring projector_path, jstring expected_architecture,
    jint n_ctx, jint n_batch, jint n_ubatch) {
    std::lock_guard<std::mutex> lock(g_mutex);
    try {
        const std::string model_file = from_java(env, model_path);
        const std::string projector_file = from_java(env, projector_path);
        const std::string expected_arch = from_java(env, expected_architecture);
        if (model_file.empty()) throw std::runtime_error("Chemin GGUF du modèle absent.");
        if (n_ctx <= 0 || n_ctx > kMaxContextSize || n_batch <= 0 || n_batch > kMaxBatchSize
            || n_ubatch <= 0 || n_ubatch > n_batch || n_batch > n_ctx) {
            throw std::runtime_error("Configuration invalide : n_ctx, n_batch et n_ubatch doivent être explicites et cohérents.");
        }
        const std::string actual_arch = read_architecture(model_file);
        if (!expected_arch.empty() && actual_arch != expected_arch) {
            throw std::runtime_error("Architecture GGUF incompatible : « " + actual_arch +
                " »; « " + expected_arch + " » était attendue.");
        }
        free_runtime();
        g_n_batch = n_batch;
        std::call_once(g_backend_once, [] { llama_backend_init(); });
        llama_model_params model_params = llama_model_default_params();
        model_params.n_gpu_layers = 0;
        model_params.progress_callback = continue_loading;
        g_model = llama_model_load_from_file(model_file.c_str(), model_params);
        if (g_model == nullptr) {
            if (g_cancel_load.load(std::memory_order_relaxed)) throw std::runtime_error("Chargement du GGUF annulé.");
            if (actual_arch == "qwen35") {
                throw std::runtime_error("L’en-tête annonce qwen35, mais la révision llama.cpp intégrée n’a pas pu charger cette architecture.");
            }
            throw std::runtime_error("llama.cpp n’a pas pu charger le GGUF.");
        }

        const unsigned int cpu_count = std::max(2u, std::thread::hardware_concurrency());
        const int threads = static_cast<int>(std::min(4u, cpu_count - 1));
        llama_context_params context_params = llama_context_default_params();
        context_params.n_ctx = static_cast<uint32_t>(n_ctx);
        context_params.n_batch = static_cast<uint32_t>(n_batch);
        context_params.n_ubatch = static_cast<uint32_t>(n_ubatch);
        context_params.n_threads = threads;
        context_params.n_threads_batch = threads;
        g_context = llama_init_from_model(g_model, context_params);
        if (g_context == nullptr) throw std::runtime_error("Création du contexte GGUF impossible.");
        llama_set_abort_callback(g_context, abort_inference, nullptr);

        g_templates = common_chat_templates_init(g_model, "");
        if (g_templates == nullptr) throw std::runtime_error("Template conversationnel du modèle absent.");

        if (!projector_file.empty()) {
            mtmd_context_params vision_params = mtmd_context_params_default();
            vision_params.use_gpu = false;
            vision_params.print_timings = false;
            vision_params.n_threads = threads;
            vision_params.image_min_tokens = 64;
            vision_params.image_max_tokens = 768;
            vision_params.warmup = false;
            vision_params.progress_callback = continue_loading;
            g_vision = mtmd_init_from_file(projector_file.c_str(), g_model, vision_params);
            if (g_cancel_load.load(std::memory_order_relaxed)) throw std::runtime_error("Chargement du projecteur annulé.");
            if (g_vision == nullptr || !mtmd_support_vision(g_vision)) {
                throw std::runtime_error("Le projecteur GGUF n’est pas compatible avec le modèle.");
            }
        }
        return env->NewStringUTF("");
    } catch (const std::exception & error) {
        free_runtime();
        return env->NewStringUTF(error.what());
    }
}

extern "C" JNIEXPORT void JNICALL
Java_fr_cuisinemagique_app_nativeai_NativeLlama_resetLoadCancellation(JNIEnv *, jclass) {
    g_cancel_load.store(false, std::memory_order_relaxed);
}

extern "C" JNIEXPORT void JNICALL
Java_fr_cuisinemagique_app_nativeai_NativeLlama_cancelLoad(JNIEnv *, jclass) {
    g_cancel_load.store(true, std::memory_order_relaxed);
}

extern "C" JNIEXPORT jboolean JNICALL
Java_fr_cuisinemagique_app_nativeai_NativeLlama_isLoadCancelled(JNIEnv *, jclass) {
    return g_cancel_load.load(std::memory_order_relaxed) ? JNI_TRUE : JNI_FALSE;
}

extern "C" JNIEXPORT void JNICALL
Java_fr_cuisinemagique_app_nativeai_NativeLlama_unload(JNIEnv * env, jclass) {
    std::lock_guard<std::mutex> lock(g_mutex);
    try {
        free_runtime();
    } catch (const std::exception & error) {
        throw_java(env, error.what());
    }
}

extern "C" JNIEXPORT jstring JNICALL
Java_fr_cuisinemagique_app_nativeai_NativeLlama_generateText(
    JNIEnv * env, jclass, jstring prompt, jint max_tokens) {
    std::lock_guard<std::mutex> lock(g_mutex);
    try {
        return env->NewStringUTF(infer_text(from_java(env, prompt), max_tokens).c_str());
    } catch (const std::exception & error) {
        throw_java(env, error.what());
        return nullptr;
    }
}

extern "C" JNIEXPORT jstring JNICALL
Java_fr_cuisinemagique_app_nativeai_NativeLlama_generateVision(
    JNIEnv * env, jclass, jstring prompt, jbyteArray image, jint max_tokens) {
    std::lock_guard<std::mutex> lock(g_mutex);
    if (image == nullptr) {
        throw_java(env, "Image absente.");
        return nullptr;
    }
    jbyte * bytes = env->GetByteArrayElements(image, nullptr);
    if (bytes == nullptr) {
        throw_java(env, "Lecture de l’image JNI impossible.");
        return nullptr;
    }
    const jsize length = env->GetArrayLength(image);
    try {
        const std::string result = infer_vision(from_java(env, prompt),
            reinterpret_cast<const unsigned char *>(bytes), static_cast<size_t>(length), max_tokens);
        env->ReleaseByteArrayElements(image, bytes, JNI_ABORT);
        return env->NewStringUTF(result.c_str());
    } catch (const std::exception & error) {
        env->ReleaseByteArrayElements(image, bytes, JNI_ABORT);
        throw_java(env, error.what());
        return nullptr;
    }
}

extern "C" JNIEXPORT jstring JNICALL
Java_fr_cuisinemagique_app_nativeai_NativeLlama_generateVisionDiagnostic(
    JNIEnv * env, jclass, jstring prompt, jbyteArray image, jint max_tokens, jobject listener) {
    std::lock_guard<std::mutex> lock(g_mutex);
    if (image == nullptr) {
        throw_java(env, "Image absente.");
        return nullptr;
    }
    jbyte * bytes = env->GetByteArrayElements(image, nullptr);
    if (bytes == nullptr) {
        throw_java(env, "Lecture de l’image JNI impossible.");
        return nullptr;
    }
    const jsize length = env->GetArrayLength(image);
    try {
        const std::string result = infer_vision(from_java(env, prompt),
            reinterpret_cast<const unsigned char *>(bytes), static_cast<size_t>(length), max_tokens, env, listener);
        env->ReleaseByteArrayElements(image, bytes, JNI_ABORT);
        return env->NewStringUTF(result.c_str());
    } catch (const std::exception & error) {
        env->ReleaseByteArrayElements(image, bytes, JNI_ABORT);
        throw_java(env, error.what());
        return nullptr;
    }
}

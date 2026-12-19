package fr.cuisinemagique.app.nativeai;

final class NativeLlama {
    static {
        System.loadLibrary("cuisine_ai");
    }

    private NativeLlama() {}

    static native String load(String modelPath, String projectorPath);
    static native void unload();
    static native void resetCancellation();
    static native void cancel();
    static native String generateText(String prompt, int maxTokens);
    static native String generateVision(String prompt, byte[] image, int maxTokens);
}

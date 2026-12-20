package fr.cuisinemagique.app.nativeai;

final class NativeLlama {
    interface DiagnosticListener {
        void onStage(String message);
    }

    static {
        System.loadLibrary("cuisine_ai");
    }

    private NativeLlama() {}

    static native void resetLoadCancellation();
    static native void cancelLoad();
    static native boolean isLoadCancelled();
    static native String load(String modelPath, String projectorPath, String expectedArchitecture,
                              int nCtx, int nBatch, int nUbatch);
    static native void unload();
    static native String generateText(String prompt, int maxTokens);
    static native String generateVision(String prompt, byte[] image, int maxTokens);
    static native String generateVisionDiagnostic(String prompt, byte[] image, int maxTokens, DiagnosticListener listener);
}

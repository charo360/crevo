/**
 * Gemini AI Model Configuration
 * 
 * Centralized configuration for all Gemini models with fallback support
 */

export const GEMINI_MODELS = {
    // Primary models: Nano Banana 2.1 for thumbnails/posts, fal.ai MAI-Image-2.7 Edit (#1) for Pro Retouch, Gemini 3.5 Flash for text
    PRIMARY: {
        IMAGE: 'google/gemini-nano-banana-2.1',
        RETOUCH_IMAGE: 'fal:microsoft/mai-image-2.7/edit',
        TEXT: 'google/gemini-3.5-flash',
    },
    // Fallback models via OpenRouter (server already tries Nano Banana Pro when fal fails, so client falls back to Nano Banana 2.1)
    FALLBACK: {
        IMAGE: 'google/gemini-3.1-flash-image',
        RETOUCH_IMAGE: 'google/gemini-nano-banana-2.1',
        TEXT: 'google/gemini-3.5-flash-lite',
    }
} as const;

/**
 * Get the model to use with fallback support
 */
export function getModelWithFallback(type: 'IMAGE' | 'RETOUCH_IMAGE' | 'TEXT', useFallback: boolean = false): string {
    return useFallback ? GEMINI_MODELS.FALLBACK[type] : GEMINI_MODELS.PRIMARY[type];
}

/**
 * Wrapper for AI model calls with automatic fallback
 */
export async function callWithFallback<T>(
    primaryCall: () => Promise<T>,
    fallbackCall: () => Promise<T>,
    errorMessage: string = 'AI call failed'
): Promise<T> {
    try {
        return await primaryCall();
    } catch (primaryError: any) {
        console.warn(`Primary model failed: ${primaryError.message}. Attempting fallback...`);
        
        try {
            return await fallbackCall();
        } catch (fallbackError: any) {
            console.error(`Fallback model also failed: ${fallbackError.message}`);
            throw new Error(`${errorMessage}: ${fallbackError.message}`);
        }
    }
}

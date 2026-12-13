/**
 * Gemini AI Model Configuration
 * 
 * Centralized configuration for all Gemini models with fallback support
 */

export const GEMINI_MODELS = {
    // Primary: OpenAI GPT Image 2.5 Sunburst on fal.ai for scene creation (best
    // editorial swag, natural poses, lighting, and facial expression). Retouch
    // stays on Microsoft MAI Image 2.7 for identity-faithful in-place edits.
    // Google Nano Banana 3 remains the server-side backstop if Sunburst fails.
    // Gemini 3.5 Flash for text.
    PRIMARY: {
        IMAGE: 'fal:openai/gpt-image-2.5/sunburst/edit',
        RETOUCH_IMAGE: 'fal:microsoft/mai-image-2.7/edit',
        FACE_CUTOUT: 'fal:microsoft/mai-image-2.7/edit',
        TEXT: 'google/gemini-3.5-flash',
    },
    // Fallback models via OpenRouter
    FALLBACK: {
        IMAGE: 'google/gemini-nano-banana-2.1',
        RETOUCH_IMAGE: 'google/gemini-nano-banana-2.1',
        FACE_CUTOUT: 'google/gemini-nano-banana-2.1',
        TEXT: 'google/gemini-3.5-flash-lite',
    }
} as const;

/**
 * Get the model to use with fallback support
 */
export function getModelWithFallback(type: keyof typeof GEMINI_MODELS.PRIMARY, useFallback: boolean = false): string {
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

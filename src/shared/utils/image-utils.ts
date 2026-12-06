const isHeicFile = (file: File): boolean => {
    const type = (file.type || '').toLowerCase();
    const name = (file.name || '').toLowerCase();
    return (
        type === 'image/heic' ||
        type === 'image/heif' ||
        type === 'image/heic-sequence' ||
        type === 'image/heif-sequence' ||
        name.endsWith('.heic') ||
        name.endsWith('.heif')
    );
};

/**
 * Convert iPhone / Samsung HEIC-HEIF photos into high-quality JPEG so every browser,
 * Android WebView and AI model can read them (canvas cannot decode HEIC natively).
 */
const convertHeicToJpeg = async (file: File): Promise<Blob> => {
    const { default: heic2any } = await import('heic2any');
    const converted = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.95 });
    return Array.isArray(converted) ? converted[0] : converted;
};

export const fileToBase64 = async (file: File): Promise<{ base64: string, mimeType: string }> => {
    let source: Blob = file;
    if (isHeicFile(file)) {
        try {
            source = await convertHeicToJpeg(file);
        } catch (err) {
            console.warn('HEIC conversion failed:', err);
            throw new Error(
                'This HEIC photo could not be read. Please export it as JPG (or set your camera to "Most Compatible") and try again.'
            );
        }
    }
    return blobToBase64(source, file.type);
};

const blobToBase64 = (file: Blob, fallbackType = ''): Promise<{ base64: string, mimeType: string }> => {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = () => {
            const result = reader.result as string;
            const match = result.match(/^data:([^;]+);base64,(.+)$/);
            const detectedMime = (match?.[1] || file.type || fallbackType || 'image/jpeg').toLowerCase();
            const safeMime =
                detectedMime === 'image/png' || detectedMime === 'image/webp' || detectedMime === 'image/jpeg'
                    ? detectedMime
                    : 'image/jpeg';
            resolve({ base64: match?.[2] || result.split(',')[1] || '', mimeType: safeMime });
        };
        reader.onerror = error => reject(error);
    });
};

export const imageUrlToBase64 = async (url: string): Promise<{ base64: string, mimeType: string }> => {
    try {
        // Use our backend proxy to fetch external images cleanly without CORS issues
        const proxyUrl = `/api/proxy?url=${encodeURIComponent(url)}`;
        const response = await fetch(proxyUrl);
        
        if (!response.ok) {
            throw new Error(`Failed to fetch image: ${response.status} ${response.statusText}`);
        }
        
        const blob = await response.blob();
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(blob);
            reader.onloadend = () => {
                const result = reader.result as string;
                resolve({ base64: result.split(',')[1], mimeType: blob.type });
            };
            reader.onerror = () => reject(new Error('Failed to read image file'));
        });
    } catch (error: any) {
        throw new Error(`Failed to convert image URL to base64: ${error.message || 'Unknown error'}`);
    }
};

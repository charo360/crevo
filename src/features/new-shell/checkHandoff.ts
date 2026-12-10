import type { ImageAsset } from '../../types';
import type { PhotoCheckResult } from '../../lib/photoCheck';

// The checked photo can be several MB of base64, too large for sessionStorage.
// A module-level handoff survives the client-side navigation into Daily Post,
// and carries the audit brief so the rebuild works from the check analysis.
export interface PhotoCheckBrief extends PhotoCheckResult {
    context: string;
}

let pendingImage: ImageAsset | null = null;
let pendingBrief: PhotoCheckBrief | null = null;

export function setCheckHandoff(image: ImageAsset, brief: PhotoCheckBrief): void {
    pendingImage = image;
    pendingBrief = brief;
}

export function takeCheckHandoff(): { image: ImageAsset | null; brief: PhotoCheckBrief | null } {
    const handoff = { image: pendingImage, brief: pendingBrief };
    pendingImage = null;
    pendingBrief = null;
    return handoff;
}

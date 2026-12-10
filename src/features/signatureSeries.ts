export type SeriesTemplateId = 'warm_editorial' | 'clean_studio' | 'bold_street';

export interface SavedSignatureSeries {
    enabled: boolean;
    name: string;
    template: SeriesTemplateId | '';
    started_at?: string | null;
    updated_at?: string | null;
}

export interface SeriesTemplate {
    id: SeriesTemplateId;
    label: string;
    subtitle: string;
    look: string;
    grade: string;
    lighting: string;
    composition: string;
    motif: string;
    typographyNote: string;
    overlayTemplate: string;
    headlineFont: string;
}

export const SERIES_TEMPLATES: SeriesTemplate[] = [
    {
        id: 'warm_editorial',
        label: 'Warm Editorial',
        subtitle: 'Golden film grade · serif type',
        look: 'Creamy warm highlights, soft filmic contrast, true skin with a gentle golden cast.',
        grade: 'creamy warm highlights, soft filmic contrast, gently lifted shadows and true-to-life skin with a subtle golden warmth (Kodak Portra feel) — no heavy filters, no orange skin cast',
        lighting: 'soft directional window light from the side with natural falloff and gentle catchlights',
        composition: 'classic editorial framing — subject centered or on the third, chest-up to mid-body, calm negative space in the upper third for the headline, never cropping the top of the head',
        motif: 'a recurring warm editorial setting such as a sunlit neutral wall, wood and linen textures, or a café window backdrop',
        typographyNote: 'refined high-contrast serif display type, generous letter-spacing, cream-white tone',
        overlayTemplate: 'magazine',
        headlineFont: 'Playfair Display',
    },
    {
        id: 'clean_studio',
        label: 'Clean Studio',
        subtitle: 'Bright neutral grade · modern type',
        look: 'Bright neutral balance, clean whites, low-saturation background, no color cast.',
        grade: 'clean bright neutral grading — balanced white balance, low-saturation background, crisp but soft highlights, and true-to-life skin with no color cast',
        lighting: 'large softbox-style even lighting with subtle falloff, clean catchlights and a gentle shadow under the chin',
        composition: 'minimal studio framing with generous negative space, subject centered or slightly off-center, relaxed shoulders and an uncluttered background',
        motif: 'a recurring minimal studio set such as a seamless light-grey or ivory backdrop with a simple stool or plant accent',
        typographyNote: 'clean modern grotesque sans-serif with tight, confident hierarchy in near-black',
        overlayTemplate: 'clean_card',
        headlineFont: 'Inter',
    },
    {
        id: 'bold_street',
        label: 'Bold Street',
        subtitle: 'High-contrast grade · bold type',
        look: 'Deep blacks, vivid controlled color, crisp whites and strong separation.',
        grade: 'punchy high-contrast street grading — deep blacks, vivid but controlled color, crisp whites and strong color separation, never washed out or HDR-looking',
        lighting: 'hard directional light or subtle on-camera flash with crisp shadows and energetic contrast',
        composition: 'dynamic off-center or low-angle framing with the subject on the third, confident posture and clean space for a bold headline',
        motif: 'a recurring urban setting such as a night street with neon, a crosswalk, concrete architecture, or the car',
        typographyNote: 'heavy condensed uppercase display type with a clean accent highlight',
        overlayTemplate: 'viral_pop',
        headlineFont: 'Montserrat',
    },
];

export const getSeriesTemplate = (id: string | null | undefined): SeriesTemplate | null =>
    SERIES_TEMPLATES.find((t) => t.id === id) || null;

export function buildSeriesDirective(
    series: SavedSignatureSeries | null | undefined,
    opts: { mode: 'create' | 'retouch'; contentMode?: 'creator' | 'business'; hasNewBackground?: boolean }
): string {
    if (!series?.enabled) return '';
    const template = getSeriesTemplate(series.template);
    if (!template) return '';
    const name = (series.name || template.label).trim();
    const isBusiness = opts.contentMode === 'business';

    if (opts.mode === 'retouch') {
        return ` [SIGNATURE SERIES LOOK: "${name}" — every edit in this series must share the same color grade and light: ${template.grade}; ${template.lighting}.${
            opts.hasNewBackground ? ` Any new background must match the series mood (${template.motif}).` : ''
        } Preserve 100% of the original framing, face, body and background otherwise.]`;
    }

    const framing = `Framing: ${template.composition}.`;
    const motif = isBusiness
        ? `Recurring Series Signature (keep recognizable across posts, vary the exact shot each time): ${template.motif}.`
        : 'Keep the scene, outfit and camera angle fresh each post so the feed never looks cloned — the grade, light and framing are what stay constant.';

    return ` [MY SIGNATURE SERIES: "${name}" — this post must look unmistakably part of the same series while the topic stays new. Color grade (apply visibly): ${template.grade}. Lighting: ${template.lighting}. ${framing} ${
        isBusiness ? motif : `Series rule: ${motif}`
    } Typography for any rendered headline: ${template.typographyNote}.]`;
}

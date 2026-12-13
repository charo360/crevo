/**
 * Sector playbooks — how real posts in each industry look and feel.
 * Picked from the user's niche / business description and injected into the
 * idea prompt so output follows industry grammar instead of generic AI styling.
 */

export interface VerticalPack {
    key: string;
    label: string;
    creator: string;
    business: string;
}

export const VERTICAL_PACKS: VerticalPack[] = [
    {
        key: 'glamour',
        label: 'Glamour / self-empowerment',
        creator:
            'Tasteful glamour grammar: confident poses, fully-covered styling, soft directional light, mirror, fabric and boudoir-stage context. Sensual and implied, never explicit or revealing beyond lingerie/leisure wear.',
        business:
            'Studio brand grammar: soft directional light, fabric textures, elegant staging; tasteful and platform-safe, never explicit.',
    },
    {
        key: 'fitness',
        label: 'Fitness & training',
        creator:
            'Training grammar: chalk and worn equipment close-ups, mid-rep frames with visible effort, consistent workout outfit, sweat and texture over posing; avoid mirror-flex clichés and staged smiles.',
        business:
            'Gym/studio grammar: training floor in use, class moments, a coach correcting form, membership signage as secondary detail; energy over polish.',
    },
    {
        key: 'food',
        label: 'Food & recipes',
        creator:
            'Recipe grammar: overhead prep shots with ingredients laid out in order, hands in frame, steam and crumbs as proof; window light; avoid perfect stock plating.',
        business:
            'Food business grammar: hero dishes on real surfaces, steam or condensation, hands serving, prep benches; menu items with price context where plausible.',
    },
    {
        key: 'modeling',
        label: 'Modeling & editorial',
        creator:
            'Model & editorial grammar: confident natural poses, clean agency digitals/polaroids, off-duty street-style walking shots, studio test-shoot portraits, and backstage call-time moments. A model is the subject in front of the camera — NEVER depict them tailoring, sewing, cutting fabric, or doing garment construction.',
        business:
            'Modeling agency / campaign grammar: clean editorial lookbook frames, studio lighting and seamless backdrop context, casting and campaign talent portraits; never garment-making or tailoring scenes.',
    },
    {
        key: 'fashion',
        label: 'Fashion & style',
        creator:
            'Editorial wardrobe grammar: full-body outfit checks, street-style movement (walking, turning), mirror try-ons, and styled accessories; never sewing or tailoring unless the creator is explicitly a tailor.',
        business:
            'Boutique grammar: garment on rail with store context, styled flat-lay with a size cue (hand or body), fabric texture, fitting-room mirror moment.',
    },
    {
        key: 'beauty',
        label: 'Beauty & skincare',
        creator:
            'Beauty grammar: macro skin texture, product held in hand, bathroom/vanity context, before/after under identical lighting; no heavy filters.',
        business:
            'Salon/beauty business grammar: chair-in-use shots, before/after with identical light, product shelf behind; clean but lived-in.',
    },
    {
        key: 'tech',
        label: 'Tech & gadgets',
        creator:
            'Desk and device grammar: real setups with visible cables and context, honest screen glare, hands operating the device; avoid clean render mockups.',
        business:
            'Product/software grammar: device in real use, desk context, onboarding moment with hands; no abstract renders or floating UI.',
    },
    {
        key: 'travel',
        label: 'Travel & places',
        creator:
            'Place grammar: wide frames that establish where you are, one human detail (ticket, local food, worn shoes), consistent grade; avoid postcard landmarks.',
        business:
            'Hospitality grammar: room or table detail, hosts at work, arrival moments; warm but not staged.',
    },
    {
        key: 'gaming',
        label: 'Gaming & streaming',
        creator:
            'Stream grammar: screen-plus-face reaction moments, controller and hand close-ups, ambient RGB context; authentic reaction over posed headset shots.',
        business:
            'Gaming venue/product grammar: setups in use, tournament moments, gear detail with hands; neon accents kept believable.',
    },
    {
        key: 'music',
        label: 'Music & performance',
        creator:
            'Performance grammar: instrument detail, stage or rehearsal context, motion and low-light grain; avoid lip-synced posing.',
        business:
            'Venue/lesson grammar: rehearsal in progress, instruments waiting, teacher-and-student moment; sound equipment as texture.',
    },
    {
        key: 'services',
        label: 'Services & business',
        creator:
            'Professional grammar: real workspace with a person mid-task, tools of the trade, client-facing details; avoid stock handshake photos.',
        business:
            'Service business grammar: real workspace with a person mid-task, before/after of the work, tools of the trade; avoid stock handshake photos.',
    },
    {
        key: 'retail',
        label: 'Shop & products',
        creator:
            'Product-led creator grammar: the exact item with texture and scale cues, hands styling it, everyday context.',
        business:
            'Retail grammar: shelf abundance, shoppers\u2019 hands, checkout detail, new-stock arrival; the exact item stays the hero.',
    },
];

const KEYWORD_MAP: Array<{ key: string; words: string[] }> = [
    { key: 'glamour', words: ['onlyfans', 'glamour', 'boudoir', 'lingerie', 'adult creator', 'sensual', 'self-empowerment'] },
    { key: 'modeling', words: ['model', 'modeling', 'modelling', 'runway', 'lookbook', 'editorial model', 'commercial model', 'photo model', 'comp card', 'brand ambassador'] },
    { key: 'fitness', words: ['fitness', 'gym', 'workout', 'training', 'coach', 'health', 'yoga', 'pilates', 'nutrition', 'weight'] },
    { key: 'food', words: ['food', 'recipe', 'cook', 'bake', 'bakery', 'restaurant', 'cafe', 'coffee', 'chef', 'kitchen', 'pastry'] },
    { key: 'fashion', words: ['fashion', 'style', 'boutique', 'clothing', 'apparel', 'outfit', 'streetwear', 'jewel', 'accessor'] },
    { key: 'beauty', words: ['beauty', 'makeup', 'skincare', 'cosmetic', 'hair', 'salon', 'nails', 'barber', 'spa'] },
    { key: 'tech', words: ['tech', 'software', 'app', 'gadget', 'ai ', 'developer', 'saas', 'electronic'] },
    { key: 'travel', words: ['travel', 'hotel', 'hospitality', 'tour', 'destination', 'resort', 'airbnb'] },
    { key: 'gaming', words: ['gaming', 'gamer', 'stream', 'esports', 'twitch'] },
    { key: 'music', words: ['music', 'musician', 'producer', 'band', 'dj', 'instrument', 'singer'] },
    { key: 'services', words: ['service', 'agency', 'consult', 'marketing', 'real estate', 'law', 'account', 'coach'] },
    { key: 'retail', words: ['shop', 'store', 'retail', 'ecommerce', 'product', 'goods', 'merch'] },
];

const FALLBACK: VerticalPack = {
    key: 'other',
    label: 'General',
    creator:
        'Real-life grammar: candid moments with one vivid, specific detail; avoid generic aesthetics and stock sincerity.',
    business:
        'Product-first grammar: show the exact item with texture and scale cues, human hands when useful; context over polish.',
};

export function resolveVerticalPack(text: string | undefined | null): VerticalPack {
    const haystack = (text || '').toLowerCase();
    if (!haystack.trim()) return FALLBACK;
    for (const entry of KEYWORD_MAP) {
        if (entry.words.some((w) => haystack.includes(w))) {
            const pack = VERTICAL_PACKS.find((p) => p.key === entry.key);
            if (pack) return pack;
        }
    }
    return FALLBACK;
}

/**
 * Market benchmark looks — a curated internal quality bar, not a template gallery.
 * Entries describe real, high-performing post patterns from the market so the idea
 * engine can be held to their specificity and payoff. They are passed to the model
 * as reference only and must never be copied into user-facing ideas.
 */

export interface BenchmarkLook {
    id: string;
    mode: 'creator' | 'business';
    category: string;
    verticals?: string[];
    title: string;
    topic: string;
    headline: string;
    why: string;
}

export const BENCHMARK_LOOKS: BenchmarkLook[] = [
    // ---------------- Visual / Modeling / Fashion / Beauty Creators ----------------
    {
        id: 'cr_digitals',
        mode: 'creator',
        category: 'digitals',
        verticals: ['modeling', 'fashion', 'glamour', 'beauty'],
        title: 'Fresh Digitals, Zero Retouch',
        topic: 'Clean waist-up natural daylight portrait against a plain warm plaster wall, simple fitted black tank, relaxed shoulders, unposed confident gaze straight into the lens.',
        headline: '',
        why: 'Raw agency-style digitals perform massively on feeds because confidence without heavy production feels real and high-status.',
    },
    {
        id: 'cr_offduty_walk',
        mode: 'creator',
        category: 'street',
        verticals: ['modeling', 'fashion', 'glamour', 'travel'],
        title: 'Off-Duty Between Castings',
        topic: 'Candid mid-stride full-body shot crossing a sunlit city sidewalk in an effortless oversized blazer and fitted basics, hair catching the breeze, tote over one shoulder, slightly off-center 35mm framing.',
        headline: '',
        why: 'Movement and effortless off-duty styling outperform stiff posed portraits in saves and shares.',
    },
    {
        id: 'cr_calltime_mirror',
        mode: 'creator',
        category: 'bts',
        verticals: ['modeling', 'fashion', 'beauty', 'glamour'],
        title: 'Call Time at 6:30am',
        topic: 'Backstage dressing room mirror shot before stepping onto set, studio light stands visible behind, hair clipped halfway done, calm half-smile while holding the phone naturally.',
        headline: 'POV: 6:30am call time before anyone sees the final shot',
        why: 'Real backstage access creates instant curiosity and in-group recognition.',
    },
    {
        id: 'cr_onset_flash',
        mode: 'creator',
        category: 'editorial',
        verticals: ['modeling', 'fashion', 'glamour', 'music'],
        title: 'One Take on Seamless',
        topic: 'Crisp direct-flash editorial portrait on a clean studio backdrop, strong natural shadow behind the subject, sharp eye contact, modern tailored look, candid in-between-frames posture.',
        headline: '',
        why: 'Editorial direct-flash portraits stop the scroll instantly and earn saves as pose/style inspiration.',
    },
    {
        id: 'cr_book_pick',
        mode: 'creator',
        category: 'ask',
        verticals: ['modeling', 'fashion', 'beauty', 'glamour'],
        title: 'Which Frame Makes the Book?',
        topic: 'Close-up editorial portrait in soft afternoon window light, natural skin texture visible, subtle tilt of the chin, clean neutral background with shallow depth of field.',
        headline: 'Would you put this in the portfolio?',
        why: 'Inviting followers to act as the casting director or creative director triggers immediate comments.',
    },
    // ---------------- Creator (General / Fitness / Lifestyle) ----------------
    {
        id: 'cr_transformation',
        mode: 'creator',
        category: 'transformation',
        verticals: ['fitness', 'beauty', 'other'],
        title: '90 Days, Same Bathroom Light',
        topic: 'Bathroom mirror selfie in identical flat light, same pose and phone height as six months ago; the only visible change is posture and a faded sticker on the door frame.',
        headline: '',
        why: 'The fixed frame makes the change undeniable and rewards people for zooming in — saves and shares follow.',
    },
    {
        id: 'cr_early_ritual',
        mode: 'creator',
        category: 'ritual',
        title: 'The Parking Lot at 5:47am',
        topic: 'Empty parking lot in cold blue pre-dawn light, one car with fogged windows; person walking toward the entrance, hood up, gym bag over one shoulder.',
        headline: 'POV: the lot at 5:47am',
        why: 'A precise time creates in-group recognition; the comments fill with "that is literally me".',
    },
    {
        id: 'cr_micro_tip',
        mode: 'creator',
        category: 'tip',
        title: 'Three Seconds Between Takes',
        topic: "Extreme close-up of hands wiping a phone lens with a hoodie sleeve on a kitchen counter, morning window light raking across the glass.",
        headline: '3 seconds that fix soft video',
        why: 'Tiny, immediately usable fix — the cheapest possible save and re-share.',
    },
    {
        id: 'cr_callout',
        mode: 'creator',
        category: 'callout',
        title: 'Stop Buying the Big One',
        topic: 'Kitchen counter with a bulk bottle and a small bottle side by side, small one in focus, unfiltered daylight, one bottle still wearing the receipt sticker.',
        headline: 'The big one is costing you',
        why: 'Names a purchase people made this week; disagreement in comments is free reach.',
    },
    {
        id: 'cr_haul',
        mode: 'creator',
        category: 'dump',
        title: 'Sunday Market Haul',
        topic: 'Four-frame photo dump: tote bag on the passenger seat, produce close-up on the counter, crumpled receipt, pan already heating on the stove.',
        headline: '',
        why: 'A complete sensory sequence people save and screenshot as their own shopping list.',
    },
    {
        id: 'cr_curiosity',
        mode: 'creator',
        category: 'story',
        title: 'The Email at 11:58pm',
        topic: 'Laptop open on an unmade bed at night, only the screen glowing on the person\u2019s face, blanket kicked to the floor, half-finished tea on the nightstand.',
        headline: '',
        why: 'Curiosity gap plus a believable setting — the caption starts a conversation without staging anything.',
    },
    {
        id: 'cr_honest_bts',
        mode: 'creator',
        category: 'bts',
        title: 'What 4am Actually Looks Like',
        topic: 'Half-lit kitchen with a single lamp, coffee steam in cold air, hair unbrushed, dishes still in the sink from the night before.',
        headline: '',
        why: 'Removes the glamour; human proof earns trust and comments from people who relate.',
    },
    {
        id: 'cr_challenge',
        mode: 'creator',
        category: 'challenge',
        title: 'I Said Yes for Seven Days',
        topic: 'Whiteboard with seven tally marks beside a laptop on a desk; last frame shows a half-used calendar page and a visibly lighter notebook.',
        headline: '7 days, 7 yeses',
        why: 'Progress you can see at a glance and follow day by day — a serialized format.',
    },
    {
        id: 'cr_myth_bust',
        mode: 'creator',
        category: 'myth',
        title: 'Your Form Is Not the Problem',
        topic: 'Empty gym floor in harsh overhead light, a single dumbbell left mid-floor, one worn shoe planted next to it, low angle from floor level.',
        headline: 'It is your shoes',
        why: 'Counterintuitive claim backed by one concrete object; the argument happens in comments.',
    },
    {
        id: 'cr_ask',
        mode: 'creator',
        category: 'ask',
        title: 'Rate the Setup, Be Brutal',
        topic: 'Overhead desk shot with mismatched cables, a chipped mug and a crooked lamp; nothing arranged, late-afternoon light from one side.',
        headline: 'Rate it, be honest',
        why: 'An explicit invitation lowers the effort to comment to almost zero.',
    },
    {
        id: 'cr_series',
        mode: 'creator',
        category: 'series',
        title: 'One Coat, Three Cities',
        topic: 'Same coat and same pose in three different street corners — wet pavement, tiled station floor, dry stone steps — all shot at eye level in flat daylight.',
        headline: '',
        why: 'A repeatable frame people follow and recreate with their own wardrobe.',
    },
    {
        id: 'cr_milestone',
        mode: 'creator',
        category: 'result',
        title: 'First Sale at 11:58pm',
        topic: 'Phone screen lighting a face in a dark room, notification banner visible but small, unposed reaction, one hand still on the keyboard.',
        headline: '',
        why: 'A real milestone with a timestamp people can believe — micro-win authenticity.',
    },

    // ---------------- Business ----------------
    {
        id: 'bz_product_hero',
        mode: 'business',
        category: 'product',
        title: 'The 6am Bake',
        topic: 'Sourdough loaves cooling on a linen cloth by the front window, visible steam, flour dust on a slate counter, shot slightly above counter height.',
        headline: '',
        why: 'Sensory freshness sells the product in one glance, no copy needed.',
    },
    {
        id: 'bz_offer',
        mode: 'business',
        category: 'offer',
        title: 'Wednesdays Only',
        topic: 'Two coffee cups on the counter, one being slid forward by a barista\u2019s hand, small hand-written chalkboard leaning against the grinder.',
        headline: '2-for-1 until noon',
        why: 'Concrete scarcity and a deadline; zero design polish required to convert.',
    },
    {
        id: 'bz_social_proof',
        mode: 'business',
        category: 'proof',
        title: 'Order Number 500',
        topic: 'Counter with a cake box and a hand-written number tag, staff hands tying a ribbon at the corner, shallow depth of field on the tag.',
        headline: '',
        why: 'A milestone that looks real instead of a testimonial graphic.',
    },
    {
        id: 'bz_how',
        mode: 'business',
        category: 'how',
        title: 'From Order to Door',
        topic: 'Three frames: phone showing an order, hands packing at a wooden table, courier bag resting on a doorstep in flat morning light.',
        headline: 'Order to door in one day',
        why: 'Removes purchase anxiety in a single scroll — clarity beats persuasion.',
    },
    {
        id: 'bz_closing',
        mode: 'business',
        category: 'bts',
        title: 'Closing Time',
        topic: 'Empty shop with chairs stacked on tables, owner\u2019s hands counting receipts under the one remaining light, front door still showing the street.',
        headline: '',
        why: 'Humanizes the business and earns local trust — people shop where they recognize someone.',
    },
    {
        id: 'bz_announce',
        mode: 'business',
        category: 'news',
        title: 'New Door, Same Corner',
        topic: 'Storefront at dusk with interior lights on, a ladder still propped against the new signage, wet sidewalk reflecting the window.',
        headline: 'We redid the door',
        why: 'News customers can verify by walking past — believable and shareable locally.',
    },
    {
        id: 'bz_teaser',
        mode: 'business',
        category: 'teaser',
        title: 'Something Is Proofing',
        topic: 'Cropped close-up of dough rising in a floured proofing basket, timer clipped to the shelf beside it, cool morning light.',
        headline: '',
        why: 'Shows the work before the reveal; curiosity without a single exclamation mark.',
    },
    {
        id: 'bz_team',
        mode: 'business',
        category: 'team',
        title: 'First Day',
        topic: 'New hire\u2019s hands tying an apron behind the counter, name tag resting on the till, their old shoes still by the staff door.',
        headline: '',
        why: 'Candid team moments beat posed lineups and signal a business that is growing.',
    },
    {
        id: 'bz_customer',
        mode: 'business',
        category: 'story',
        title: 'She Ordered It for Her Mom',
        topic: 'Box being sealed at the counter with a hand-written note visible inside, tape gun and address label beside it, warm indoor light.',
        headline: '',
        why: 'One small true story turns a transaction into something people want to share.',
    },
    {
        id: 'bz_seasonal',
        mode: 'business',
        category: 'seasonal',
        title: 'First Cold Morning',
        topic: 'Steam rising from a cup on the outdoor table, condensation on the window behind it, scarf draped over the next chair, flat overcast light.',
        headline: '',
        why: 'Ties the product to a moment everyone in town is experiencing this week.',
    },
    {
        id: 'bz_process',
        mode: 'business',
        category: 'process',
        title: 'Why It Takes 48 Hours',
        topic: 'Three still frames of the same dough at different stages on the same counter, a visible timer face in each frame, cool side light.',
        headline: '48 hours, not 4',
        why: 'Explains the price through craft; the number makes it concrete and quotable.',
    },
    {
        id: 'bz_local',
        mode: 'business',
        category: 'local',
        title: 'The Corner Everyone Walks Past',
        topic: 'Exterior shot of the shop from across the street in flat morning light, a regular crossing toward the door, window display half-built.',
        headline: '',
        why: 'Forces local recognition and comments from people who know the corner.',
    },
];

const hashSeed = (text: string): number => {
    let h = 0;
    for (let i = 0; i < text.length; i += 1) {
        h = (h * 31 + text.charCodeAt(i)) >>> 0;
    }
    return h;
};

/** Deterministic daily rotation: a different, category-diverse trio every day, matched to vertical when available. */
export function pickBenchmarks(
    mode: 'creator' | 'business',
    dayKey: string,
    count = 3,
    verticalKey?: string
): BenchmarkLook[] {
    const modePool = BENCHMARK_LOOKS.filter((b) => b.mode === mode);
    if (!modePool.length) return [];
    const matched = verticalKey
        ? modePool.filter((b) => Array.isArray(b.verticals) && b.verticals.includes(verticalKey))
        : [];
    const pool = matched.length >= Math.min(count, 2) ? matched : modePool;
    const start = hashSeed(`${mode}:${verticalKey || 'all'}:${dayKey}`) % pool.length;
    const picked: BenchmarkLook[] = [];
    const usedCategories = new Set<string>();
    for (let i = 0; picked.length < Math.min(count, pool.length) && i < pool.length * 2; i += 1) {
        const item = pool[(start + i) % pool.length];
        if (usedCategories.has(item.category)) continue;
        picked.push(item);
        usedCategories.add(item.category);
    }
    return picked;
}

export function benchmarkPromptBlock(
    mode: 'creator' | 'business',
    dayKey: string,
    count = 3,
    verticalKey?: string
): string {
    const picks = pickBenchmarks(mode, dayKey, count, verticalKey);
    if (!picks.length) return '';
    const body = picks
        .map(
            (b, i) =>
                `${i + 1}. "${b.title}" — ${b.topic}${b.headline ? ` On-image text: "${b.headline}".` : ' No text on the image.'} Why it works: ${b.why}`
        )
        .join('\n');
    return `MARKET QUALITY BAR — real post patterns that are performing in the market right now. Study their level of specificity and payoff:
${body}

ANTI-DRIFT — these are the standard, not the plan:
- Do NOT reuse any subject, setting, prop, phrasing or headline from the examples. Your idea must not read like any of them.
- Match their clarity, specificity and hook power, while staying 100% authentic to THIS creator's real profession, current trends and local area — never invent bizarre or off-role activities just to seem unexpected.
- A different reference set appears each day; never let ideas drift toward these examples.`;
}

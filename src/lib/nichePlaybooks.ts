// Industry playbooks: what real people in each niche actually post.
// Injected into idea prompts and image prompts so a fitness coach gets gym
// posts, a realtor gets listing posts, and nothing reads like a movie scene.

export interface NichePlaybook {
    id: string;
    label: string;
    match: RegExp;
    posts: string[];
    shots: string[];
    hooks: string[];
    avoid: string[];
}

export const NICHE_PLAYBOOKS: NichePlaybook[] = [
    {
        id: 'fitness',
        label: 'Fitness & training',
        match: /\b(fitness|gym|work ?outs?|personal train(er|ing)?|bodybuild|lift(ing|er)?|nutrition coach|strength coach|pilates|yoga|run(ning|ner)?|athlete)\b/gi,
        posts: [
            'post-workout gym mirror selfie',
            'form check on a real lift (deadlift, squat, press)',
            'meal prep containers lined up',
            'monthly progress update with a short honest caption',
            'coach sharing a client win',
            'simple training plan offer with a few spots left',
        ],
        shots: [
            'standing in the gym mirror holding the phone, sweaty after training',
            'mid-lift in a real gym with plates and racks around',
            'protein shake and meal prep boxes on the kitchen counter',
            'outdoor run in the park wearing normal training clothes',
        ],
        hooks: ['Leg day never misses', 'Stop skipping your warm up', '3 lifts I wish I started sooner'],
        avoid: ['fake before/after lighting', 'shredded-in-7-days claims', 'poses that do not look like a real gym'],
    },
    {
        id: 'beauty',
        label: 'Beauty & skincare',
        match: /\b(beauty|make ?up|mua|skincare|skin care|glam|cosmetic|lash(es)?|nails?|esthetician|hair care|fragrance)\b/gi,
        posts: [
            'get ready with me at the mirror',
            'before and after makeup on the same person',
            'new product flatlay or swatches on the hand',
            'skincare shelfie of the routine',
            'client glam result with a short story',
        ],
        shots: [
            'selfie in front of a vanity mirror with warm bulbs',
            'close-up of finished makeup with real skin texture',
            'hand holding the product next to the face',
            'skincare bottles lined up on a bathroom shelf',
        ],
        hooks: ['5 minute glow up', 'This lip combo is everywhere', 'Real skin, real texture'],
        avoid: ['plastic over-filtered skin', 'fake before/after lighting', 'invented brand names'],
    },
    {
        id: 'modeling',
        label: 'Modeling & editorial',
        match: /\b(model(s|ing|ling)?|fashion model|runway model|commercial model|photo model|editorial model|fitness model|swimwear model|glamour model|brand ambassador|comp card|digitals|polaroids|lookbook|casting|go-?see)\b/gi,
        posts: [
            'raw agency digitals / polaroids in clean daylight against a plain wall',
            'editorial portrait or lookbook frame from a real shoot',
            'backstage or call-time mirror check in hair and makeup before stepping on set',
            'off-duty model street style walk heading to a casting or go-see',
            'on-set behind the scenes beside studio lights, reflector or seamless backdrop',
            'test shoot close-up portrait with natural skin texture and effortless pose',
            'fitting or outfit check before a runway or campaign shoot',
        ],
        shots: [
            'confident full-body or waist-up editorial portrait in natural daylight or studio strobe',
            'off-duty street style frame walking down a city sidewalk between castings',
            'clean agency digital / polaroid style shot in simple fitted basics against a neutral wall',
            'backstage vanity mirror or studio set with light stands softly visible in the background',
        ],
        hooks: ['Digitals update', 'Off-duty between castings', 'On set today', 'Which frame makes the book?'],
        avoid: [
            'tailoring, sewing, pinning fabric, measuring tape around garments, or operating a sewing machine (a model poses and shoots — they are NOT a tailor or seamstress)',
            'generic office desks or unrelated craft workspaces',
            'over-filtered plastic skin or stiff stock-catalog smiles',
        ],
    },
    {
        id: 'fashion',
        label: 'Fashion & style',
        match: /\b(fashion|outfit(s)?|style|stylist|clothing|streetwear|boutique|apparel|sneaker|wardrobe)\b/gi,
        posts: [
            'outfit check in the mirror',
            'street style walk before heading out',
            'fitting room try-on',
            'new arrivals laid out flat',
            'one piece styled three ways',
            'closet reset or sale drop',
        ],
        shots: [
            'full length mirror outfit check in a normal room',
            'walking down the street mid step in the outfit',
            'the look laid out flat on the bed',
        ],
        hooks: ['One pair of jeans, five looks', 'Would you wear this?', 'New drop this week'],
        avoid: ['catalog studio poses', 'fake designer logos', 'unrealistic body edits'],
    },
    {
        id: 'food',
        label: 'Food & cooking',
        match: /\b(food|recipe|cook(ing|er)?|chef|baker|bakery|restaurant|kitchen|meal prep|dessert|coffee shop owner|cafe owner|barista)\b/gi,
        posts: [
            'finished dish shot before eating',
            'recipe steps with fresh ingredients',
            'ingredient haul from the market',
            'new menu item announcement',
            'behind the counter during service',
            'what I eat in a day cover',
        ],
        shots: [
            'overhead of the finished plate on a wooden table',
            'hands chopping fresh ingredients on a cutting board',
            'steaming pan on the stove in a real kitchen',
        ],
        hooks: ['15 minute dinner that never fails', 'Rate this plate 1 to 10', 'New on the menu'],
        avoid: ['plastic stock food', 'invented awards or claims', 'fake restaurant hype'],
    },
    {
        id: 'music',
        label: 'Music & performance',
        match: /\b(music|musician|singer|rapper|dj|producer|song ?writer|band|artist on stage|studio session)\b/gi,
        posts: [
            'studio session in the booth',
            'stage or open mic performance',
            'single or album release promo',
            'late night writing session',
            'instrument or gear close up',
        ],
        shots: [
            'at the mic in a real recording booth',
            'on a small stage with the crowd in the background',
            'guitar and notebook on the couch at home',
        ],
        hooks: ['New single drops Friday', 'Made this in one take', 'First show back'],
        avoid: ['fake stadium crowds', 'borrowed fame flexes', 'fake play counts'],
    },
    {
        id: 'adult_creator',
        label: 'Creator / subscription content',
        match: /\b(onlyfans|fansly|nsfw|adult content|spicy creator|18\+|subscription content|premium content creator|lingerie model)\b/gi,
        posts: [
            'new post is live teaser (link in bio)',
            'loungewear or dress up mirror selfie, fully covered and tasteful',
            'day out: lunch, coffee or dinner',
            'weekend trip or hotel stay',
            'gym or wellness class',
            'answering a question from subscribers',
            'behind the scenes of a shoot day, fully safe for social',
            'limited time discount for new subscribers',
        ],
        shots: [
            'walking a city street in a normal casual outfit',
            'sitting at a lunch table or café with a drink',
            'relaxed on the couch in the living room in daylight',
            'poolside or beach in bright daylight',
            'hotel room or balcony while traveling',
            'gym mirror or studio after a class',
        ],
        hooks: ['New post is live', 'Behind the scenes today', 'Q and A: ask me anything'],
        avoid: ['explicit or suggestive poses', 'fake earnings dashboards', 'sob story money screenshots', 'anything that breaks platform rules', 'every photo in a bedroom'],
    },
    {
        id: 'business',
        label: 'Business & coaching',
        match: /\b(business|entrepreneur|coach(ing)?|consultant|marketing|agency|freelanc(e|er)|course creator|e-?commerce|shop owner|ceo|founder)\b/gi,
        posts: [
            'real desk work moment',
            'client result or testimonial cover',
            'new offer or service announcement',
            'lesson learned in business',
            'speaking or teaching a small group',
        ],
        shots: [
            'at the desk with laptop and notebook',
            'speaking to a small room with a whiteboard behind',
            'working at a normal office or home setup',
        ],
        hooks: ['What nobody tells you about this', 'New service, 3 spots left', 'This changed how I work'],
        avoid: ['rented supercar flex', 'blurred fake dashboards', 'guaranteed-income claims'],
    },
    {
        id: 'realestate',
        label: 'Real estate',
        match: /\b(real estate|realtor|real estate agent|property|listing agent|broker|home sales|mortgage)\b/gi,
        posts: [
            'just listed walkthrough cover',
            'keys handover at the door',
            'inside a bright staged room',
            'just sold announcement',
            'neighborhood or view highlight',
        ],
        shots: [
            'standing in front of the listed house',
            'handing over keys at the front door',
            'bright staged living room with natural light',
        ],
        hooks: ['Just listed this one', 'Sold in 5 days', 'Touring this kitchen today'],
        avoid: ['fake sold signs', 'misleading property claims', 'stock mansion photos that are not the listing'],
    },
    {
        id: 'hair',
        label: 'Hair & barbering',
        match: /\b(barber|hair ?stylist|hairstylist|salon|haircut|braider|loctician|cosmetologist)\b/gi,
        posts: [
            'fresh cut or color close up',
            'client in the chair with a mirror shot',
            'before and after transformation',
            'booking reminder for the week',
            'tools laid out on the station',
        ],
        shots: [
            'close up of a fresh cut under salon lighting',
            'client in the chair wearing a cape, stylist behind them',
            'clippers, combs and products on the counter',
        ],
        hooks: ['Fresh cut, fresh start', 'Book before the weekend', 'From grown out to sharp'],
        avoid: ['fake client photos', 'invented certifications', 'over-edited hair texture'],
    },
    {
        id: 'gaming',
        label: 'Gaming & streaming',
        match: /\b(gam(er|ing)|stream(er|ing)?|twitch|esports|console|pc build|speedrun)\b/gi,
        posts: [
            'desk setup photo',
            'new stream schedule',
            'highlight or clip cover',
            'new gear or controller',
            'win reaction moment',
        ],
        shots: [
            'seated at the desk with the monitor glow behind',
            'controller and headset close up on the desk',
            'room with LED lights at night',
        ],
        hooks: ['New stream time this week', 'This setup cost less than you think', 'Clutch play of the night'],
        avoid: ['fake giveaway scams', 'fake follower counts', 'stolen clip frames'],
    },
    {
        id: 'travel',
        label: 'Travel',
        match: /\b(travel|traveler|traveller|digital nomad|destination|backpack(er|ing)|wanderlust|tour guide)\b/gi,
        posts: [
            'destination view photo',
            'local food find',
            'hidden spot most people miss',
            'hotel or stay tour',
            'packing list flatlay',
            'travel day story',
        ],
        shots: [
            'standing at a lookout with the view behind',
            'candid walk through a narrow old town street',
            'open suitcase with clothes packed',
        ],
        hooks: ['Go here before everyone else', '24 hours in this city', 'What I packed for a week'],
        avoid: ['stock postcard shots', 'fake prices or deals', 'pretending sponsored stays'],
    },
    {
        id: 'photography',
        label: 'Photo & video',
        match: /\b(photograph(er|y)?|videograph(er|y)?|filmmaker|content creation studio|camera work|photoshoot)\b/gi,
        posts: [
            'behind the scenes at a real shoot',
            'gear laid out flat',
            'editing desk moment',
            'favorite shot of the week',
            'booking slots open',
        ],
        shots: [
            'holding the camera at a real shoot location',
            'camera bag and lenses on the floor',
            'desk with edited photos on the screen',
        ],
        hooks: ['Favorite shot this week', '3 slots open this month', 'How I got this shot'],
        avoid: ['fake client work', 'misleading gear claims', 'borrowed photos passed off as own'],
    },
    {
        id: 'art',
        label: 'Art & design',
        match: /\b(artist|illustrator|painter|painting|drawing|designer|graphic design|art studio|tattoo(er| artist)?)\b/gi,
        posts: [
            'studio desk with work in progress',
            'close up of a finished piece',
            'sketchbook page',
            'commission slots open',
            'packing a sold order',
        ],
        shots: [
            'in the studio with paint or tablet in hand',
            'hands drawing at the desk',
            'finished pieces on the wall behind',
        ],
        hooks: ['Commission slots open', 'From sketch to final', 'This one took 20 hours'],
        avoid: ['stolen artwork', 'fake gallery claims', 'AI passed off as hand drawn'],
    },
    {
        id: 'home',
        label: 'Home & decor',
        match: /\b(home decor|interior design|diy|renovat(ion|ing)|thrift(ing)?|organiz(ing|ation)|furniture|handyman|cleaning business)\b/gi,
        posts: [
            'room makeover before and after',
            'thrift or marketplace find',
            'cozy corner of the home',
            'small DIY win',
            'shelf or closet organization',
        ],
        shots: [
            'finished cozy living room corner',
            'mid project with paint brush or tools',
            'shelf styled with plants and books',
        ],
        hooks: ['Before and after this room', 'Thrift find of the month', 'This cost under 50'],
        avoid: ['stock catalog rooms', 'fake price tags', 'claims of sponsored tools'],
    },
    {
        id: 'parenting',
        label: 'Family & parenting',
        match: /\b(mom|mommy|dad|dad life|parent(ing)?|family content|motherhood|fatherhood)\b/gi,
        posts: [
            'honest morning routine',
            'day out with the kids',
            'baby or kid essentials flatlay',
            'real talk caption about the day',
            'small milestone moment',
        ],
        shots: [
            'candid at home with kids nearby, natural and unposed',
            'park day with stroller and snacks',
            'family moment from behind on a walk',
        ],
        hooks: ['Real morning with two kids', 'Things I actually use daily', 'Nobody warned me about this'],
        avoid: ['perfect staged family ads', 'sharenting private details', 'fake product claims'],
    },
    {
        id: 'pets',
        label: 'Pets',
        match: /\b(pet(s)?|dog(s)?|cat(s)?|puppy|kitten|groomer|vet|animal rescue|dog training)\b/gi,
        posts: [
            'pet portrait at home',
            'grooming or vet day',
            'new toy or treat',
            'adoption or rescue promo',
            'walk or park day',
        ],
        shots: [
            'pet close up at home on the couch or floor',
            'pet running at the park',
            'person holding or petting the pet',
        ],
        hooks: ['He chose the couch again', 'Adopt don t shop', 'Grooming day glow up'],
        avoid: ['fake rescue stories', 'stolen pet photos', 'unsafe pet handling'],
    },
    {
        id: 'auto',
        label: 'Auto & detailing',
        match: /\b(mechanic|car detail(ing|er)?|auto repair|car build|jdm|truck|motorcycle|bike build|cars?)\b/gi,
        posts: [
            'fresh detail shine',
            'new parts install',
            'drive day photo',
            'garage build progress',
        ],
        shots: [
            'car parked with fresh detail and clean reflections',
            'hands working under the hood',
            'interior or dash close up',
        ],
        hooks: ['Fresh detail on this one', 'New parts finally on', 'Garage progress update'],
        avoid: ['borrowed cars', 'fake horsepower claims', 'unsafe stunt shots'],
    },
    {
        id: 'tech',
        label: 'Tech & gadgets',
        match: /\b(tech|gadget|apps?|software|developer|coder|programmer|it |computer|smartphone review|ai tools?)\b/gi,
        posts: [
            'desk setup photo',
            'unboxing a new device',
            'workflow or app tip',
            'screen or workspace shot',
            'favorite tools list',
        ],
        shots: [
            'clean desk with laptop and monitor',
            'holding the new device up to the camera',
            'close up of the gadget in hand',
        ],
        hooks: ['This app replaced 3 of mine', 'The 20 dollar gadget I use daily', 'My whole workflow in one screen'],
        avoid: ['fake benchmarks', 'unreadable screen text as the subject', 'invented sponsorship'],
    },
];

export const GENERIC_PLAYBOOK: NichePlaybook = {
    id: 'generic',
    label: 'your niche',
    match: /$^/,
    posts: [
        'real day in the life moment',
        'honest update for followers',
        'question that invites comments',
        'behind the scenes of the actual work',
        'quick tip from experience',
        'small win worth sharing',
    ],
    shots: [
        'candid natural photo at home or outdoors',
        'doing the actual work at a desk, counter or workspace',
        'out on a normal walk with everyday clothes',
    ],
    hooks: ['Real talk about today', 'What do you think?', 'Small win worth sharing'],
    avoid: ['movie style scenes', 'fake props', 'invented words or brands'],
};

export const detectNichePlaybook = (...texts: Array<string | undefined | null>): NichePlaybook => {
    const hay = texts.filter(Boolean).join(' ').toLowerCase();
    if (!hay.trim()) return GENERIC_PLAYBOOK;
    let best: NichePlaybook = GENERIC_PLAYBOOK;
    let bestScore = 0;
    for (const playbook of NICHE_PLAYBOOKS) {
        const matches = hay.match(new RegExp(playbook.match.source, 'gi'));
        const score = matches ? matches.length : 0;
        if (score > bestScore) {
            best = playbook;
            bestScore = score;
        }
    }
    return bestScore > 0 ? best : GENERIC_PLAYBOOK;
};

// For idea prompts: how this industry actually posts.
export const buildPlaybookIdeaBlock = (playbook: NichePlaybook): string =>
    playbook.id === 'generic'
        ? ''
        : `\nINDUSTRY PLAYBOOK — how real people in ${playbook.label} post (pick ONE post type and adapt it to this creator; do not copy word for word):
- Real post types: ${playbook.posts.join('; ')}
- Real photo style: ${playbook.shots.join('; ')}
- Headline styles that fit: ${playbook.hooks.join(' / ')}
- Never stage: ${playbook.avoid.join('; ')}`;

// For the image prompt: make the photo look like a real post in this industry.
// When the user already gave an explicit scene/topic, keep the playbook strictly
// as authenticity + "avoid" guardrails so example shots never fight the scene.
export const buildPlaybookPhotoLine = (playbook: NichePlaybook, hasExplicitScene = false): string => {
    if (playbook.id === 'generic') return '';
    if (hasExplicitScene) {
        return `INDUSTRY GUARDRAILS (${playbook.label}): Follow the exact scene below like a real, authentic social post in ${playbook.label} — never substitute a different activity or movie scene. Strictly avoid: ${playbook.avoid.join('; ')}.`;
    }
    return `INDUSTRY PHOTO STYLE (${playbook.label}): real posts look like — ${playbook.shots
        .slice(0, 3)
        .join('; ')}. Stage the photo like one of these real daily posts, never a movie scene. Avoid: ${playbook.avoid
        .slice(0, 2)
        .join('; ')}.`;
};

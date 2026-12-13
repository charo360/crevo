// Free ($0) Live Trend Radar — fetches real-time public signals from:
//   1. Google Trends Daily RSS (local country/area trends)
//   2. Reddit public JSON (real discussions, viral POVs & questions in the creator's niche)
//   3. Google News RSS (current viral TikTok/Instagram/culture buzz in that niche & area)
// Cached in memory for 6 hours per (niche, geo, area) so it is fast and costs $0.

const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_CACHE_ENTRIES = 200;
const FETCH_TIMEOUT_MS = 3500;
const radarCache = new Map();

const USER_AGENT = 'CrevoTrendRadar/1.0 (+https://crevo.app)';

const NICHE_SOURCES = [
    {
        key: 'modeling',
        match: /\b(model(s|ing|ling)?|runway|lookbook|editorial model|commercial model|photo model|comp card|digitals|brand ambassador)\b/i,
        subreddits: ['MODELING', 'portraits'],
        youtubeCategoryId: '26', // Howto & Style
        youtubeQuery: '"fashion model" OR "runway model" OR "modeling tips" OR "photoshoot poses" #shorts',
        newsQuery: 'modeling OR "fashion model" OR "agency digitals" TikTok OR Instagram trend',
    },
    {
        key: 'fitness',
        match: /\b(fitness|gym|work ?outs?|personal train|bodybuild|pilates|yoga|run(ning|ner)?|athlete)\b/i,
        subreddits: ['Fitness', 'GymMemes'],
        youtubeCategoryId: '17', // Sports
        youtubeQuery: 'gym POV OR workout tips #shorts',
        newsQuery: 'fitness OR gym OR workout TikTok OR Instagram viral trend',
    },
    {
        key: 'beauty',
        match: /\b(beauty|make ?up|mua|skincare|skin care|glam|cosmetic|lash|nails?|esthetician|fragrance)\b/i,
        subreddits: ['MakeupAddiction', 'SkincareAddiction'],
        youtubeCategoryId: '26', // Howto & Style
        youtubeQuery: 'makeup GRWM OR skincare routine #shorts',
        newsQuery: 'makeup OR skincare OR beauty TikTok OR Instagram viral trend',
    },
    {
        key: 'fashion',
        match: /\b(fashion|outfit|style|stylist|clothing|streetwear|boutique|apparel|sneaker|wardrobe)\b/i,
        subreddits: ['streetwear', 'fashion'],
        youtubeCategoryId: '26', // Howto & Style
        youtubeQuery: 'outfit check OR fashion styling #shorts',
        newsQuery: 'fashion OR outfit OR streetwear TikTok OR Instagram viral trend',
    },
    {
        key: 'food',
        match: /\b(food|recipe|cook|chef|baker|bakery|restaurant|kitchen|meal prep|dessert|cafe|barista)\b/i,
        subreddits: ['Cooking', 'food'],
        youtubeCategoryId: '26', // Howto & Style
        youtubeQuery: 'easy recipe OR cooking #shorts',
        newsQuery: 'food OR recipe TikTok OR Instagram viral trend',
    },
    {
        key: 'music',
        match: /\b(music|musician|singer|rapper|dj|producer|songwriter|band)\b/i,
        subreddits: ['WeAreTheMusicMakers', 'musicmarketing'],
        youtubeCategoryId: '10', // Music
        youtubeQuery: 'studio session OR musician POV #shorts',
        newsQuery: 'music artist OR song TikTok OR Instagram viral trend',
    },
    {
        key: 'business',
        match: /\b(business|entrepreneur|coach|consultant|marketing|agency|freelanc|ecommerce|shop owner|founder|ceo)\b/i,
        subreddits: ['smallbusiness', 'Entrepreneur'],
        youtubeCategoryId: '22', // People & Blogs
        youtubeQuery: 'small business POV OR entrepreneur tips #shorts',
        newsQuery: 'small business OR creator marketing Instagram OR TikTok trend',
    },
    {
        key: 'realestate',
        match: /\b(real estate|realtor|property|listing agent|broker|mortgage)\b/i,
        subreddits: ['realtors', 'RealEstate'],
        youtubeCategoryId: '22', // People & Blogs
        youtubeQuery: 'real estate tour OR realtor POV #shorts',
        newsQuery: 'real estate housing market trend',
    },
    {
        key: 'hair',
        match: /\b(barber|hair ?stylist|salon|haircut|braider|loctician)\b/i,
        subreddits: ['Barber', 'Hair'],
        youtubeCategoryId: '26', // Howto & Style
        youtubeQuery: 'haircut transformation OR barber POV #shorts',
        newsQuery: 'hairstyle OR barber OR haircut TikTok OR Instagram viral trend',
    },
    {
        key: 'gaming',
        match: /\b(gam(er|ing)|stream(er|ing)?|twitch|esports|console|pc build)\b/i,
        subreddits: ['gaming', 'Twitch'],
        youtubeCategoryId: '20', // Gaming
        youtubeQuery: 'gamer POV OR streaming clips #shorts',
        newsQuery: 'gaming OR Twitch viral trend',
    },
    {
        key: 'travel',
        match: /\b(travel|digital nomad|destination|backpack|wanderlust|hotel|resort)\b/i,
        subreddits: ['travel', 'solotravel'],
        youtubeCategoryId: '19', // Travel & Events
        youtubeQuery: 'travel POV OR hidden gem destination #shorts',
        newsQuery: 'travel destination TikTok OR Instagram viral trend',
    },
    {
        key: 'photography',
        match: /\b(photograph|videograph|filmmaker|photoshoot)\b/i,
        subreddits: ['photography', 'portraits'],
        youtubeCategoryId: '26', // Howto & Style
        youtubeQuery: 'photoshoot BTS OR photography tips #shorts',
        newsQuery: 'photography OR photoshoot TikTok OR Instagram trend',
    },
    {
        key: 'tech',
        match: /\b(tech|gadget|apps?|software|developer|coder|programmer|ai tools?)\b/i,
        subreddits: ['technology', 'gadgets'],
        youtubeCategoryId: '28', // Science & Tech
        youtubeQuery: 'tech gadget OR desk setup #shorts',
        newsQuery: 'tech gadget OR app viral trend',
    },
    {
        key: 'pets',
        match: /\b(pet|dog|cat|puppy|kitten|groomer|vet)\b/i,
        subreddits: ['dogs', 'cats'],
        youtubeCategoryId: '15', // Pets & Animals
        youtubeQuery: 'dog POV OR pet funny #shorts',
        newsQuery: 'pet OR dog OR cat TikTok OR Instagram viral trend',
    },
    {
        key: 'auto',
        match: /\b(mechanic|car detail|auto repair|car build|jdm|truck|motorcycle|cars?)\b/i,
        subreddits: ['AutoDetailing', 'cars'],
        youtubeCategoryId: '2', // Autos & Vehicles
        youtubeQuery: 'car detailing OR car guy POV #shorts',
        newsQuery: 'car detailing OR car culture TikTok OR Instagram trend',
    },
];

const GEO_HINTS = [
    { geo: 'NG', match: /\b(nigeria|lagos|abuja|port harcourt|ibadan|kano)\b/i },
    { geo: 'GH', match: /\b(ghana|accra|kumasi)\b/i },
    { geo: 'KE', match: /\b(kenya|nairobi|mombasa)\b/i },
    { geo: 'ZA', match: /\b(south africa|johannesburg|cape town|durban|pretoria)\b/i },
    { geo: 'GB', match: /\b(uk|united kingdom|england|london|manchester|birmingham|glasgow|scotland|wales)\b/i },
    { geo: 'CA', match: /\b(canada|toronto|vancouver|montreal|calgary|ottawa)\b/i },
    { geo: 'AU', match: /\b(australia|sydney|melbourne|brisbane|perth|adelaide)\b/i },
    { geo: 'NZ', match: /\b(new zealand|auckland|wellington)\b/i },
    { geo: 'IN', match: /\b(india|mumbai|delhi|bangalore|bengaluru|hyderabad|chennai)\b/i },
    { geo: 'AE', match: /\b(uae|dubai|abu dhabi|emirates)\b/i },
    { geo: 'FR', match: /\b(france|paris|lyon|marseille)\b/i },
    { geo: 'DE', match: /\b(germany|berlin|munich|hamburg|frankfurt)\b/i },
    { geo: 'ES', match: /\b(spain|madrid|barcelona|valencia)\b/i },
    { geo: 'IT', match: /\b(italy|milan|rome|florence|naples)\b/i },
    { geo: 'NL', match: /\b(netherlands|amsterdam|rotterdam)\b/i },
    { geo: 'BR', match: /\b(brazil|sao paulo|rio de janeiro)\b/i },
    { geo: 'MX', match: /\b(mexico|mexico city|guadalajara|monterrey)\b/i },
    { geo: 'PH', match: /\b(philippines|manila|cebu)\b/i },
    { geo: 'SG', match: /\b(singapore)\b/i },
    { geo: 'JM', match: /\b(jamaica|kingston)\b/i },
    { geo: 'JP', match: /\b(japan|tokyo|osaka)\b/i },
    { geo: 'KR', match: /\b(korea|seoul|busan)\b/i },
    { geo: 'US', match: /\b(usa|united states|new york|nyc|los angeles|miami|atlanta|chicago|houston|dallas|austin|seattle|boston|california|texas|florida)\b/i },
];

const TIMEZONE_GEO_MAP = {
    'Africa/Lagos': 'NG',
    'Africa/Accra': 'GH',
    'Africa/Nairobi': 'KE',
    'Africa/Johannesburg': 'ZA',
    'Europe/London': 'GB',
    'Europe/Paris': 'FR',
    'Europe/Berlin': 'DE',
    'Europe/Madrid': 'ES',
    'Europe/Rome': 'IT',
    'Europe/Amsterdam': 'NL',
    'America/Toronto': 'CA',
    'America/Vancouver': 'CA',
    'Australia/Sydney': 'AU',
    'Australia/Melbourne': 'AU',
    'Pacific/Auckland': 'NZ',
    'Asia/Kolkata': 'IN',
    'Asia/Dubai': 'AE',
    'Asia/Singapore': 'SG',
    'Asia/Manila': 'PH',
    'Asia/Tokyo': 'JP',
    'Asia/Seoul': 'KR',
    'America/Sao_Paulo': 'BR',
    'America/Mexico_City': 'MX',
    'America/Jamaica': 'JM',
};

function resolveGeo(location = '', timezone = '') {
    const loc = String(location || '').trim();
    if (loc) {
        for (const entry of GEO_HINTS) {
            if (entry.match.test(loc)) return entry.geo;
        }
    }
    const tz = String(timezone || '').trim();
    if (tz && TIMEZONE_GEO_MAP[tz]) return TIMEZONE_GEO_MAP[tz];
    if (tz.startsWith('America/')) return 'US';
    if (tz.startsWith('Europe/')) return 'GB';
    if (tz.startsWith('Australia/')) return 'AU';
    return 'US';
}

function resolveNicheSource(niche = '') {
    const text = String(niche || '').trim();
    for (const src of NICHE_SOURCES) {
        if (src.match.test(text)) return src;
    }
    const cleanQuery = text.replace(/[^a-zA-Z0-9\s]/g, ' ').trim().slice(0, 60) || 'content creator';
    return {
        key: cleanQuery.toLowerCase().slice(0, 32),
        subreddits: [],
        searchQuery: cleanQuery,
        youtubeQuery: `${cleanQuery} POV OR tips #shorts`,
        newsQuery: `${cleanQuery} TikTok OR Instagram viral trend`,
    };
}

function decodeXmlEntities(str = '') {
    return String(str)
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#x27;/g, "'")
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

async function fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            ...options,
            signal: controller.signal,
            headers: {
                'User-Agent': USER_AGENT,
                ...(options.headers || {}),
            },
        });
        if (!res.ok) return null;
        return await res.text();
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

const UNIVERSAL_NOISE_RE =
    /\b(died|dead at|death of|killed|murder|shooting|arrested|lawsuit|indicted|charged with|ambulance|obituary|stock price|nasdaq|nyse|earnings|quarterly|longevity risk|patient-specific|what-if scenarios|bioscope|medical trial)\b/i;

const GENERIC_LISTICLE_RE =
    /^(top\s+\d+\s+(tiktok|social media|instagram)\s+trends|\d+\s+major\s+social\s+media\s+trends)/i;

const GAMING_ENTERTAINMENT_NOISE_RE =
    /\b(fortnite|brawl stars|roblox|minecraft|gta\s?6|valorant|call of duty|ps5|xbox|nintendo|solo leveling|anime|manga|avengers|cinematic trailer|official trailer|season \d+ release|episode \d+|codex)\b/i;

function isCleanSignal(text, nicheKey) {
    const t = String(text || '').trim();
    if (!t) return false;
    // Drop non-Latin scripts (e.g. 芒果tv) so English idea prompts stay focused
    const nonLatinCount = (t.match(/[\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0600-\u06FF]/g) || []).length;
    if (nonLatinCount > 2) return false;
    if (UNIVERSAL_NOISE_RE.test(t)) return false;
    if (GENERIC_LISTICLE_RE.test(t)) return false;
    if (nicheKey !== 'gaming' && nicheKey !== 'tech' && GAMING_ENTERTAINMENT_NOISE_RE.test(t)) {
        return false;
    }
    return true;
}

async function fetchGoogleTrendsRss(geo, nicheKey) {
    const xml = await fetchWithTimeout(`https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`);
    if (!xml) return [];
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRegex.exec(xml)) !== null && items.length < 15) {
        const block = m[1];
        const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
        const title = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
        if (title && title.length >= 3 && title.length <= 100 && isCleanSignal(title, nicheKey)) {
            items.push(title);
        }
    }
    return Array.from(new Set(items)).slice(0, 5);
}

async function fetchNicheViralPosts(nicheSource, geo) {
    const query = `(${nicheSource.newsQuery}) (viral OR POV OR trend OR aesthetic OR "everyone is" OR "right now") when:14d`;
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=${encodeURIComponent(geo)}&ceid=${encodeURIComponent(geo)}:en`;
    const xml = await fetchWithTimeout(url);
    if (!xml) return [];
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRegex.exec(xml)) !== null && items.length < 12) {
        const block = m[1];
        const titleMatch = block.match(/<title>([\s\S]*?)<\/title>/i);
        let title = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
        title = title.replace(/\s+-\s+[^-]{2,40}$/, '').trim();
        if (!isCleanSignal(title, nicheSource.key)) continue;
        if (title.length >= 12 && title.length <= 140) {
            items.push(title);
        }
    }
    return Array.from(new Set(items)).slice(0, 5);
}

async function fetchGoogleNewsBuzz(nicheSource, location, geo) {
    const areaBit = String(location || '').trim().split(',')[0]?.trim();
    const query = areaBit
        ? `${nicheSource.newsQuery} ${areaBit} when:30d`
        : `${nicheSource.newsQuery} when:30d`;
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=${encodeURIComponent(geo)}&ceid=${encodeURIComponent(geo)}:en`;
    const xml = await fetchWithTimeout(url);
    if (!xml) return [];
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRegex.exec(xml)) !== null && items.length < 12) {
        const titleMatch = m[1].match(/<title>([\s\S]*?)<\/title>/i);
        let title = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
        // Strip trailing " - Publisher Name"
        title = title.replace(/\s+-\s+[^-]{2,40}$/, '').trim();
        if (!isCleanSignal(title, nicheSource.key)) continue;
        if (title.length >= 12 && title.length <= 140) {
            items.push(title);
        }
    }
    return Array.from(new Set(items)).slice(0, 5);
}

async function fetchYouTubeViralShorts(nicheSource, geo) {
    const apiKey = (process.env.YOUTUBE_API_KEY || '').trim();
    if (!apiKey) return { titles: [], comments: [] };
    const publishedAfter = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
    const params = new URLSearchParams({
        part: 'snippet',
        type: 'video',
        videoDuration: 'short',
        order: 'viewCount',
        maxResults: '6',
        regionCode: geo || 'US',
        relevanceLanguage: 'en',
        safeSearch: 'moderate',
        publishedAfter,
        q: nicheSource.youtubeQuery || `${nicheSource.key} POV #shorts`,
        key: apiKey,
    });
    const raw = await fetchWithTimeout(`https://www.googleapis.com/youtube/v3/search?${params.toString()}`, {
        headers: { Accept: 'application/json' },
    });
    if (!raw) return { titles: [], comments: [] };
    try {
        const parsed = JSON.parse(raw);
        const items = Array.isArray(parsed?.items) ? parsed.items : [];
        const titles = items
            .map((it) => decodeXmlEntities(it?.snippet?.title || ''))
            .map((t) => t.replace(/#shorts\b/gi, '').replace(/\s+/g, ' ').trim())
            .filter((t) => t.length >= 10 && t.length <= 130 && isCleanSignal(t, nicheSource.key));

        // Pull top audience comments from the top 2 viral Shorts (only 1 quota unit each!)
        const videoIds = items
            .map((it) => it?.id?.videoId)
            .filter((id) => typeof id === 'string' && id.length > 0)
            .slice(0, 2);

        const commentTexts = [];
        if (videoIds.length > 0) {
            const commentResponses = await Promise.all(
                videoIds.map((videoId) => {
                    const cp = new URLSearchParams({
                        part: 'snippet',
                        videoId,
                        order: 'relevance',
                        maxResults: '4',
                        textFormat: 'plainText',
                        key: apiKey,
                    });
                    return fetchWithTimeout(`https://www.googleapis.com/youtube/v3/commentThreads?${cp.toString()}`, {
                        headers: { Accept: 'application/json' },
                    });
                })
            );
            for (const cRaw of commentResponses) {
                if (!cRaw) continue;
                try {
                    const cParsed = JSON.parse(cRaw);
                    const cItems = Array.isArray(cParsed?.items) ? cParsed.items : [];
                    for (const ci of cItems) {
                        const txt = String(ci?.snippet?.topLevelComment?.snippet?.textDisplay || '')
                            .replace(/\s+/g, ' ')
                            .trim();
                        if (txt.length >= 15 && txt.length <= 140 && !/https?:\/\//i.test(txt) && isCleanSignal(txt, nicheSource.key)) {
                            commentTexts.push(txt);
                        }
                    }
                } catch {
                    // ignore malformed comment JSON
                }
            }
        }

        return {
            titles: Array.from(new Set(titles)).slice(0, 5),
            comments: Array.from(new Set(commentTexts)).slice(0, 5),
        };
    } catch {
        return { titles: [], comments: [] };
    }
}

async function fetchYouTubeCountryTrending(geo, nicheSource) {
    const apiKey = (process.env.YOUTUBE_API_KEY || '').trim();
    if (!apiKey) return [];
    const params = new URLSearchParams({
        part: 'snippet',
        chart: 'mostPopular',
        regionCode: geo || 'US',
        maxResults: '8',
        key: apiKey,
    });
    if (nicheSource?.youtubeCategoryId) {
        params.set('videoCategoryId', nicheSource.youtubeCategoryId);
    }
    const raw = await fetchWithTimeout(`https://www.googleapis.com/youtube/v3/videos?${params.toString()}`, {
        headers: { Accept: 'application/json' },
    });
    if (!raw) return [];
    try {
        const parsed = JSON.parse(raw);
        const items = Array.isArray(parsed?.items) ? parsed.items : [];
        const titles = items
            .map((it) => decodeXmlEntities(it?.snippet?.title || ''))
            .filter((t) => t.length >= 8 && t.length <= 120 && isCleanSignal(t, nicheSource?.key || ''));
        return Array.from(new Set(titles)).slice(0, 5);
    } catch {
        return [];
    }
}

async function fetchPinterestAesthetics(nicheSource, geo) {
    const nicheLabel = nicheSource.key === 'modeling'
        ? '"model poses" OR "editorial photoshoot" OR "off duty model"'
        : `"${nicheSource.key}"`;
    const query = `Pinterest (${nicheLabel}) (aesthetic OR poses OR outfit OR lookbook OR trend OR vibe) when:30d`;
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=${encodeURIComponent(geo)}&ceid=${encodeURIComponent(geo)}:en`;
    const xml = await fetchWithTimeout(url);
    if (!xml) return [];
    const items = [];
    const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = itemRegex.exec(xml)) !== null && items.length < 8) {
        const titleMatch = m[1].match(/<title>([\s\S]*?)<\/title>/i);
        let title = titleMatch ? decodeXmlEntities(titleMatch[1]) : '';
        title = title.replace(/\s+-\s+[^-]{2,40}$/, '').trim();
        if (!isCleanSignal(title, nicheSource.key) || /\b(stock|earnings|shares)\b/i.test(title)) continue;
        if (title.length >= 12 && title.length <= 140) {
            items.push(title);
        }
    }
    return Array.from(new Set(items)).slice(0, 4);
}

export async function resolvePinterestPinImage(rawUrl) {
    let parsed;
    try {
        parsed = new URL(String(rawUrl || '').trim());
    } catch {
        throw new Error('Please paste a valid Pinterest link (pinterest.com/pin/... or pin.it/...).');
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Only http/https Pinterest links are supported.');
    }
    const host = parsed.hostname.toLowerCase();
    const isAllowedHost =
        host === 'pin.it' ||
        host === 'i.pinimg.com' ||
        /(^|\.)pinterest\.[a-z.]{2,6}$/i.test(host);
    if (!isAllowedHost) {
        throw new Error('Please paste a Pinterest link (pinterest.com/pin/... or pin.it/...).');
    }

    const fetchImageBuffer = async (imgUrl) => {
        const imgParsed = new URL(imgUrl);
        if (!/(^|\.)pinimg\.com$/i.test(imgParsed.hostname) && !/(^|\.)pinterest\.[a-z.]{2,6}$/i.test(imgParsed.hostname)) {
            throw new Error('Could not verify Pinterest image host.');
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
            const resp = await fetch(imgUrl, {
                signal: controller.signal,
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
            });
            if (!resp.ok) throw new Error('Could not download the Pinterest image.');
            const contentType = (resp.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
            if (!contentType.startsWith('image/')) {
                throw new Error('That link did not point to an image.');
            }
            const buf = Buffer.from(await resp.arrayBuffer());
            if (buf.length > 6 * 1024 * 1024) {
                throw new Error('Pinterest image is too large (max 6MB).');
            }
            const base64 = buf.toString('base64');
            return { base64, mimeType: contentType, dataUrl: `data:${contentType};base64,${base64}` };
        } finally {
            clearTimeout(timer);
        }
    };

    if (host === 'i.pinimg.com') {
        const img = await fetchImageBuffer(parsed.toString());
        return { ...img, title: 'Pinterest Reference' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let html = '';
    try {
        const resp = await fetch(parsed.toString(), {
            redirect: 'follow',
            signal: controller.signal,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
                Accept: 'text/html,application/xhtml+xml',
            },
        });
        if (!resp.ok) throw new Error('Could not open that Pinterest link. Make sure the Pin is public.');
        html = await resp.text();
    } finally {
        clearTimeout(timer);
    }

    const ogImgMatch =
        html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
        html.match(/https:\/\/i\.pinimg\.com\/(?:originals|736x|564x)\/[a-zA-Z0-9/_-]+\.(?:jpg|jpeg|png|webp)/i);

    const imgUrl = ogImgMatch ? (ogImgMatch[1] || ogImgMatch[0]) : '';
    if (!imgUrl) {
        throw new Error('Could not find an image on that Pinterest Pin. Try copying the Pin link or saving & uploading the image.');
    }

    const ogTitleMatch =
        html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) ||
        html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    const title = ogTitleMatch ? decodeXmlEntities(ogTitleMatch[1]).slice(0, 120) : 'Pinterest Reference';

    // Prefer higher-res 736x/originals if Pinterest served a smaller thumbnail
    const upgradedUrl = imgUrl.replace(/\/236x\//, '/736x/');
    const img = await fetchImageBuffer(upgradedUrl).catch(() => fetchImageBuffer(imgUrl));
    return { ...img, title };
}

export async function getLiveTrendRadar({ niche = '', location = '', timezone = '' } = {}) {
    const geo = resolveGeo(location, timezone);
    const nicheSource = resolveNicheSource(niche);
    const areaSlug = String(location || '').trim().toLowerCase().slice(0, 40);
    const cacheKey = `${nicheSource.key}|${geo}|${areaSlug}`;

    const cached = radarCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
        return cached.data;
    }

    const [localTrends, nicheDiscussions, viralBuzz, ytShorts, youtubeTrending, pinterestAesthetics] = await Promise.all([
        fetchGoogleTrendsRss(geo, nicheSource.key),
        fetchNicheViralPosts(nicheSource, geo),
        fetchGoogleNewsBuzz(nicheSource, location, geo),
        fetchYouTubeViralShorts(nicheSource, geo),
        fetchYouTubeCountryTrending(geo, nicheSource),
        fetchPinterestAesthetics(nicheSource, geo),
    ]);

    const data = {
        geo,
        niche: nicheSource.key,
        youtubeViral: ytShorts.titles,
        youtubeComments: ytShorts.comments,
        youtubeTrending,
        pinterestAesthetics,
        nicheDiscussions,
        viralBuzz,
        localTrends,
        fetchedAt: new Date().toISOString(),
    };

    if (radarCache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = radarCache.keys().next().value;
        if (oldestKey) radarCache.delete(oldestKey);
    }
    radarCache.set(cacheKey, { ts: Date.now(), data });
    return data;
}

// Local time, season, area, and live trend radar helper for social post idea generation.
// Combines the user's saved Brand Kit location with current date/season and free
// live niche/area trend signals so ideas feel timely and close to the creator.

import { apiRequest } from './api';

const SOUTHERN_HEMISPHERE_PREFIXES = [
    'Australia/',
    'Pacific/Auckland',
    'Pacific/Fiji',
    'America/Argentina',
    'America/Sao_Paulo',
    'America/Santiago',
    'America/Montevideo',
    'America/Lima',
    'America/Asuncion',
    'Africa/Johannesburg',
    'Africa/Harare',
    'Africa/Maputo',
    'Africa/Windhoek',
    'Africa/Gaborone',
    'Africa/Lusaka',
];

const SOUTHERN_LOCATION_HINTS =
    /\b(australia|sydney|melbourne|brisbane|perth|adelaide|new zealand|auckland|wellington|south africa|johannesburg|cape town|durban|pretoria|brazil|sao paulo|rio de janeiro|argentina|buenos aires|chile|santiago|peru|lima|uruguay|zimbabwe|botswana|namibia|zambia)\b/i;

const TROPICAL_LOCATION_HINTS =
    /\b(nigeria|lagos|abuja|ghana|accra|kenya|nairobi|mombasa|uganda|kampala|tanzania|dar es salaam|rwanda|kigali|ethiopia|addis ababa|cameroon|senegal|dakar|ivory coast|abidjan|singapore|malaysia|kuala lumpur|thailand|bangkok|indonesia|jakarta|bali|philippines|manila|vietnam|dubai|uae|qatar|doha|jamaica|kingston|trinidad|barbados|miami|hawaii|honolulu|puerto rico|colombia|bogota|medellin|panama|costa rica|india|mumbai|bangalore|chennai)\b/i;

function inferAreaFromTimeZone(tz: string): string {
    if (!tz || !tz.includes('/')) return '';
    const parts = tz.split('/');
    const city = parts[parts.length - 1]?.replace(/_/g, ' ').trim();
    const region = parts[0]?.replace(/_/g, ' ').trim();
    if (!city || city.toLowerCase() === 'utc' || city.toLowerCase() === 'gmt') return '';
    return region ? `${city} (${region})` : city;
}

function getSeason(date: Date, location: string, tz: string): string {
    const loc = location.trim();
    if (loc && TROPICAL_LOCATION_HINTS.test(loc)) {
        return 'warm / tropical climate (do not assume snow or winter coats)';
    }
    const isSouthern =
        (loc && SOUTHERN_LOCATION_HINTS.test(loc)) ||
        SOUTHERN_HEMISPHERE_PREFIXES.some((prefix) => tz.startsWith(prefix));
    const m = date.getMonth(); // 0-11
    if (isSouthern) {
        if (m === 11 || m <= 1) return 'Summer';
        if (m >= 2 && m <= 4) return 'Autumn';
        if (m >= 5 && m <= 7) return 'Winter';
        return 'Spring';
    }
    if (m === 11 || m <= 1) return 'Winter';
    if (m >= 2 && m <= 4) return 'Spring';
    if (m >= 5 && m <= 7) return 'Summer';
    return 'Autumn';
}

export interface LocalTrendContext {
    dateLabel: string;
    weekday: string;
    monthYear: string;
    season: string;
    area: string;
    areaIsExplicit: boolean;
    promptBlock: string;
}

export function buildLocalTrendContext(savedLocation?: string | null, now = new Date()): LocalTrendContext {
    const weekday = now.toLocaleDateString('en-US', { weekday: 'long' });
    const monthYear = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const dateLabel = now.toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
        year: 'numeric',
    });

    let tz = '';
    try {
        tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
        tz = '';
    }

    const explicitLocation = typeof savedLocation === 'string' ? savedLocation.trim() : '';
    const inferredArea = explicitLocation || inferAreaFromTimeZone(tz);
    const season = getSeason(now, explicitLocation, tz);

    const areaLine = explicitLocation
        ? `- Creator's Area / City: ${explicitLocation} (ground settings, weather, wardrobe, street vibe, and cultural timing naturally in this area — without forcing tourist clichés)`
        : inferredArea
          ? `- Approximate Region (from device timezone): ${inferredArea} (keep weather, wardrobe, and everyday settings plausible for this region without naming fake landmarks)`
          : '- Area: Not specified (keep settings natural and universally relatable)';

    const promptBlock = `CURRENT TIMING, AREA & SOCIAL TRENDS:
- Today's Date: ${dateLabel} (${monthYear} · Season: ${season})
${areaLine}
- Trend Alignment: Anchor the idea in what is ACTUALLY getting saves, shares, and comments on Instagram & TikTok right now in ${monthYear} — raw candid camera-roll energy, clean natural-light portraits/digitals, relatable niche POVs, honest shoot-day / behind-the-scenes frames, and timely ${season.toLowerCase()} / ${monthYear} moments. Avoid dated 2018-style motivational quote cards or stiff stock photography.`;

    return {
        dateLabel,
        weekday,
        monthYear,
        season,
        area: inferredArea,
        areaIsExplicit: Boolean(explicitLocation),
        promptBlock,
    };
}

export interface LiveTrendRadar {
    geo: string;
    niche: string;
    youtubeViral?: string[];
    youtubeComments?: string[];
    youtubeTrending?: string[];
    pinterestAesthetics?: string[];
    nicheDiscussions: string[];
    viralBuzz: string[];
    localTrends: string[];
    fetchedAt: string;
}

const CLIENT_RADAR_TTL_MS = 30 * 60 * 1000;
const clientRadarCache = new Map<string, { ts: number; radar: LiveTrendRadar | null }>();

export async function fetchLiveTrendRadar(
    niche?: string | null,
    location?: string | null
): Promise<LiveTrendRadar | null> {
    const cleanNiche = (niche || '').trim().slice(0, 200);
    const cleanLoc = (location || '').trim().slice(0, 80);
    const key = `${cleanNiche.toLowerCase()}|${cleanLoc.toLowerCase()}`;
    const hit = clientRadarCache.get(key);
    if (hit && Date.now() - hit.ts < CLIENT_RADAR_TTL_MS) {
        return hit.radar;
    }

    let timezone = '';
    try {
        timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch {
        timezone = '';
    }

    try {
        const req = apiRequest<{ radar?: LiveTrendRadar }>('/api/trends/radar', {
            method: 'POST',
            body: JSON.stringify({ niche: cleanNiche, location: cleanLoc, timezone }),
        });
        const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3200));
        const res = await Promise.race([req, timeout]);
        const radar = res && 'radar' in res && res.radar ? res.radar : null;
        clientRadarCache.set(key, { ts: Date.now(), radar });
        return radar;
    } catch {
        return null;
    }
}

export function formatTrendRadarBlock(radar: LiveTrendRadar | null): string {
    if (!radar) return '';
    const lines: string[] = [];
    if (Array.isArray(radar.youtubeViral) && radar.youtubeViral.length > 0) {
        lines.push(
            `- Real high-view YouTube Shorts / viral POV hooks in this niche & region (${radar.geo}) from the last 14 days: ${radar.youtubeViral
                .slice(0, 5)
                .map((s) => `"${s}"`)
                .join(' | ')}`
        );
    }
    if (Array.isArray(radar.youtubeComments) && radar.youtubeComments.length > 0) {
        lines.push(
            `- Real audience comments & reactions on those viral niche Shorts: ${radar.youtubeComments
                .slice(0, 4)
                .map((s) => `"${s}"`)
                .join(' | ')}`
        );
    }
    if (Array.isArray(radar.youtubeTrending) && radar.youtubeTrending.length > 0) {
        lines.push(
            `- Currently trending on YouTube in their country (${radar.geo}): ${radar.youtubeTrending
                .slice(0, 4)
                .map((s) => `"${s}"`)
                .join(' | ')}`
        );
    }
    if (Array.isArray(radar.pinterestAesthetics) && radar.pinterestAesthetics.length > 0) {
        lines.push(
            `- Trending Pinterest visual aesthetics, poses & looks right now: ${radar.pinterestAesthetics
                .slice(0, 4)
                .map((s) => `"${s}"`)
                .join(' | ')}`
        );
    }
    if (Array.isArray(radar.nicheDiscussions) && radar.nicheDiscussions.length > 0) {
        lines.push(
            `- Real posts & discussions people in this niche are sharing this week: ${radar.nicheDiscussions
                .slice(0, 5)
                .map((s) => `"${s}"`)
                .join(' | ')}`
        );
    }
    if (Array.isArray(radar.viralBuzz) && radar.viralBuzz.length > 0) {
        lines.push(
            `- Current social buzz in this niche: ${radar.viralBuzz
                .slice(0, 4)
                .map((s) => `"${s}"`)
                .join(' | ')}`
        );
    }
    if (Array.isArray(radar.localTrends) && radar.localTrends.length > 0) {
        lines.push(
            `- Trending right now in their area (${radar.geo}): ${radar.localTrends.slice(0, 5).join(', ')}`
        );
    }
    if (lines.length === 0) return '';

    return `\nLIVE TREND RADAR — real signals from what people are posting and talking about right now:
${lines.join('\n')}

CREATOR FIT-CHECK (CRITICAL):
- First check which (if any) of these live discussions, viral POVs, or local trends genuinely fits THIS specific creator's real life, personality, and profession.
- SKIP anything off-role, political, tragic, celebrity gossip, or forced — never shoehorn a random headline into a post.
- If ONE live niche discussion or viral POV naturally fits this creator, adapt its relatable angle into an authentic personal post they would genuinely publish today (in their own voice, never reading like a news article). If none fit cleanly, ignore them and write a real, grounded post from their everyday life in this niche.`;
}

import React, { FC, useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { apiRequest } from '../../lib/api';
import { isNativeApp } from '../../lib/capacitor';
import { addNotificationTapHandler, cancelDailyAppReminders, scheduleDailyAppReminders } from '../../lib/appNotifications';
import { useAuth } from '../../contexts/AuthContext';
import { fetchLibrary, getAuthedLibraryFileUrl, LibraryItem } from '../../services/libraryService';
import { benchmarkPromptBlock } from './marketBenchmarks';
import { resolveVerticalPack, VerticalPack } from './verticalPacks';

interface TodayIdea {
    title: string;
    topic: string;
    headline: string;
    postTypeId: string;
    format?: string;
}

interface BrandContext {
    channel: string;
    niche: string;
    profiles: string;
    mode: 'creator' | 'business';
    vertical: VerticalPack;
    products: Array<{ name: string; price: string; description: string }>;
}

const POST_TYPE_IDS = ['lifestyle', 'editorial', 'fitness', 'tip', 'quote', 'promo'];

const WINNING_FORMATS: Array<{ label: string; short: string; directive: string }> = [
    {
        label: 'POV: only we get it',
        short: 'POV',
        directive:
            'TEXT-LED. A hyper-relatable "POV: ..." moment that only people inside this niche truly understand. The photo is the punchline; the on-image caption carries the recognition ("this is literally me") and drives shares.',
    },
    {
        label: 'Before / after proof',
        short: 'Before/after',
        directive:
            'PHOTO-FIRST. Honest, specific progress with a real timeframe or number. The visible gap tells the story — no on-image text needed. Never invent achievements or results.',
    },
    {
        label: 'Unpopular truth',
        short: 'Hot take',
        directive:
            'TEXT-LED. A bold, defensible contrarian take about this niche that makes people stop and either argue or nod hard. A short on-image hook states the take; the photo is the confident, candid moment it lives in.',
    },
    {
        label: 'Behind the curtain',
        short: 'BTS',
        directive:
            'PHOTO-FIRST. The real prep, tools and unglamorous mechanics behind the work — not the polished result. Curiosity does the work; no on-image text.',
    },
    {
        label: 'Mistake callout',
        short: 'Mistakes',
        directive:
            'TEXT-LED. Call out the single most common mistake people in this niche make and show the fix. The on-image hook creates instant self-recognition ("wait, that\'s me"), which drives saves and comments.',
    },
    {
        label: 'Photo dump moment',
        short: 'Photo dump',
        directive:
            'PHOTO-FIRST. A candid, imperfect in-between frame from a real day or session — the kind people post as a camera-roll highlight. No text, no polish; personality over perfection.',
    },
    {
        label: 'Myth vs reality',
        short: 'Myth-buster',
        directive:
            'TEXT-LED. Take a belief almost everyone in this niche repeats and flip it with visible evidence or a small demonstration. The on-image text states the myth and the truth; comments do the rest.',
    },
    {
        label: 'Day in the life',
        short: 'Day-in-life',
        directive:
            'PHOTO-FIRST. One specific, candid slice-of-day moment tied to this niche — ordinary, real, quietly aspirational. No on-image text.',
    },
    {
        label: 'Micro-tip lesson',
        short: 'Micro-tip',
        directive:
            'TEXT-LED. Teach ONE concrete, actionable tip in a single frame — a setup, position, habit or technique the image itself makes obvious. The on-image line states the tip; people save it for later.',
    },
    {
        label: 'Ask your audience',
        short: 'Ask audience',
        directive:
            'TEXT-LED. A real engagement post: a genuine question on the image that this niche actually debates ("Am I the only one who...?"). The photo sets the scene; the question fills the comments.',
    },
    {
        label: 'Stop doing this',
        short: 'Stop doing',
        directive:
            'TEXT-LED. A pattern-interrupt warning about the habit quietly costing people results, plus what to do instead. Direct, specific on-image hook — no vague advice.',
    },
    {
        label: 'Challenge result',
        short: 'Challenge',
        directive:
            'TEXT-LED. A simple self-experiment with an honest day-count and outcome ("I tried X for 7 days — here is what changed"). The on-image text states the challenge and result; keep them plausible.',
    },
];

const BRAND_FORMATS: Array<{ label: string; short: string; directive: string }> = [
    {
        label: 'Product hero',
        short: 'Product',
        directive:
            'PHOTO-FIRST. A clean, close hero shot of the actual product or service in real use — the item and its detail fill the frame like a brand catalogue post. No person required, no on-image text.',
    },
    {
        label: 'Announcement poster',
        short: 'Announce',
        directive:
            'TEXT-LED. A bold poster-style announcement the business would publish (new product, opening hours, restock, new location). The headline is the news itself; the image is a clean, composed background or the product.',
    },
    {
        label: 'Offer / promo',
        short: 'Offer',
        directive:
            'TEXT-LED. One specific, honest deal or bundle with the actual numbers on the image ("20% off this week", "Buy 2 get 1"). Bold price clarity, product visible; never vague "big sale" copy.',
    },
    {
        label: 'Social proof',
        short: 'Proof',
        directive:
            'TEXT-LED. A real customer quote, review or before/after result as the on-image headline. Show the product in real use; never invent statistics or reviews — keep any numbers plausible.',
    },
    {
        label: 'How it works',
        short: 'How-to',
        directive:
            'TEXT-LED. One clear benefit or step explained simply on the image — what the product does and why it helps. Educational, useful brand content that earns saves.',
    },
    {
        label: 'Launch teaser',
        short: 'Teaser',
        directive:
            'PHOTO-FIRST. A deliberate teaser frame — part of the product or the team preparing it — that makes people want the announcement. Curiosity visual; no on-image text.',
    },
    {
        label: 'Team / behind the scenes',
        short: 'Team',
        directive:
            'PHOTO-FIRST. Real people running the business — hands at work, staff preparing an order — human proof the business is real. Candid, not stocky; no on-image text.',
    },
];

const readStoredJson = <T,>(key: string): T | null => {
    try {
        const raw = localStorage.getItem(key);
        return raw ? (JSON.parse(raw) as T) : null;
    } catch {
        return null;
    }
};

const storeJson = (key: string, value: unknown) => {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // ignore storage errors
    }
};

const ideaPrompt = (ctx: BrandContext, weekday: string, angle: { label: string; directive: string }, avoidTitles: string[]) => `You are the creative director behind the most original ${ctx.mode === 'business' ? 'brand' : 'creator'} accounts in the world — the kind people screenshot and steal ideas from. Create ONE scroll-stopping post CONCEPT for today (${weekday}) — a real post type ${ctx.mode === 'business' ? 'businesses' : 'creators'} in this niche actually publish on Instagram and TikTok, executed with an idea no generic template app would ever produce.

${ctx.mode === 'business' ? 'Business' : 'Creator'} context:
- Name / Brand: ${ctx.channel || (ctx.mode === 'business' ? '(small business)' : '(personal creator)')}
- Profile(s): ${ctx.profiles || '(none)'}
- ${ctx.mode === 'business' ? 'What it sells / who for' : 'Niche / About'}: ${ctx.niche || (ctx.mode === 'business' ? '(products, offers & customer announcements)' : '(personal lifestyle, everyday moments & creator growth)')}

SECTOR PLAYBOOK — ${ctx.vertical.label}: ${ctx.mode === 'business' ? ctx.vertical.business : ctx.vertical.creator}
${ctx.mode === 'business' && ctx.products.length > 0 ? `PRODUCTS ON SALE — every idea must feature exactly ONE, named exactly as listed:\n${ctx.products.map((p) => `- ${p.name}${p.price ? ` (${p.price})` : ''}${p.description ? `: ${p.description}` : ''}`).join('\n')}\nThe chosen product's exact name MUST appear in the "topic" as an object physically present in the scene. Mention the price only where it feels natural (offers, announcements) — never as a parenthetical label next to the name.` : ''}

TODAY'S WINNING FORMAT — ${angle.label}:
${angle.directive}

${benchmarkPromptBlock(ctx.mode, getTodayKey())}

RULES:
${ctx.mode === 'business' ? `- This account belongs to a BUSINESS posting for its customers — every idea must promote its product, service, shop or expertise. Never use personal-creator formats (POV, photo dump, day in the life, hot takes about the owner's mood).
- It must be a real post this business would publish this week — not an ad-agency campaign, not a stock product mockup, not a motivational poster.
- "topic": 1-2 vivid sentences a photographer could shoot today. It MUST name: the product or service in focus, the exact setting and surface, time of day and lighting, one specific prop or styling detail, the camera angle/lens feel, and whether a person is present (hands, staff, customer) or the product stands alone. No vague moods.
- "headline": the text that will appear ON the image. Formats marked TEXT-LED (announcement, offer, social proof, how it works, launch teaser) MUST return a short concrete line of 3-10 words with the actual news, offer or benefit. Formats marked PHOTO-FIRST (product hero, teaser frame, team / behind the scenes) MUST return "" — most real brand photos carry no text on the image.
- "postTypeId": the vibe that genuinely fits THIS idea — use 'promo' for offers and announcements, 'quote' for social proof and how-it-works, 'lifestyle'/'editorial' for photo-first shots.
- When PRODUCTS ON SALE is listed, feature exactly one of those products by its real name and listed price — never invent products, prices, discounts, reviews or awards. Without a product list, keep any prices plausible and generic.
- BANNED clichés: "golden hour", "grind"/"hustle", "blessed", "living my best life", stock-photo handshakes, arms-crossed team lineups, generic motivational posters.` : `- Tailor it 100% to this creator's niche. Never default to coffee shops unless coffee is in their niche.
- This is a winning CONCEPT, not just a pretty photo: there must be a hook that stops the thumb and a payoff worth a save, a comment or a share. The photo serves the concept.
- The idea must feel like it comes from THIS person's real, current life — not an ad, not a stock concept, not a motivational poster.
- "topic": 1-2 vivid sentences that a photographer could shoot today. It MUST name: the exact location or setting, time of day, what the person is doing, one specific wardrobe or prop detail, the camera angle/lens feel, and the emotion on their face. No vague moods.
- "headline": the text that will appear ON the image. Formats marked TEXT-LED (POV, hot take, mistake callout, myth-buster, micro-tip, ask your audience, stop doing this, challenge result) MUST return a short quotable hook of 3-10 words; POV must start with "POV:". Formats marked PHOTO-FIRST (before/after, behind the curtain, photo dump, day in the life) MUST return "" — like most real feed posts, they carry no text on the image.
- "postTypeId": the vibe that genuinely fits THIS idea — vary it across ideas instead of always choosing lifestyle.
- Cover a specific, fresh situation today: a different season of their life, project or moment than the obvious cliché of this niche.
- BANNED clichés: "golden hour", "grind"/"hustle" poses, "blessed", "living my best life", "main character energy", arms-crossed power stance, generic standing-and-smiling-at-camera.`}
- "title": a 4-7 word card title that carries the hook — not a label like "Today's idea" and not a plain photo caption.
- "format": exactly "${angle.label}".
- NEVER mention "Crevo" or "AI".
${avoidTitles.length > 0 ? `- Do NOT reuse or paraphrase any of these previously shown ideas: ${avoidTitles.map((t) => `"${t}"`).join(', ')}.` : ''}

Return STRICT JSON only (no markdown fences):
{"title":"...","topic":"...","headline":"...","format":"${angle.label}","postTypeId":"lifestyle"}`;

const feedPrompt = (
    ctx: BrandContext,
    weekday: string,
    angles: Array<{ label: string; directive: string }>,
    avoidTitles: string[]
) => `You are the creative director behind the most original ${ctx.mode === 'business' ? 'brand' : 'creator'} accounts in the world — the kind people screenshot and steal ideas from. Give this ${ctx.mode === 'business' ? 'business' : 'creator'} THREE different post CONCEPTS for today (${weekday}) — a mini content plan built from post types ${ctx.mode === 'business' ? 'real businesses' : 'real creators'} actually publish, each executed with an idea no generic template app would produce.

${ctx.mode === 'business' ? 'Business' : 'Creator'} context:
- Name / Brand: ${ctx.channel || (ctx.mode === 'business' ? '(small business)' : '(personal creator)')}
- Profile(s): ${ctx.profiles || '(none)'}
- ${ctx.mode === 'business' ? 'What it sells / who for' : 'Niche / About'}: ${ctx.niche || (ctx.mode === 'business' ? '(products, offers & customer announcements)' : '(personal lifestyle, everyday moments & creator growth)')}

SECTOR PLAYBOOK — ${ctx.vertical.label}: ${ctx.mode === 'business' ? ctx.vertical.business : ctx.vertical.creator}
${ctx.mode === 'business' && ctx.products.length > 0 ? `PRODUCTS ON SALE — each idea must feature exactly ONE, named exactly as listed; the three ideas should feature different products when possible:\n${ctx.products.map((p) => `- ${p.name}${p.price ? ` (${p.price})` : ''}${p.description ? `: ${p.description}` : ''}`).join('\n')}\nEach chosen product's exact name MUST appear in that idea's "topic" as an object physically present in the scene. Mention the price only where it feels natural (offers, announcements) — never as a parenthetical label next to the name.` : ''}

Use these three real post formats, one each, in this order:
1. ${angles[0].label}: ${angles[0].directive}
2. ${angles[1].label}: ${angles[1].directive}
3. ${angles[2].label}: ${angles[2].directive}

${benchmarkPromptBlock(ctx.mode, getTodayKey())}

RULES:
${ctx.mode === 'business' ? `- This account belongs to a BUSINESS posting for its customers — every idea must promote its product, service, shop or expertise. Never use personal-creator formats (POV, photo dump, day in the life).
- Each idea is a winning CONCEPT: a hook that stops the thumb and a payoff worth a save, a comment or a share.
- Make the three genuinely unique: different format mechanics, different product angles, different settings, different hooks. No two may feel like variations of the same photo or the same offer.
- Mix like a real feed: at least one of the three must be PHOTO-FIRST (empty headline) and at least one TEXT-LED.
- "topic": 1-2 vivid sentences a photographer could shoot today. It MUST name: the product or service in focus, the exact setting and surface, time of day and lighting, one specific prop or styling detail, the camera angle/lens feel, and whether a person is present or the product stands alone. No vague moods.
- "headline": the text that will appear ON the image. Formats marked TEXT-LED (announcement, offer, social proof, how it works, launch teaser) MUST return a short concrete line of 3-10 words with the actual news, offer or benefit. Formats marked PHOTO-FIRST (product hero, teaser frame, team / behind the scenes) MUST return "" — most real brand photos carry no text on the image.
- "postTypeId": one of ${POST_TYPE_IDS.join(', ')} — use 'promo' for offers/announcements, 'quote' for social proof/how-to, 'lifestyle'/'editorial' for photo-first shots.
- When PRODUCTS ON SALE is listed, feature exactly one of those products by its real name and listed price — never invent products, prices, discounts, reviews or awards. Without a product list, keep any prices plausible and generic.
- BANNED clichés: "golden hour", "grind"/"hustle", "blessed", stock-photo handshakes, arms-crossed team lineups, generic motivational posters.` : `- Tailor every idea 100% to this creator's niche. Never default to coffee shops unless coffee is in their niche.
- Each idea is a winning CONCEPT, not just a pretty photo: a hook that stops the thumb and a payoff worth a save, a comment or a share.
- Each idea must feel like it comes from THIS person's real, current life — not an ad, not a stock concept, not a motivational poster.
- Make the three genuinely unique: different format mechanics, different moments of the day, different settings, different hooks. No two may feel like variations of the same photo or the same advice.
- Mix like a real feed: at least one of the three must be PHOTO-FIRST (empty headline) and at least one TEXT-LED — that is how real creators post day to day.
- "topic": 1-2 vivid sentences that a photographer could shoot today. It MUST name: the exact location or setting, time of day, what the person is doing, one specific wardrobe or prop detail, the camera angle/lens feel, and the emotion on their face. No vague moods.
- "headline": the text that will appear ON the image. Formats marked TEXT-LED (POV, hot take, mistake callout, myth-buster, micro-tip, ask your audience, stop doing this, challenge result) MUST return a short quotable hook of 3-10 words; POV must start with "POV:". Formats marked PHOTO-FIRST (before/after, behind the curtain, photo dump, day in the life) MUST return "" — like most real feed posts, they carry no text on the image.
- "postTypeId": one of ${POST_TYPE_IDS.join(', ')} — vary it across the three ideas.
- Cover specific, fresh situations: different seasons of their life, projects or moments rather than the obvious cliché of this niche.
- BANNED clichés: "golden hour", "grind"/"hustle" poses, "blessed", "living my best life", "main character energy", arms-crossed power stance, generic standing-and-smiling-at-camera.`}
- "title": a 4-7 word card title that carries the hook — not a label like "Idea 1" and not a plain photo caption.
- "format": the exact winning-format label for that idea.
- NEVER mention "Crevo" or "AI".
${avoidTitles.length > 0 ? `- Do NOT reuse or paraphrase any of these previously shown ideas: ${avoidTitles.map((t) => `"${t}"`).join(', ')}.` : ''}

Return STRICT JSON array only (no markdown fences), exactly 3 objects:
[{"title":"...","topic":"...","headline":"...","format":"${angles[0].label}","postTypeId":"lifestyle"},{"title":"...","topic":"...","headline":"...","format":"${angles[1].label}","postTypeId":"editorial"},{"title":"...","topic":"...","headline":"...","format":"${angles[2].label}","postTypeId":"tip"}]`;

const pad = (n: number) => String(n).padStart(2, '0');

const dayKeyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const getTodayKey = () => dayKeyOf(new Date());

const getYesterdayKey = () => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return dayKeyOf(d);
};

const extractText = (res: any): string => {
    const parts = res?.candidates?.[0]?.content?.parts;
    if (Array.isArray(parts)) {
        return parts.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('\n').trim();
    }
    return typeof res?.text === 'string' ? res.text.trim() : '';
};

const readJson = <T,>(raw: string, pattern: RegExp): T => {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
    const match = cleaned.match(pattern);
    return JSON.parse((match ? match[0] : cleaned).replace(/\\([^"\\/bfnrtu])/g, '$1'));
};

interface StreakState {
    count: number;
    postedToday: boolean;
    days: string[];
}

const readLocalStreak = (userId: string): StreakState => {
    try {
        const raw = localStorage.getItem(`crevo.shell.streak.${userId}`);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.count === 'number') {
                const days = Array.isArray(parsed.days) ? parsed.days.filter((d: unknown) => typeof d === 'string') : [];
                return { count: parsed.count, postedToday: days.includes(getTodayKey()), days: days.slice(-14) };
            }
        }
    } catch {
        // ignore storage errors
    }
    return { count: 0, postedToday: false, days: [] };
};

const recordLocalPostDay = (userId: string): StreakState => {
    const today = getTodayKey();
    const prev = readLocalStreak(userId);
    const days = Array.from(new Set([...prev.days, today])).slice(-14);
    let count = prev.count;
    if (!prev.days.includes(today)) {
        count = prev.days.includes(getYesterdayKey()) ? prev.count + 1 : 1;
    }
    if (count < 1) count = 1;
    try {
        localStorage.setItem(`crevo.shell.streak.${userId}`, JSON.stringify({ count, last: today, days }));
    } catch {
        // ignore storage errors
    }
    return { count, postedToday: true, days };
};

const weekDots = (days: string[]): Array<{ key: string; label: string; done: boolean; today: boolean }> => {
    const out: Array<{ key: string; label: string; done: boolean; today: boolean }> = [];
    const today = getTodayKey();
    for (let i = 6; i >= 0; i -= 1) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const key = dayKeyOf(d);
        out.push({
            key,
            label: d.toLocaleDateString(undefined, { weekday: 'narrow' }).toUpperCase(),
            done: days.includes(key),
            today: key === today,
        });
    }
    return out;
};

const greetingFor = (hour: number) => (hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening');

const writeClipboard = async (text: string): Promise<boolean> => {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // fall through to legacy copy (Android WebView / permission-restricted contexts)
    }
    try {
        const el = document.createElement('textarea');
        el.value = text;
        el.style.position = 'fixed';
        el.style.opacity = '0';
        document.body.appendChild(el);
        el.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(el);
        return ok;
    } catch {
        return false;
    }
};

const showDailyNotification = async (title: string, body: string, tag: string) => {
    try {
        if (!('Notification' in window) || Notification.permission !== 'granted') return;
        const options = { body, icon: '/icon-192.png', badge: '/icon-192.png', tag };
        try {
            new Notification(title, options);
        } catch {
            const reg = await navigator.serviceWorker?.getRegistration();
            await reg?.showNotification(title, options);
        }
    } catch {
        // notifications are best-effort — never block the daily flow
    }
};

export const TodayScreen: FC = () => {
    const { user, credits } = useAuth();
    const navigate = useNavigate();

    const [brand, setBrand] = useState<BrandContext>({
        channel: '',
        niche: '',
        profiles: '',
        mode: 'creator',
        vertical: resolveVerticalPack(''),
        products: [],
    });
    const [idea, setIdea] = useState<TodayIdea | null>(null);
    const [ideaLoading, setIdeaLoading] = useState(true);
    const [ideaError, setIdeaError] = useState('');
    const [topicExpanded, setTopicExpanded] = useState(false);
    const [pickedFormat, setPickedFormat] = useState('');
    const [streak, setStreak] = useState<StreakState | null>(null);
    const [streakBusy, setStreakBusy] = useState(false);
    const [feedIdeas, setFeedIdeas] = useState<TodayIdea[]>([]);
    const [feedLoading, setFeedLoading] = useState(false);
    const [recent, setRecent] = useState<LibraryItem[]>([]);
    const [recentLoading, setRecentLoading] = useState(true);
    const [copyFallbackOpen, setCopyFallbackOpen] = useState(false);
    const [modeOpen, setModeOpen] = useState(false);
    const [notifyEnabled, setNotifyEnabled] = useState(false);
    const [planCheckDone, setPlanCheckDone] = useState(false);
    const [, setDayTick] = useState(0);

    const todayKey = getTodayKey();
    const ideaNoveltyKey = user ? `crevo.todayIdea.recent.${user.id}` : '';
    const firstName = useMemo(() => {
        const email = user?.email || '';
        const raw = brand.channel || email.split('@')[0] || 'there';
        return raw.charAt(0).toUpperCase() + raw.slice(1);
    }, [user?.email, brand.channel]);
    const initials = useMemo(() => {
        const src = (brand.channel || user?.email || 'C').trim();
        return src.slice(0, 2).toUpperCase();
    }, [brand.channel, user?.email]);

    const loadStreak = useCallback(async () => {
        if (!user?.id) return;
        setStreak(readLocalStreak(user.id));
        try {
            const res = await apiRequest<{ count: number; posted_today: boolean; days: string[] }>(
                `/api/streak?today=${getTodayKey()}`
            );
            setStreak({
                count: Number(res.count) || 0,
                postedToday: Boolean(res.posted_today),
                days: Array.isArray(res.days) ? res.days : [],
            });
        } catch {
            // server streak unavailable — keep the local fallback
        }
    }, [user?.id]);

    useEffect(() => {
        void loadStreak();
    }, [loadStreak]);

    const markPosted = async () => {
        if (!user?.id || !streak || streak.postedToday || streakBusy) return;
        setStreakBusy(true);
        setStreak(recordLocalPostDay(user.id));
        try {
            const res = await apiRequest<{ count: number; posted_today: boolean; days: string[] }>('/api/streak/posted', {
                method: 'POST',
                body: JSON.stringify({ dateKey: getTodayKey() }),
            });
            const count = Number(res.count) || 0;
            setStreak({
                count,
                postedToday: Boolean(res.posted_today),
                days: Array.isArray(res.days) ? res.days : [],
            });
            toast.success(count >= 2 ? `${count}-day posting streak — keep it alive! 🔥` : 'Day 1 of your posting streak — nice! 🔥');
        } catch {
            toast.success('Marked as posted — saved on this device.');
        } finally {
            setStreakBusy(false);
        }
    };

    useEffect(() => {
        if (!user?.id) return;
        setNotifyEnabled(localStorage.getItem(`crevo.notify.dailyIdeas.${user.id}`) === '1');
        setPlanCheckDone(localStorage.getItem(`crevo.plan.check.${user.id}.${getTodayKey()}`) === '1');
    }, [user?.id]);

    // Native app: re-arm the OS-level 9am/7pm reminders (survives app updates and reboots)
    useEffect(() => {
        if (!user?.id || !isNativeApp()) return;
        const prefKey = `crevo.notify.dailyIdeas.${user.id}`;
        if (localStorage.getItem(prefKey) !== '1') return;
        void scheduleDailyAppReminders().then((scheduled) => {
            if (!scheduled.ok && scheduled.reason !== 'unavailable') {
                localStorage.setItem(prefKey, '0');
                setNotifyEnabled(false);
            }
        });
    }, [user?.id]);

    // Tapping a reminder lands on Today
    useEffect(() => {
        let cleanup: (() => void) | undefined;
        void addNotificationTapHandler(() => navigate('/app/today')).then((fn) => {
            cleanup = fn;
        });
        return () => cleanup?.();
    }, [navigate]);

    const toggleNotifications = async () => {
        if (!user?.id) return;
        const prefKey = `crevo.notify.dailyIdeas.${user.id}`;
        if (notifyEnabled) {
            localStorage.setItem(prefKey, '0');
            setNotifyEnabled(false);
            void cancelDailyAppReminders();
            toast.info('Daily idea reminders off.');
            return;
        }
        if (isNativeApp()) {
            const scheduled = await scheduleDailyAppReminders();
            if (!scheduled.ok) {
                toast.error(
                    scheduled.reason === 'denied'
                        ? 'Notifications are blocked — allow them in your phone settings, then try again.'
                        : 'Could not set up reminders yet — update the app and try again.'
                );
                return;
            }
            localStorage.setItem(prefKey, '1');
            setNotifyEnabled(true);
            toast.success('On — phone reminders at 9am and 7pm.');
            return;
        }
        if (!('Notification' in window)) {
            toast.error('This device doesn’t support notifications yet — add Crevo to your home screen and try again.');
            return;
        }
        let perm = Notification.permission;
        if (perm === 'default') {
            try {
                perm = await Notification.requestPermission();
            } catch {
                perm = 'denied';
            }
        }
        if (perm !== 'granted') {
            toast.error('Notifications are blocked — allow them in your browser/app settings, then try again.');
            return;
        }
        localStorage.setItem(prefKey, '1');
        setNotifyEnabled(true);
        toast.success('On — we’ll nudge you when today’s ideas are ready.');
    };

    // Daily idea notification: once per day, when today’s idea finishes loading
    useEffect(() => {
        if (!user?.id || !idea || !notifyEnabled) return;
        const sentKey = `crevo.notify.sent.${user.id}.${getTodayKey()}`;
        if (localStorage.getItem(sentKey) === '1') return;
        localStorage.setItem(sentKey, '1');
        void showDailyNotification('crevo — today’s idea is ready', idea.title, `crevo-idea-${getTodayKey()}`);
    }, [idea, notifyEnabled, user?.id, todayKey]);

    // Evening streak nudge: after 5pm, if today has no post yet
    useEffect(() => {
        if (!user?.id || !notifyEnabled || !streak || streak.postedToday) return;
        if (new Date().getHours() < 17) return;
        const sentKey = `crevo.notify.streakRem.${user.id}.${getTodayKey()}`;
        if (localStorage.getItem(sentKey) === '1') return;
        localStorage.setItem(sentKey, '1');
        void showDailyNotification('Keep your streak alive 🔥', 'Evening check-in: one quick post today keeps it going.', `crevo-streak-${getTodayKey()}`);
    }, [streak, notifyEnabled, user?.id, todayKey]);

    const openPlanCheck = () => {
        window.dispatchEvent(new CustomEvent('crevo:open-check'));
    };

    // The step only completes once the check sheet actually returns a verdict.
    useEffect(() => {
        const onComplete = () => {
            if (!user?.id) return;
            localStorage.setItem(`crevo.plan.check.${user.id}.${getTodayKey()}`, '1');
            setPlanCheckDone(true);
        };
        window.addEventListener('crevo:check-complete', onComplete);
        return () => window.removeEventListener('crevo:check-complete', onComplete);
    }, [user?.id]);

    // Re-render when the date rolls over so the streak/plan keys do not stay on yesterday.
    useEffect(() => {
        let timer = 0;
        const schedule = () => {
            const now = new Date();
            const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
            timer = window.setTimeout(() => {
                setDayTick(Date.now());
                schedule();
            }, Math.max(1000, nextMidnight - Date.now() + 1000));
        };
        schedule();
        return () => window.clearTimeout(timer);
    }, []);

    useEffect(() => {
        let cancelled = false;
        fetchLibrary()
            .then((res) => {
                if (cancelled) return;
                setRecent((res.items || []).filter((i) => !i.mime_type?.startsWith('video/')).slice(0, 8));
            })
            .catch(() => {
                // library is optional on the Today screen
            })
            .finally(() => {
                if (!cancelled) setRecentLoading(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    const generateIdea = useCallback(async (ctx: BrandContext, force: boolean, formatOverride?: { label: string; short?: string; directive: string }) => {
        const ideaCacheKey = user ? `crevo.todayIdea.v5.${user.id}.${ctx.mode}.${todayKey}` : '';
        const angleCursorKey = user ? `crevo.todayIdea.angle.${user.id}.${ctx.mode}` : '';
        const formats = ctx.mode === 'business' ? BRAND_FORMATS : WINNING_FORMATS;
        if (!ideaCacheKey) return;
        setIdeaError('');
        if (!force) {
            try {
                const cached = localStorage.getItem(ideaCacheKey);
                if (cached) {
                    const parsed = JSON.parse(cached);
                    if (parsed?.topic) {
                        setIdea(parsed as TodayIdea);
                        setTopicExpanded(false);
                        setIdeaLoading(false);
                        return;
                    }
                }
            } catch {
                // ignore storage errors
            }
        }

        setIdeaLoading(true);
        try {
            const weekday = new Date().toLocaleDateString(undefined, { weekday: 'long' });
            const storedRecent = ideaNoveltyKey ? readStoredJson<string[]>(ideaNoveltyKey) : null;
            const avoidTitles = Array.isArray(storedRecent)
                ? storedRecent.filter((t) => typeof t === 'string' && t.trim()).slice(-12)
                : [];
            let cursor = 0;
            try {
                cursor = Number(localStorage.getItem(angleCursorKey) || '0') || 0;
            } catch {
                cursor = 0;
            }
            if (force) cursor += 1;
            const angle =
                formatOverride ??
                formats[((cursor % formats.length) + formats.length) % formats.length];
            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: { parts: [{ text: ideaPrompt(ctx, weekday, angle, avoidTitles) }] },
                }),
            });
            const parsed = readJson<any>(extractText(res), /\{[\s\S]*\}/);
            if (!parsed?.topic) throw new Error('No idea returned');
            const next: TodayIdea = {
                title: String(parsed.title || 'Today’s post idea').trim(),
                topic: String(parsed.topic).trim(),
                headline: typeof parsed.headline === 'string' ? parsed.headline.trim() : '',
                postTypeId: POST_TYPE_IDS.includes(parsed.postTypeId) ? parsed.postTypeId : 'lifestyle',
                format: typeof parsed.format === 'string' && parsed.format.trim() ? parsed.format.trim() : angle.label,
            };
            setIdea(next);
            setTopicExpanded(false);
            try {
                localStorage.setItem(ideaCacheKey, JSON.stringify(next));
            } catch {
                // ignore storage errors
            }
            if (angleCursorKey) {
                try {
                    // Advance past the format that was just used, so tomorrow's idea
                    // rotates to the next angle instead of repeating the first one.
                    const storedCursor = formatOverride
                        ? formats.findIndex((f) => f.label === angle.label) + 1
                        : cursor + 1;
                    localStorage.setItem(angleCursorKey, String(storedCursor));
                } catch {
                    // ignore storage errors
                }
            }
            if (ideaNoveltyKey) {
                storeJson(ideaNoveltyKey, [...avoidTitles, next.title].filter(Boolean).slice(-12));
            }
        } catch (err: any) {
            setIdeaError(err?.message || 'Could not load today’s idea.');
        } finally {
            setIdeaLoading(false);
            setPickedFormat('');
        }
    }, [user?.id, todayKey, ideaNoveltyKey]);

    const generateFeed = useCallback(async (ctx: BrandContext, force: boolean) => {
        const feedCacheKey = user ? `crevo.todayFeed.v5.${user.id}.${ctx.mode}.${todayKey}` : '';
        const angleCursorKey = user ? `crevo.todayIdea.angle.${user.id}.${ctx.mode}` : '';
        const formats = ctx.mode === 'business' ? BRAND_FORMATS : WINNING_FORMATS;
        if (!feedCacheKey) return;
        if (!force) {
            try {
                const cached = localStorage.getItem(feedCacheKey);
                if (cached) {
                    const parsed = JSON.parse(cached);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        setFeedIdeas(parsed as TodayIdea[]);
                        return;
                    }
                }
            } catch {
                // ignore storage errors
            }
        }

        setFeedLoading(true);
        try {
            const weekday = new Date().toLocaleDateString(undefined, { weekday: 'long' });
            const storedRecent = ideaNoveltyKey ? readStoredJson<string[]>(ideaNoveltyKey) : null;
            const avoidTitles = Array.isArray(storedRecent)
                ? storedRecent.filter((t) => typeof t === 'string' && t.trim()).slice(-12)
                : [];
            let cursor = 0;
            try {
                cursor = Number(localStorage.getItem(angleCursorKey) || '0') || 0;
            } catch {
                cursor = 0;
            }
            if (force) cursor += 3;
            const angles = [0, 1, 2].map(
                (i) => formats[(((cursor + i) % formats.length) + formats.length) % formats.length]
            );
            const res = await apiRequest<any>('/api/ai/generate', {
                method: 'POST',
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    contents: { parts: [{ text: feedPrompt(ctx, weekday, angles, avoidTitles) }] },
                }),
            });
            const parsed = readJson<any[]>(extractText(res), /\[[\s\S]*\]/);
            const list = (Array.isArray(parsed) ? parsed : [])
                .filter((p: any) => p && typeof p.topic === 'string' && p.topic.trim())
                .slice(0, 3)
                .map((p: any, idx: number): TodayIdea => ({
                    title: String(p.title || 'More for today').trim(),
                    topic: String(p.topic).trim(),
                    headline: typeof p.headline === 'string' ? p.headline.trim() : '',
                    postTypeId: POST_TYPE_IDS.includes(p.postTypeId) ? p.postTypeId : 'lifestyle',
                    format: typeof p.format === 'string' && p.format.trim() ? p.format.trim() : angles[idx]?.label,
                }));
            if (list.length === 0) throw new Error('No ideas returned');
            setFeedIdeas(list);
            try {
                localStorage.setItem(feedCacheKey, JSON.stringify(list));
            } catch {
                // ignore storage errors
            }
            if (angleCursorKey) {
                try {
                    localStorage.setItem(angleCursorKey, String(cursor + list.length));
                } catch {
                    // ignore storage errors
                }
            }
            if (ideaNoveltyKey) {
                storeJson(ideaNoveltyKey, [...avoidTitles, ...list.map((i) => i.title)].filter(Boolean).slice(-12));
            }
        } catch {
            toast.error('Couldn’t refresh ideas — try again in a moment.');
        } finally {
            setFeedLoading(false);
        }
    }, [user?.id, todayKey, ideaNoveltyKey]);

    useEffect(() => {
        let cancelled = false;
        apiRequest<{ brandKit: any }>('/api/user/brand-kit')
            .then((res) => {
                if (cancelled) return;
                const bk = res?.brandKit;
                const characters = Array.isArray(bk?.characters) ? bk.characters : [];

                const hasNiche = typeof bk?.niche_bio === 'string' && bk.niche_bio.trim().length > 0;
                const hasChannel = typeof bk?.channel_name === 'string' && bk.channel_name.trim().length > 0;
                const hasChars = characters.some((c: any) => Array.isArray(c?.photos) && c.photos.length > 0);
                const hasLegacyFaces = Array.isArray(bk?.face_images) && bk.face_images.length > 0;
                if (!hasNiche && !hasChannel && !hasChars && !hasLegacyFaces) {
                    let skipped = false;
                    try {
                        skipped = user?.id
                            ? localStorage.getItem(`crevo.onboarded.${user.id}`) === '1'
                            : false;
                    } catch {
                        // ignore storage errors
                    }
                    if (!skipped) {
                        navigate('/app/start', { replace: true });
                        return;
                    }
                }

                const charNiches = characters
                    .map((c: any) => (typeof c?.niche === 'string' ? c.niche.trim() : ''))
                    .filter(Boolean);
                const isBiz = bk?.content_mode === 'business';
                const bio = typeof bk?.niche_bio === 'string' ? bk.niche_bio.trim() : '';
                const channelName = typeof bk?.channel_name === 'string' ? bk.channel_name.trim() : '';
                const ctx: BrandContext = {
                    channel: channelName,
                    niche: isBiz ? bio || charNiches.join(' · ') : charNiches.join(' · ') || bio,
                    profiles: characters
                        .map((c: any) => {
                            const name = typeof c?.name === 'string' ? c.name.trim() : '';
                            const niche = typeof c?.niche === 'string' ? c.niche.trim() : '';
                            return name ? (niche ? `${name} (${niche})` : name) : '';
                        })
                        .filter(Boolean)
                        .slice(0, 3)
                        .join(', '),
                    mode: isBiz ? 'business' : 'creator',
                    vertical: resolveVerticalPack(`${bio} ${channelName}`),
                    products: Array.isArray(bk?.products)
                        ? bk.products
                              .filter((p: any) => typeof p?.name === 'string' && p.name.trim())
                              .slice(0, 6)
                              .map((p: any) => ({
                                  name: String(p.name).trim(),
                                  price: typeof p?.price === 'string' ? p.price.trim() : '',
                                  description: typeof p?.description === 'string' ? p.description.trim() : '',
                              }))
                        : [],
                };
                setBrand(ctx);
                generateIdea(ctx, false);
                void generateFeed(ctx, false);
            })
            .catch(() => {
                if (cancelled) return;
                toast.error('Could not load your Brand Kit — today’s ideas use a general profile.');
                const emptyCtx: BrandContext = {
                    channel: '',
                    niche: '',
                    profiles: '',
                    mode: 'creator',
                    vertical: resolveVerticalPack(''),
                    products: [],
                };
                generateIdea(emptyCtx, false);
                void generateFeed(emptyCtx, false);
            });
        return () => {
            cancelled = true;
        };
    }, [generateIdea, generateFeed, navigate, user?.id]);

    const useIdea = (chosen: TodayIdea) => {
        try {
            sessionStorage.setItem(
                'crevo.dailyPost.seed',
                JSON.stringify({
                    dailyMode: 'create',
                    topic: chosen.topic,
                    headline: chosen.headline,
                    postTypeId: chosen.postTypeId,
                })
            );
        } catch {
            // ignore storage errors
        }
        navigate('/app/create/daily-post');
    };

    const makePost = () => {
        if (idea) useIdea(idea);
    };

    const copyIdea = async () => {
        if (!idea) return;
        const ok = await writeClipboard(
            `${idea.title}\n\n${idea.topic}${idea.headline ? `\n\nHook: ${idea.headline}` : ''}`
        );
        if (ok) toast.success('Idea copied');
        else setCopyFallbackOpen(true);
    };

    const pickFormat = (fmt: { label: string; short: string; directive: string }) => {
        if (ideaLoading) return;
        setPickedFormat(fmt.label);
        void generateIdea(brand, true, fmt);
    };

    const switchMode = (mode: 'creator' | 'business') => {
        setModeOpen(false);
        if (brand.mode === mode) return;
        const next: BrandContext = { ...brand, mode };
        setBrand(next);
        setPickedFormat('');
        setTopicExpanded(false);
        apiRequest('/api/user/brand-kit/mode', {
            method: 'PATCH',
            body: JSON.stringify({ content_mode: mode }),
        }).catch(() => toast.error('Couldn’t save the switch — it still applies on this device.'));
        toast.success(
            mode === 'business'
                ? 'Business mode — ideas now focus on products, offers and announcements.'
                : 'Creator mode — back to personal, story-driven posts.'
        );
        void generateIdea(next, true);
        void generateFeed(next, true);
    };

    const modeLabel = brand.mode === 'business' ? brand.channel || 'My business' : 'Me';
    const modeFormats = brand.mode === 'business' ? BRAND_FORMATS : WINNING_FORMATS;

    const ideaText = idea
        ? `${idea.title}\n\n${idea.topic}${idea.headline ? `\n\nHook: ${idea.headline}` : ''}`
        : '';

    const dots = weekDots(streak?.days || []);

    return (
        <div>
            <header className="ns-topbar">
                <div>
                    <p className="ns-greeting-eyebrow">{greetingFor(new Date().getHours())}</p>
                    <h1 className="ns-greeting">{firstName}</h1>
                    <button type="button" className="ns-mode-chip" onClick={() => setModeOpen(true)}>
                        Posting as <strong>{modeLabel}</strong> <span aria-hidden="true">⌄</span>
                    </button>
                </div>
                <div className="ns-topbar-right">
                    <button
                        type="button"
                        className={`ns-bell ${notifyEnabled ? 'on' : ''}`}
                        onClick={toggleNotifications}
                        title={notifyEnabled ? 'Daily idea reminders are on — tap to turn off' : 'Get a reminder when today’s ideas are ready'}
                        aria-label={notifyEnabled ? 'Turn off daily idea reminders' : 'Turn on daily idea reminders'}
                    >
                        <span aria-hidden="true">{notifyEnabled ? '🔔' : '🔕'}</span>
                    </button>
                    <Link to="/app/credits" className="ns-credits-pill" title="Your credits">
                        <span aria-hidden="true">✨</span>
                        {credits ? credits.balance : '—'}
                    </Link>
                    <Link to="/app/account" className="ns-avatar" title="Your account">
                        {initials}
                    </Link>
                </div>
            </header>

            {streak && (
                <div className="ns-streak">
                    <span className="ns-streak-fire" aria-hidden="true">🔥</span>
                    <span className="ns-streak-text">
                        {streak.count > 0 ? `${streak.count}-day streak` : 'Start your streak'}
                        {streak.postedToday && <span className="posted"> · posted today</span>}
                    </span>
                    {streak.postedToday ? (
                        <span className="ns-streak-done">✓ Posted</span>
                    ) : (
                        <button
                            type="button"
                            className="ns-streak-action"
                            onClick={markPosted}
                            disabled={streakBusy}
                        >
                            {streakBusy ? 'Saving…' : '✓ I posted today'}
                        </button>
                    )}
                    <div className="ns-week-dots" aria-label="This week">
                        {dots.map((d) => (
                            <div
                                key={d.key}
                                className={`ns-week-dot ${d.done ? 'done' : ''} ${d.today ? 'today' : ''}`}
                                title={d.label}
                            >
                                <i />
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {streak && !streak.postedToday && (
                <div className="ns-plan" aria-label="Today’s plan">
                    <span className="ns-plan-title">Today</span>
                    <span className={`ns-plan-step ${idea ? 'done' : ''}`}>{idea ? '✓' : '1'} Idea</span>
                    <button type="button" className={`ns-plan-step ${planCheckDone ? 'done' : ''}`} onClick={openPlanCheck}>
                        {planCheckDone ? '✓' : '2'} Check
                    </button>
                    <button type="button" className="ns-plan-step" onClick={markPosted} disabled={streakBusy}>
                        {streakBusy ? '…' : '3'} Post
                    </button>
                </div>
            )}

            <section className="ns-idea-card" aria-live="polite">
                <p className="ns-idea-eyebrow">
                    Today’s idea{brand.niche ? ` · ${brand.niche.split(' · ')[0]}` : ''}
                </p>
                {ideaLoading ? (
                    <>
                        <div className="ns-skel" style={{ height: 24, width: '62%', marginBottom: 12 }} />
                        <div className="ns-skel" style={{ height: 14, width: '100%', marginBottom: 8 }} />
                        <div className="ns-skel" style={{ height: 14, width: '84%', marginBottom: 18 }} />
                        <div className="ns-skel" style={{ height: 42, width: 180, borderRadius: 13 }} />
                    </>
                ) : ideaError ? (
                    <>
                        <h2 className="ns-idea-title">Let’s try that again</h2>
                        <p className="ns-idea-topic">We couldn’t fetch today’s idea. It happens — one tap to retry.</p>
                        <button
                            type="button"
                            className="ns-primary-btn"
                            onClick={() => generateIdea(brand, true)}
                        >
                            ✨ Try again
                        </button>
                    </>
                ) : idea ? (
                    <>
                        {idea.format && <span className="ns-idea-format">🏆 {idea.format}</span>}
                        <h2 className="ns-idea-title">{idea.title}</h2>
                        {idea.headline ? (
                            <div className="ns-idea-image-text">
                                <span className="ns-idea-image-text-label">Text on the image</span>
                                <p className="ns-idea-image-text-value">“{idea.headline}”</p>
                            </div>
                        ) : (
                            <p className="ns-idea-no-text">Photo-first idea — no text on the image.</p>
                        )}
                        <p className="ns-idea-brief-label">Photo brief</p>
                        <p className={`ns-idea-topic ${topicExpanded ? 'expanded' : ''}`}>{idea.topic}</p>
                        {idea.topic.length > 170 && (
                            <button
                                type="button"
                                className="ns-idea-more"
                                onClick={() => setTopicExpanded((v) => !v)}
                            >
                                {topicExpanded ? 'Show less ↑' : 'Read full brief ↓'}
                            </button>
                        )}
                        <div className="ns-idea-actions">
                            <button type="button" className="ns-primary-btn" onClick={makePost}>
                                Make this post →
                            </button>
                            <button
                                type="button"
                                className="ns-ghost-btn"
                                onClick={() => generateIdea(brand, true)}
                            >
                                ↻ New idea
                            </button>
                            <button type="button" className="ns-icon-btn" onClick={copyIdea} aria-label="Copy idea" title="Copy idea">
                                ⧉
                            </button>
                        </div>
                        <div className="ns-idea-formats" role="group" aria-label="Generate a specific idea format">
                            {modeFormats.map((fmt) => {
                                const active = (pickedFormat || idea.format) === fmt.label;
                                return (
                                    <button
                                        key={fmt.label}
                                        type="button"
                                        className={`ns-format-chip ${active ? 'active' : ''}`}
                                        onClick={() => pickFormat(fmt)}
                                        disabled={ideaLoading}
                                    >
                                        {fmt.short}
                                    </button>
                                );
                            })}
                        </div>
                    </>
                ) : null}
            </section>

            <div className="ns-section-row">
                <h2 className="ns-section-title">More winning ideas</h2>
                <button
                    type="button"
                    className="ns-section-link ns-feed-refresh"
                    onClick={() => void generateFeed(brand, true)}
                    disabled={feedLoading}
                >
                    {feedLoading ? 'Thinking…' : '↻ Fresh ideas'}
                </button>
            </div>
            {feedLoading && feedIdeas.length === 0 ? (
                <div className="ns-feed">
                    {[0, 1, 2].map((i) => (
                        <div key={i} className="ns-feed-card">
                            <div className="ns-skel" style={{ height: 15, width: '58%', marginBottom: 9 }} />
                            <div className="ns-skel" style={{ height: 12, width: '94%', marginBottom: 5 }} />
                            <div className="ns-skel" style={{ height: 12, width: '72%' }} />
                        </div>
                    ))}
                </div>
            ) : feedIdeas.length > 0 ? (
                <div className="ns-feed">
                    {feedIdeas.map((fi, idx) => (
                        <article key={`${fi.title}-${idx}`} className="ns-feed-card">
                            <div className="ns-feed-copy">
                                {fi.format && <span className="ns-feed-format">{fi.format}</span>}
                                <h3 className="ns-feed-title">{fi.title}</h3>
                                {fi.headline && <p className="ns-feed-hook">“{fi.headline}”</p>}
                                <p className="ns-feed-topic">{fi.topic}</p>
                            </div>
                            <button type="button" className="ns-feed-use" onClick={() => useIdea(fi)}>
                                Use this →
                            </button>
                        </article>
                    ))}
                </div>
            ) : null}

            <div className="ns-section-row">
                <h2 className="ns-section-title">Make something else</h2>
            </div>
            <div className="ns-quicks">
                <button
                    type="button"
                    className="ns-quick"
                    onClick={() => window.dispatchEvent(new CustomEvent('crevo:open-check'))}
                >
                    <span className="ns-quick-emoji" aria-hidden="true">🔍</span>
                    <span className="ns-quick-label">Pre-Post Check</span>
                </button>
                <button
                    type="button"
                    className="ns-quick"
                    onClick={() => {
                        try {
                            sessionStorage.setItem('crevo.dailyPost.seed', JSON.stringify({ dailyMode: 'retouch' }));
                        } catch {
                            // ignore
                        }
                        navigate('/app/create/daily-post');
                    }}
                >
                    <span className="ns-quick-emoji" aria-hidden="true">✨</span>
                    <span className="ns-quick-label">Retouch photo</span>
                </button>
                <Link to="/app/create/resize" className="ns-quick">
                    <span className="ns-quick-emoji" aria-hidden="true">📐</span>
                    <span className="ns-quick-label">Resize</span>
                </Link>
                <Link to="/app/create/content-repurpose" className="ns-quick">
                    <span className="ns-quick-emoji" aria-hidden="true">✂️</span>
                    <span className="ns-quick-label">Video → clips</span>
                </Link>
                <Link to="/app/create/youtube-thumbnail" className="ns-quick">
                    <span className="ns-quick-emoji" aria-hidden="true">🎬</span>
                    <span className="ns-quick-label">Thumbnail</span>
                </Link>
                <button
                    type="button"
                    className="ns-quick"
                    onClick={() => {
                        try {
                            sessionStorage.setItem('crevo.dailyPost.seed', JSON.stringify({ dailyMode: 'carousel' }));
                        } catch {
                            // ignore
                        }
                        navigate('/app/create/daily-post');
                    }}
                >
                    <span className="ns-quick-emoji" aria-hidden="true">🖼️</span>
                    <span className="ns-quick-label">Carousel</span>
                </button>
            </div>

            <div className="ns-section-row">
                <h2 className="ns-section-title">Recently made</h2>
                <Link to="/app/library" className="ns-section-link">See all →</Link>
            </div>
            {recentLoading ? (
                <div className="ns-recent" aria-hidden="true">
                    {[0, 1, 2].map((i) => (
                        <div key={i} className="ns-skel" style={{ width: 96, height: 120, borderRadius: 12 }} />
                    ))}
                </div>
            ) : recent.length > 0 ? (
                <div className="ns-recent">
                    {recent.map((item) => (
                        <Link key={item.id} to={`/app/library?view=${encodeURIComponent(item.id)}`} className="ns-recent-item">
                            <img src={getAuthedLibraryFileUrl(item.file_url)} alt={item.title || 'Recent work'} loading="lazy" />
                            <span className="ns-recent-badge">{item.type === 'resize' ? 'Resize' : 'Design'}</span>
                        </Link>
                    ))}
                </div>
            ) : (
                <div className="ns-empty">
                    Nothing here yet — the first thing you make today shows up right here.
                </div>
            )}

            {modeOpen && (
                <div className="ns-copy-backdrop" onClick={() => setModeOpen(false)}>
                    <div className="ns-mode-modal" onClick={(e) => e.stopPropagation()}>
                        <h2 className="ns-mode-title">Who are these posts for?</h2>
                        <button
                            type="button"
                            className={`ns-mode-option ${brand.mode === 'creator' ? 'active' : ''}`}
                            onClick={() => switchMode('creator')}
                        >
                            <span className="ns-mode-option-emoji" aria-hidden="true">🙋</span>
                            <span className="ns-mode-option-copy">
                                <strong>I’m the creator</strong>
                                <span>posts about your life, work and story</span>
                            </span>
                            {brand.mode === 'creator' && <span className="ns-mode-check" aria-hidden="true">✓</span>}
                        </button>
                        <button
                            type="button"
                            className={`ns-mode-option ${brand.mode === 'business' ? 'active' : ''}`}
                            onClick={() => switchMode('business')}
                        >
                            <span className="ns-mode-option-emoji" aria-hidden="true">🏪</span>
                            <span className="ns-mode-option-copy">
                                <strong>My business</strong>
                                <span>posts that promote a product, service or shop</span>
                            </span>
                            {brand.mode === 'business' && <span className="ns-mode-check" aria-hidden="true">✓</span>}
                        </button>
                        <p className="ns-mode-note">
                            Changes the kinds of ideas you get — not your account. Switch anytime.
                        </p>
                    </div>
                </div>
            )}

            {copyFallbackOpen && (
                <div className="ns-copy-backdrop" onClick={() => setCopyFallbackOpen(false)}>
                    <div className="ns-copy-modal" onClick={(e) => e.stopPropagation()}>
                        <h2 className="ns-copy-title">Copy your idea</h2>
                        <p className="ns-copy-hint">Tap the text, then copy it.</p>
                        <textarea
                            className="ns-copy-text"
                            readOnly
                            value={ideaText}
                            autoFocus
                            onFocus={(e) => e.currentTarget.select()}
                        />
                        <button type="button" className="ns-primary-btn" onClick={() => setCopyFallbackOpen(false)}>
                            Done
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

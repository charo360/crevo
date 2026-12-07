export type CarouselAspectRatio = '4:5' | '9:16' | '1:1' | '16:9';
export type CarouselTextPosition = 'bottom' | 'top' | 'center';

export interface CarouselOverlayOptions {
    headline: string;
    subtext: string;
    templateId: string;
    aspectRatio: CarouselAspectRatio;
    slideNumber: number;
    totalSlides: number;
    creatorHandle: string;
    showSwipeCue: boolean;
    textPosition: CarouselTextPosition;
    fontScale?: number;
    preserveSourceAspect?: boolean;
}

export interface OverlayThemeSpec {
    fontFamily: string;
    headlineColor: string;
    subtextColor: string;
    accentColor: string;
    isLightCard: boolean;
    scrimRgb: string;
}

export function getOverlayThemeSpec(templateId: string): OverlayThemeSpec {
    switch (templateId) {
        case 'dark_luxury':
            return {
                fontFamily: '"Montserrat", "Segoe UI", system-ui, sans-serif',
                headlineColor: '#FFFFFF',
                subtextColor: '#FDE68A',
                accentColor: '#FBBF24',
                isLightCard: false,
                scrimRgb: '9, 9, 11',
            };
        case 'clean_card':
            return {
                fontFamily: '"Inter", "Segoe UI", system-ui, sans-serif',
                headlineColor: '#111827',
                subtextColor: '#4B5563',
                accentColor: '#571C86',
                isLightCard: true,
                scrimRgb: '250, 250, 247',
            };
        case 'viral_pop':
            return {
                fontFamily: '"Montserrat", "Segoe UI", system-ui, sans-serif',
                headlineColor: '#FFFFFF',
                subtextColor: '#FEF08A',
                accentColor: '#FDE047',
                isLightCard: false,
                scrimRgb: '30, 14, 58',
            };
        case 'magazine':
            return {
                fontFamily: '"Playfair Display", Georgia, serif',
                headlineColor: '#FFFFFF',
                subtextColor: '#FFEDD5',
                accentColor: '#FDBA74',
                isLightCard: false,
                scrimRgb: '28, 22, 20',
            };
        case 'editorial_photo':
        default:
            return {
                fontFamily: '"Montserrat", "Segoe UI", system-ui, sans-serif',
                headlineColor: '#FFFFFF',
                subtextColor: '#F3E8FF',
                accentColor: '#E9D5FF',
                isLightCard: false,
                scrimRgb: '18, 10, 32',
            };
    }
}

function loadCanvasImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        if (!url.startsWith('data:') && !url.startsWith('blob:')) {
            img.crossOrigin = 'anonymous';
        }
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not load slide image for export'));
        img.src = url;
    });
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
    const clean = text.trim();
    if (!clean) return [];
    const words = clean.split(/\s+/);
    const lines: string[] = [];
    let current = '';

    for (const word of words) {
        const test = current ? `${current} ${word}` : word;
        if (ctx.measureText(test).width <= maxWidth) {
            current = test;
        } else {
            if (current) lines.push(current);
            // Break long single word cleanly if wider than maxWidth
            if (ctx.measureText(word).width > maxWidth) {
                let chunk = '';
                for (const ch of word) {
                    if (ctx.measureText(chunk + ch).width <= maxWidth) {
                        chunk += ch;
                    } else {
                        if (chunk) lines.push(chunk);
                        chunk = ch;
                    }
                }
                current = chunk;
            } else {
                current = word;
            }
        }
    }
    if (current) lines.push(current);
    return lines;
}

function drawRoundedRectPath(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
) {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
}

function drawCoverImage(
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement,
    dx: number,
    dy: number,
    dw: number,
    dh: number
) {
    const imgRatio = img.width / Math.max(1, img.height);
    const boxRatio = dw / Math.max(1, dh);
    let sx = 0;
    let sy = 0;
    let sw = img.width;
    let sh = img.height;

    if (imgRatio > boxRatio) {
        sw = img.height * boxRatio;
        sx = (img.width - sw) / 2;
    } else {
        sh = img.width / boxRatio;
        // Bias slightly upward so portraits never chop heads
        sy = Math.max(0, (img.height - sh) * 0.28);
    }

    ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

/**
 * Composite crisp vector typography, @handle branding, slide index badge, and Swipe cue
 * directly over a clean carousel photograph at full 1080px social resolution.
 */
export async function renderCarouselSlideWithOverlay(
    imageUrl: string,
    opts: CarouselOverlayOptions
): Promise<string> {
    const img = await loadCanvasImage(imageUrl);
    const isWide = !opts.preserveSourceAspect && opts.aspectRatio === '16:9';
    const W = opts.preserveSourceAspect ? 1080 : isWide ? 1280 : 1080;
    const H = opts.preserveSourceAspect
        ? Math.max(600, Math.min(1920, Math.round(W * (img.height / Math.max(1, img.width)))))
        : opts.aspectRatio === '9:16'
          ? 1920
          : opts.aspectRatio === '1:1'
            ? 1080
            : isWide
              ? 720
              : 1350;

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        throw new Error('Could not initialize canvas renderer');
    }

    const theme = getOverlayThemeSpec(opts.templateId);
    const scale = Math.max(0.8, Math.min(1.3, opts.fontScale ?? 1));
    const padX = isWide ? 72 : 76;
    const maxTextW = W - padX * 2;
    const footerReserved = opts.aspectRatio === '9:16' ? 130 : isWide ? 56 : 96;

    const headlinePx = Math.round((opts.aspectRatio === '9:16' ? 66 : isWide ? 46 : 60) * scale);
    const subtextPx = Math.round((opts.aspectRatio === '9:16' ? 32 : isWide ? 24 : 29) * scale);
    const headlineLH = Math.round(headlinePx * 1.15);
    const subtextLH = Math.round(subtextPx * 1.32);

    ctx.font = `800 ${headlinePx}px ${theme.fontFamily}`;
    const hLines = wrapTextLines(ctx, opts.headline, maxTextW);

    ctx.font = `600 ${subtextPx}px "Inter", "Segoe UI", system-ui, sans-serif`;
    const sLines = wrapTextLines(ctx, opts.subtext, maxTextW);

    const headlineBlockH = hLines.length * headlineLH;
    const subGap = hLines.length > 0 && sLines.length > 0 ? 18 : 0;
    const subBlockH = sLines.length * subtextLH;
    const totalTextH = headlineBlockH + subGap + subBlockH;

    if (theme.isLightCard) {
        // Warm paper card background with crisp typography on top and rounded photo below
        ctx.fillStyle = '#FAFAF7';
        ctx.fillRect(0, 0, W, H);

        const topTextY = 122;
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';

        ctx.font = `800 ${headlinePx}px ${theme.fontFamily}`;
        ctx.fillStyle = theme.headlineColor;
        hLines.forEach((line, idx) => {
            ctx.fillText(line, padX, topTextY + idx * headlineLH);
        });

        if (sLines.length > 0) {
            ctx.font = `500 ${subtextPx}px "Inter", "Segoe UI", system-ui, sans-serif`;
            ctx.fillStyle = theme.subtextColor;
            sLines.forEach((line, idx) => {
                ctx.fillText(line, padX, topTextY + headlineBlockH + subGap + idx * subtextLH);
            });
        }

        const photoTop = Math.min(Math.round(H * 0.44), Math.max(240, topTextY + totalTextH + 34));
        const photoBottom = H - footerReserved - 12;
        const photoH = Math.max(320, photoBottom - photoTop);
        const photoW = W - padX * 2;

        ctx.save();
        drawRoundedRectPath(ctx, padX, photoTop, photoW, photoH, 30);
        ctx.clip();
        drawCoverImage(ctx, img, padX, photoTop, photoW, photoH);
        ctx.restore();

        ctx.strokeStyle = 'rgba(17, 24, 39, 0.08)';
        ctx.lineWidth = 2;
        drawRoundedRectPath(ctx, padX, photoTop, photoW, photoH, 30);
        ctx.stroke();
    } else {
        // Full-bleed photography + template-matched gradient scrim for effortless mobile reading
        drawCoverImage(ctx, img, 0, 0, W, H);

        if (totalTextH > 0) {
            const scrim =
                opts.textPosition === 'top'
                    ? ctx.createLinearGradient(0, 0, 0, Math.min(H, totalTextH + 340))
                    : opts.textPosition === 'center'
                      ? ctx.createLinearGradient(0, H * 0.2, 0, H * 0.85)
                      : ctx.createLinearGradient(0, Math.max(0, H - totalTextH - 360), 0, H);

            if (opts.textPosition === 'top') {
                scrim.addColorStop(0, `rgba(${theme.scrimRgb}, 0.84)`);
                scrim.addColorStop(0.55, `rgba(${theme.scrimRgb}, 0.56)`);
                scrim.addColorStop(1, `rgba(${theme.scrimRgb}, 0)`);
            } else if (opts.textPosition === 'center') {
                scrim.addColorStop(0, `rgba(${theme.scrimRgb}, 0)`);
                scrim.addColorStop(0.28, `rgba(${theme.scrimRgb}, 0.62)`);
                scrim.addColorStop(0.72, `rgba(${theme.scrimRgb}, 0.62)`);
                scrim.addColorStop(1, `rgba(${theme.scrimRgb}, 0.35)`);
            } else {
                scrim.addColorStop(0, `rgba(${theme.scrimRgb}, 0)`);
                scrim.addColorStop(0.35, `rgba(${theme.scrimRgb}, 0.45)`);
                scrim.addColorStop(0.7, `rgba(${theme.scrimRgb}, 0.78)`);
                scrim.addColorStop(1, `rgba(${theme.scrimRgb}, 0.88)`);
            }
            ctx.fillStyle = scrim;
            ctx.fillRect(0, 0, W, H);
        }

        // Subtle bottom bar protection for @handle & swipe cue even when text is top-placed
        if (opts.textPosition === 'top' && (opts.creatorHandle.trim() || opts.showSwipeCue)) {
            const footGrad = ctx.createLinearGradient(0, H - 200, 0, H);
            footGrad.addColorStop(0, `rgba(${theme.scrimRgb}, 0)`);
            footGrad.addColorStop(1, `rgba(${theme.scrimRgb}, 0.78)`);
            ctx.fillStyle = footGrad;
            ctx.fillRect(0, H - 200, W, 200);
        }

        const startY =
            opts.textPosition === 'top'
                ? isWide
                    ? 78
                    : 135
                : opts.textPosition === 'center'
                  ? Math.round((H - totalTextH) / 2)
                  : H - footerReserved - (isWide ? 18 : 28) - totalTextH;

        ctx.save();
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
        ctx.shadowBlur = 18;
        ctx.shadowOffsetY = 4;

        ctx.font = `800 ${headlinePx}px ${theme.fontFamily}`;
        ctx.fillStyle = theme.headlineColor;
        hLines.forEach((line, idx) => {
            ctx.fillText(line, padX, startY + idx * headlineLH);
        });

        if (sLines.length > 0) {
            ctx.shadowBlur = 12;
            ctx.font = `600 ${subtextPx}px "Inter", "Segoe UI", system-ui, sans-serif`;
            ctx.fillStyle = theme.subtextColor;
            sLines.forEach((line, idx) => {
                ctx.fillText(line, padX, startY + headlineBlockH + subGap + idx * subtextLH);
            });
        }
        ctx.restore();
    }

    // Top-right Slide Counter Pill (e.g. "1 / 5")
    if (opts.totalSlides > 1) {
        const badgeText = `${opts.slideNumber} / ${opts.totalSlides}`;
        ctx.save();
        ctx.font = '700 24px "Inter", "Segoe UI", system-ui, sans-serif';
        const tw = ctx.measureText(badgeText).width;
        const bw = tw + 36;
        const bh = 44;
        const bx = W - padX - bw;
        const by = 48;
        ctx.fillStyle = theme.isLightCard ? 'rgba(17, 24, 39, 0.85)' : 'rgba(15, 10, 26, 0.55)';
        drawRoundedRectPath(ctx, bx, by, bw, bh, 22);
        ctx.fill();
        ctx.strokeStyle = theme.isLightCard ? 'rgba(17, 24, 39, 0.12)' : 'rgba(255, 255, 255, 0.25)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, bx + bw / 2, by + bh / 2 + 1);
        ctx.restore();
    }

    // Footer: @handle (bottom-left) + Swipe → cue (bottom-right)
    const cleanHandle = opts.creatorHandle.trim()
        ? opts.creatorHandle.trim().startsWith('@')
            ? opts.creatorHandle.trim()
            : `@${opts.creatorHandle.trim()}`
        : '';
    const hasSwipe = opts.showSwipeCue && opts.slideNumber < opts.totalSlides;
    const footerY = H - (opts.aspectRatio === '9:16' ? 76 : 56);

    if (cleanHandle) {
        ctx.save();
        ctx.font = '700 25px "Inter", "Segoe UI", system-ui, sans-serif';
        ctx.fillStyle = theme.isLightCard ? 'rgba(17, 24, 39, 0.72)' : 'rgba(255, 255, 255, 0.88)';
        if (!theme.isLightCard) {
            ctx.shadowColor = 'rgba(0, 0, 0, 0.5)';
            ctx.shadowBlur = 8;
        }
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(cleanHandle, padX, footerY);
        ctx.restore();
    }

    if (hasSwipe) {
        ctx.save();
        const swipeLabel = 'Swipe →';
        ctx.font = '800 24px "Inter", "Segoe UI", system-ui, sans-serif';
        const sw = ctx.measureText(swipeLabel).width + 36;
        const sh = 42;
        const sx = W - padX - sw;
        const sy = footerY - sh / 2;
        ctx.fillStyle = theme.isLightCard ? 'rgba(87, 28, 134, 0.12)' : 'rgba(255, 255, 255, 0.16)';
        drawRoundedRectPath(ctx, sx, sy, sw, sh, 21);
        ctx.fill();
        ctx.fillStyle = theme.isLightCard ? '#571C86' : '#FFFFFF';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(swipeLabel, sx + sw / 2, footerY + 1);
        ctx.restore();
    }

    return canvas.toDataURL('image/png');
}

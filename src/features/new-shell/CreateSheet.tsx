import React, { FC } from 'react';
import { useNavigate } from 'react-router-dom';

interface CreateSheetProps {
    open: boolean;
    onClose: () => void;
    onCheck: () => void;
}

interface SheetItem {
    id: string;
    emoji: string;
    label: string;
    hint: string;
    to: string;
    seed?: Record<string, unknown>;
    check?: boolean;
}

const GROUPS: Array<{ title: string; items: SheetItem[] }> = [
    {
        title: 'Post & create',
        items: [
            {
                id: 'daily_post',
                emoji: '📸',
                label: 'Daily post',
                hint: 'Photo + caption, done in one tap',
                to: '/app/create/daily-post',
                seed: { dailyMode: 'create' },
            },
            {
                id: 'carousel',
                emoji: '🖼️',
                label: 'Carousel',
                hint: 'Swipeable multi-slide post',
                to: '/app/create/daily-post',
                seed: { dailyMode: 'carousel' },
            },
            {
                id: 'retouch',
                emoji: '✨',
                label: 'Retouch a photo',
                hint: 'Make any photo look professional',
                to: '/app/create/daily-post',
                seed: { dailyMode: 'retouch' },
            },
            {
                id: 'pre_post_check',
                emoji: '🔍',
                label: 'Pre-Post Check',
                hint: 'Free score before you post',
                to: '',
                check: true,
            },
        ],
    },
    {
        title: 'Design',
        items: [
            {
                id: 'youtube_thumbnail',
                emoji: '🎬',
                label: 'YouTube thumbnail',
                hint: 'Click-worthy 16:9 cover',
                to: '/app/create/youtube-thumbnail',
            },
            {
                id: 'improve_thumbnail',
                emoji: '🚀',
                label: 'Improve a thumbnail',
                hint: 'Rebuild what you already have',
                to: '/app/create/improve-thumbnail',
            },
            {
                id: 'podcast_cover',
                emoji: '🎙️',
                label: 'Podcast cover',
                hint: 'Clean, professional artwork',
                to: '/app/create/podcast-cover',
            },
            {
                id: 'tiktok_cover',
                emoji: '📱',
                label: 'TikTok / Shorts cover',
                hint: 'Vertical 9:16 that pops',
                to: '/app/create/tiktok-thumbnail',
            },
            {
                id: 'twitter_card',
                emoji: '🐦',
                label: 'X / Twitter card',
                hint: 'Wide card for your posts',
                to: '/app/create/twitter-card',
            },
        ],
    },
    {
        title: 'Photo & video tools',
        items: [
            {
                id: 'resize',
                emoji: '📐',
                label: 'Resize a photo',
                hint: 'Any size, zero cropping',
                to: '/app/create/resize',
            },
            {
                id: 'clips',
                emoji: '✂️',
                label: 'Clips from a video',
                hint: 'One video → many short clips',
                to: '/app/create/content-repurpose',
            },
            {
                id: 'youtube_tools',
                emoji: '🔧',
                label: 'YouTube tools',
                hint: 'Thumbnails & transcripts',
                to: '/app/create/youtube-tools',
            },
        ],
    },
];

export const CreateSheet: FC<CreateSheetProps> = ({ open, onClose, onCheck }) => {
    const navigate = useNavigate();

    const handleOpen = (item: SheetItem) => {
        if (item.check) {
            onClose();
            onCheck();
            return;
        }
        if (item.seed) {
            // Tapping a seeded item while already on its target route would be a
            // no-op navigation — apply the seed in place instead.
            if (window.location.pathname === item.to) {
                onClose();
                window.dispatchEvent(
                    new CustomEvent('crevo:dailypost-apply', { detail: { seed: item.seed } })
                );
                return;
            }
            try {
                sessionStorage.setItem('crevo.dailyPost.seed', JSON.stringify(item.seed));
            } catch {
                // ignore storage errors
            }
        }
        onClose();
        navigate(item.to);
    };

    return (
        <>
            <div
                className={`ns-sheet-backdrop ${open ? 'open' : ''}`}
                onClick={onClose}
                aria-hidden="true"
            />
            <div
                className={`ns-sheet ${open ? 'open' : ''}`}
                role="dialog"
                aria-modal="true"
                aria-label="Create something"
            >
                <div className="ns-sheet-handle" />
                <button type="button" className="ns-sheet-close" onClick={onClose} aria-label="Close">
                    ✕
                </button>
                <h2 className="ns-sheet-title">What do you want to make?</h2>
                <p className="ns-sheet-sub">Pick a starting point — Crevo handles the rest.</p>

                {GROUPS.map((group) => (
                    <div key={group.title}>
                        <h3 className="ns-sheet-group-title">{group.title}</h3>
                        <div className="ns-sheet-grid">
                            {group.items.map((item) => (
                                <button
                                    key={item.id}
                                    type="button"
                                    className="ns-sheet-item"
                                    onClick={() => handleOpen(item)}
                                >
                                    <span className="ns-sheet-item-emoji" aria-hidden="true">{item.emoji}</span>
                                    <span className="ns-sheet-item-label">{item.label}</span>
                                    <span className="ns-sheet-item-hint">{item.hint}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                ))}
            </div>
        </>
    );
};

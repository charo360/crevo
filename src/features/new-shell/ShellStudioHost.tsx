import React, { FC } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { App } from '../../App';
import { Platform } from '../../types';
import { DashboardViewToPlatform } from '../../routes/paths';

export const PLATFORM_TO_VIEW: Record<string, string> = {
    youtube_improve: 'improve-thumbnail',
    youtube: 'youtube-thumbnail',
    daily_post: 'daily-post',
    podcast: 'podcast-cover',
    repurpose: 'content-repurpose',
    twitter: 'twitter-card',
    tiktok: 'tiktok-thumbnail',
    resize: 'resize',
    youtube_tools: 'youtube-tools',
};

/**
 * Hosts the classic studio engine (all create tools + result actions) inside
 * the new shell, keeping the bottom nav and /app/create/* routes.
 */
export const ShellStudioHost: FC = () => {
    const { view = 'youtube-thumbnail' } = useParams();
    const navigate = useNavigate();

    const platform = (DashboardViewToPlatform[view as keyof typeof DashboardViewToPlatform] ||
        'youtube') as Platform;

    return (
        <App
            initialPlatform={platform}
            homePath="/app/today"
            onPlatformChange={(next) => {
                const nextView = PLATFORM_TO_VIEW[next];
                if (nextView) navigate(`/app/create/${nextView}`);
            }}
        />
    );
};

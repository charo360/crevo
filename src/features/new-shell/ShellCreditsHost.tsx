import React, { FC } from 'react';
import { useNavigate } from 'react-router-dom';
import { CreditManagementPage } from '../../pages/CreditManagementPage';
import { Platform } from '../../types';
import { PLATFORM_TO_VIEW } from './ShellStudioHost';

export const ShellCreditsHost: FC = () => {
    const navigate = useNavigate();

    return (
        <CreditManagementPage
            homePath="/app/today"
            onPlatformChange={(next: Platform) => {
                const nextView = PLATFORM_TO_VIEW[next];
                if (nextView) navigate(`/app/create/${nextView}`);
            }}
        />
    );
};

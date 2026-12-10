import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';

export const IDEA_REMINDER_ID = 2101;
export const STREAK_REMINDER_ID = 2102;
const CHANNEL_ID = 'crevo-reminders';

export function isNativeNotificationsAvailable(): boolean {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('LocalNotifications');
}

export interface ReminderScheduleResult {
    ok: boolean;
    reason?: 'unavailable' | 'denied' | 'error';
}

export async function scheduleDailyAppReminders(): Promise<ReminderScheduleResult> {
    if (!isNativeNotificationsAvailable()) return { ok: false, reason: 'unavailable' };
    try {
        const current = await LocalNotifications.checkPermissions();
        let display = current.display;
        if (display !== 'granted') {
            const requested = await LocalNotifications.requestPermissions();
            display = requested.display;
        }
        if (display !== 'granted') return { ok: false, reason: 'denied' };

        try {
            await LocalNotifications.createChannel({
                id: CHANNEL_ID,
                name: 'Daily ideas & streak',
                description: 'Morning idea nudge and evening streak reminder.',
                importance: 4,
                visibility: 1,
            });
        } catch {
            // Channel already exists or is unsupported on this platform.
        }

        await LocalNotifications.cancel({
            notifications: [{ id: IDEA_REMINDER_ID }, { id: STREAK_REMINDER_ID }],
        });

        const notifications = [
            {
                id: IDEA_REMINDER_ID,
                title: 'Your ideas for today are ready ✨',
                body: 'Open Crevo — today’s post idea is picked for you. One tap to make it.',
                channelId: CHANNEL_ID,
                smallIcon: 'ic_stat_crevo',
                schedule: { on: { hour: 9, minute: 0 }, repeats: true, allowWhileIdle: true },
            },
            {
                id: STREAK_REMINDER_ID,
                title: 'Keep your streak alive 🔥',
                body: 'Evening check-in: one quick post today keeps it going.',
                channelId: CHANNEL_ID,
                smallIcon: 'ic_stat_crevo',
                schedule: { on: { hour: 19, minute: 0 }, repeats: true, allowWhileIdle: true },
            },
        ];

        try {
            await LocalNotifications.schedule({ notifications });
        } catch {
            // Exact alarms are blocked on some Android 12+ devices; fall back to inexact repeats.
            await LocalNotifications.schedule({
                notifications: notifications.map((n) => ({
                    ...n,
                    schedule: { on: n.schedule.on, repeats: true },
                })),
            });
        }
        return { ok: true };
    } catch (err) {
        console.warn('Could not schedule daily app reminders:', err);
        return { ok: false, reason: 'error' };
    }
}

export async function cancelDailyAppReminders(): Promise<void> {
    if (!isNativeNotificationsAvailable()) return;
    try {
        await LocalNotifications.cancel({
            notifications: [{ id: IDEA_REMINDER_ID }, { id: STREAK_REMINDER_ID }],
        });
    } catch {
        // Nothing scheduled or plugin unavailable.
    }
}

export async function addNotificationTapHandler(onTap: () => void): Promise<() => void> {
    if (!isNativeNotificationsAvailable()) return () => {};
    try {
        const handle = await LocalNotifications.addListener('localNotificationActionPerformed', () => onTap());
        return () => {
            handle.remove().catch(() => {});
        };
    } catch {
        return () => {};
    }
}

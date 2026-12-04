/**
 * Stripe Payment Service (Express + MongoDB API)
 * Handles Stripe Checkout session creation and payment processing
 */

import { loadStripe, Stripe } from '@stripe/stripe-js';
import { apiRequest, getAuthToken } from '../../lib/api';
import { isNativeApp } from '../../lib/capacitor';

let stripePromise: Promise<Stripe | null> | null = null;

export function getStripe(): Promise<Stripe | null> {
    if (!stripePromise) {
        const publishableKey =
            import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY ||
            import.meta.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ||
            (import.meta.env as any).STRIPE_PUBLISHABLE_KEY;

        if (!publishableKey) {
            console.error('Stripe publishable key not found in environment variables');
            return Promise.resolve(null);
        }
        stripePromise = loadStripe(publishableKey);
    }
    return stripePromise;
}

export async function redirectToCheckout(priceId: string): Promise<void> {
    if (isNativeApp()) {
        throw new Error('In-app purchases are not available in this Android build. Existing account credits sync automatically.');
    }
    try {
        if (!getAuthToken()) {
            throw new Error('Please sign in to purchase credits');
        }

        const data = await apiRequest<{ sessionId?: string; url?: string }>('/api/stripe/create-checkout-session', {
            method: 'POST',
            body: JSON.stringify({ priceId }),
        });

        if (data.url) {
            window.location.href = data.url;
        } else if (data.sessionId) {
            window.location.href = `https://checkout.stripe.com/c/pay/${data.sessionId}`;
        } else {
            throw new Error('Invalid response from checkout server. No session ID or URL provided.');
        }
    } catch (error: any) {
        console.error('Error redirecting to checkout:', error);
        throw error;
    }
}

export async function openBillingPortal(): Promise<void> {
    if (isNativeApp()) {
        throw new Error('Subscription management is not available in this Android build.');
    }
    if (!getAuthToken()) {
        throw new Error('Please sign in to manage your subscription');
    }

    const data = await apiRequest<{ url?: string }>('/api/stripe/create-portal-session', {
        method: 'POST',
    });

    if (data.url) {
        window.location.href = data.url;
    } else {
        throw new Error('Could not open Stripe billing portal.');
    }
}

export async function getCreditPackByPriceId(priceId: string) {
    try {
        return await apiRequest(`/api/credit-packs/${encodeURIComponent(priceId)}`);
    } catch (error) {
        console.error('Exception fetching credit pack:', error);
        return null;
    }
}

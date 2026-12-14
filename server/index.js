import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { execFile, execFileSync, spawn } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import Stripe from 'stripe';

import {
    User,
    UserCredits,
    CreditTransaction,
    CreditUsage,
    CreditPack,
    Payment,
    RepurposedVideo,
    ViralClip,
    MLAnalysis,
    RepurposeJob,
    NewsletterSubscriber,
    FreeTrialUsage,
    UserWork,
    PostedDay,
    LaunchPack,
    CarouselDeck,
    AffiliateClick,
    AffiliateCommission,
} from './models.js';
import { signToken, requireAuth } from './authMiddleware.js';
import jwt from 'jsonwebtoken';
import { generateWithOpenRouter } from './openrouter.js';
import { getLiveTrendRadar, resolvePinterestPinImage } from './trendRadar.js';
import { generateWithFal, generateTextWithFal, hasFalKey, isFalModel, isFalUpscaleModel, transcribeAudioWithFal } from './fal.js';
import { scoreRetouchCandidates } from './retouchMetrics.js';
import {
    analyzeVideoSignals,
    extractSmartPosterFrame,
    planShotAwareFaceFraming,
    buildSmartReframeFilterParts,
    computeExactCropX,
    detectSplitPodcastCenters,
} from './videoSignals.js';
import {
    sendWelcomeEmail,
    sendOnboardingDay2Email,
    sendOnboardingDay5Email,
    sendAdminNewSignupAlert,
    sendPasswordResetEmail,
    sendPasswordChangedEmail,
    sendPaymentReceiptEmail,
    sendAdminNewSaleAlert,
    sendSubscriptionCancelledEmail,
    sendAdminSubscriptionCancelledAlert,
    sendBonusCreditsEmail,
    sendNewsletterWelcomeEmail,
    sendOpenRouterLowBalanceAlert,
    sendClipsReadyEmail,
    sendAffiliateCommissionEmail,
} from './emailService.js';
import {
    listMailMessages,
    getMailMessage,
    deleteMailMessage,
    sendMailMessage,
} from './mailbuxService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// Load .env.local first (overrides), then .env
dotenv.config({ path: path.join(rootDir, '.env.local') });
dotenv.config({ path: path.join(rootDir, '.env') });

const PORT = Number(process.env.API_PORT || process.env.PORT || 4000);
const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_DB_NAME = process.env.MONGODB_DB_NAME || 'revo3';

const stripeSecretKey = process.env.STRIPE_SECRET_KEY || '';
const stripe = stripeSecretKey ? new Stripe(stripeSecretKey) : null;

const app = express();
app.set('trust proxy', 1);

app.use(
    cors({
        origin: true,
        credentials: true,
    })
);

// Stripe webhook needs raw body before express.json()
const processedStripeEvents = new Set();

app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    if (!stripe) {
        return res.status(500).json({ error: 'Stripe is not configured on the server' });
    }

    const sig = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    let event;
    try {
        if (webhookSecret) {
            if (!sig) {
                return res.status(400).send('Webhook Error: missing stripe-signature');
            }
            event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
        } else {
            // Only reachable when the deployment has no webhook secret configured.
            event = JSON.parse(req.body.toString('utf8'));
        }
    } catch (err) {
        console.error('Stripe webhook signature verification failed:', err.message);
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    if (event.type === 'checkout.session.completed') {
        const session = event.data.object;
        const userId = session.metadata?.user_id || session.client_reference_id;
        const credits = Number(session.metadata?.credits || 0);
        const packName = session.metadata?.pack_name || `${credits} Credits`;
        const isSubscription = session.mode === 'subscription' || session.metadata?.billing_mode === 'subscription';

        if (userId && credits > 0) {
            try {
                // Stripe retries deliveries: never grant the same checkout twice.
                const alreadyGranted =
                    processedStripeEvents.has(session.id) ||
                    Boolean(await Payment.exists({ stripe_session_id: session.id })) ||
                    Boolean(
                        await CreditTransaction.exists({
                            reference_id: session.id,
                            transaction_type: 'purchase',
                        })
                    );
                if (alreadyGranted) {
                    return res.json({ received: true, duplicate: true });
                }
                processedStripeEvents.add(session.id);

                await UserCredits.findOneAndUpdate(
                    { user_id: userId },
                    { $inc: { balance: credits, total_earned: credits } },
                    { upsert: true, new: true }
                );

                await CreditTransaction.create({
                    user_id: userId,
                    amount: credits,
                    transaction_type: 'purchase',
                    description: isSubscription
                        ? `Subscribed to ${packName} (+${credits} credits)`
                        : `Purchased ${credits} credits (${packName})`,
                    reference_id: session.id,
                    metadata: session.metadata || {},
                });

                await Payment.create({
                    user_id: userId,
                    stripe_session_id: session.id,
                    amount_cents: session.amount_total || 0,
                    credits,
                    credits_purchased: credits,
                    status: 'completed',
                    metadata: { pack_name: packName, mode: isSubscription ? 'subscription' : 'payment' },
                    credit_packs: {
                        name: packName,
                        credits,
                        price_cents: session.amount_total || 0,
                    },
                });

                const customerEmail = session.customer_details?.email || session.customer_email;
                if (userId && (session.amount_total || 0) > 0) {
                    recordAffiliateCommissionForPayment({
                        buyerUserId: userId,
                        stripePaymentId: session.id,
                        amountCents: session.amount_total || 0,
                        planName: packName,
                    }).catch(() => {});
                }
                if (customerEmail) {
                    sendPaymentReceiptEmail({
                        toEmail: customerEmail,
                        packName,
                        amountCents: session.amount_total || 0,
                        credits,
                        isSubscription,
                        isRenewal: false,
                    }).catch(() => {});
                    sendAdminNewSaleAlert({
                        customerEmail,
                        packName,
                        amountCents: session.amount_total || 0,
                        credits,
                        isSubscription,
                        isRenewal: false,
                    }).catch(() => {});
                }
            } catch (err) {
                processedStripeEvents.delete(event.data?.object?.id || '');
                console.error('Failed to process completed checkout session:', err);
            }
        }
    } else if (event.type === 'invoice.paid') {
        const invoice = event.data.object;
        // Only credit monthly renewals (initial checkout is already credited in checkout.session.completed)
        if (invoice.billing_reason === 'subscription_cycle') {
            try {
                const customerEmail = String(invoice.customer_email || '').trim().toLowerCase();
                const priceId = invoice.lines?.data?.[0]?.price?.id || '';
                const user = customerEmail ? await User.findOne({ email: customerEmail }) : null;
                const pack = priceId ? await CreditPack.findOne({ stripe_price_id: priceId }).lean() : null;
                const amountCents = Number(invoice.amount_paid || 0);
                const credits = pack?.credits || (amountCents >= 9000 ? 1000 : amountCents >= 2500 ? 200 : 50);
                const packName = pack?.name || (amountCents >= 9000 ? 'Enterprise Plan' : 'Pro Plan');

                if (user && credits > 0) {
                    const alreadyGranted =
                        processedStripeEvents.has(invoice.id) ||
                        Boolean(await Payment.exists({ stripe_session_id: invoice.id })) ||
                        Boolean(
                            await CreditTransaction.exists({
                                reference_id: invoice.id,
                                transaction_type: 'purchase',
                            })
                        );
                    if (alreadyGranted) {
                        return res.json({ received: true, duplicate: true });
                    }
                    processedStripeEvents.add(invoice.id);

                    const userId = user._id.toString();
                    await UserCredits.findOneAndUpdate(
                        { user_id: userId },
                        { $inc: { balance: credits, total_earned: credits } },
                        { upsert: true, new: true }
                    );
                    await CreditTransaction.create({
                        user_id: userId,
                        amount: credits,
                        transaction_type: 'purchase',
                        description: `Monthly subscription renewal — ${packName} (+${credits} credits)`,
                        reference_id: invoice.id,
                    });
                    await Payment.create({
                        user_id: userId,
                        stripe_session_id: invoice.id,
                        amount_cents: amountCents,
                        credits,
                        credits_purchased: credits,
                        status: 'completed',
                        metadata: { pack_name: packName, mode: 'subscription_renewal' },
                    });

                    recordAffiliateCommissionForPayment({
                        buyerUserId: userId,
                        stripePaymentId: invoice.id,
                        amountCents,
                        planName: packName,
                    }).catch(() => {});

                    sendPaymentReceiptEmail({
                        toEmail: user.email,
                        packName,
                        amountCents,
                        credits,
                        isSubscription: true,
                        isRenewal: true,
                    }).catch(() => {});
                    sendAdminNewSaleAlert({
                        customerEmail: user.email,
                        packName,
                        amountCents,
                        credits,
                        isSubscription: true,
                        isRenewal: true,
                    }).catch(() => {});
                }
            } catch (err) {
                processedStripeEvents.delete(event.data?.object?.id || '');
                console.error('Failed to process subscription renewal invoice:', err);
            }
        }
    } else if (event.type === 'customer.subscription.deleted') {
        try {
            const sub = event.data.object;
            const customerId = sub.customer;
            let customerEmail = '';
            if (customerId && stripe) {
                const customer = await stripe.customers.retrieve(String(customerId));
                if (customer && !customer.deleted && customer.email) {
                    customerEmail = customer.email;
                }
            }
            const priceId = sub.items?.data?.[0]?.price?.id || '';
            const pack = priceId ? await CreditPack.findOne({ stripe_price_id: priceId }).lean() : null;
            const packName = pack?.name || 'Crevo AI Subscription';

            if (customerEmail) {
                sendSubscriptionCancelledEmail(customerEmail, packName).catch(() => {});
                sendAdminSubscriptionCancelledAlert(customerEmail, packName).catch(() => {});
            }
        } catch (err) {
            console.error('Failed to process subscription cancellation webhook:', err);
        }
    }

    return res.json({ received: true });
});

app.use(express.json({ limit: '25mb' }));

const formatUser = (user) => ({
    id: user._id.toString(),
    email: user.email,
    created_at: user.created_at ? new Date(user.created_at).toISOString() : new Date().toISOString(),
});

// Health check
app.get('/api/health', (_req, res) => {
    const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
    res.json({
        ok: mongoose.connection.readyState === 1,
        database: states[mongoose.connection.readyState] || 'unknown',
        videoQueue: {
            active: activeVideoJobs,
            queued: videoJobQueue.length,
            maxConcurrent: MAX_CONCURRENT_VIDEO_JOBS,
        },
    });
});

// ==================== ANTI-ABUSE HELPERS ====================

const DISPOSABLE_EMAIL_DOMAINS = new Set([
    'mailinator.com', 'guerrillamail.com', 'guerrillamailblock.com', 'sharklasers.com',
    'tempmail.com', 'temp-mail.org', 'temp-mail.io', '10minutemail.com', '10minutemail.net',
    'yopmail.com', 'yopmail.fr', 'trashmail.com', 'dispostable.com', 'getnada.com',
    'mohmal.com', 'fakeinbox.com', 'throwawaymail.com', 'maildrop.cc', 'mintemail.com',
    'emailondeck.com', 'burnermail.io', 'grr.la', 'mailnesia.com', 'spamgourmet.com',
]);

function getClientIp(req) {
    // `trust proxy` is set to 1, so req.ip is the address Caddy saw as the peer.
    // The raw X-Forwarded-For header is client-controllable and must not be trusted.
    return req.ip || req.socket?.remoteAddress || 'unknown';
}

function getClientFingerprint(req) {
    const fp = req.headers['x-client-fp'];
    if (typeof fp !== 'string') return '';
    return fp.trim().slice(0, 64).replace(/[^a-zA-Z0-9_-]/g, '');
}

function normalizeCanonicalEmail(email) {
    const lower = String(email || '').trim().toLowerCase();
    const parts = lower.split('@');
    if (parts.length !== 2) return lower;
    let [local, domain] = parts;
    if (domain === 'googlemail.com') domain = 'gmail.com';
    // Strip +alias tags (e.g. user+1@gmail.com -> user@gmail.com)
    const plusIdx = local.indexOf('+');
    if (plusIdx !== -1) local = local.slice(0, plusIdx);
    // Gmail ignores dots in the local part
    if (domain === 'gmail.com') {
        local = local.replace(/\./g, '');
    }
    return `${local}@${domain}`;
}

function isDisposableEmail(email) {
    const domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
    return DISPOSABLE_EMAIL_DOMAINS.has(domain);
}

// ==================== AUTH ROUTES ====================

app.post('/api/auth/signup', async (req, res) => {
    try {
        const { email, password } = req.body || {};

        if (!email || typeof email !== 'string' || !email.includes('@')) {
            return res.status(400).json({ error: 'Please provide a valid email address.' });
        }
        if (!password || typeof password !== 'string' || password.length < 6) {
            return res.status(400).json({ error: 'Password must be at least 6 characters.' });
        }

        const normalizedEmail = email.trim().toLowerCase();
        if (isDisposableEmail(normalizedEmail)) {
            return res.status(400).json({ error: 'Disposable or temporary email addresses are not allowed. Please use a permanent email.' });
        }

        const canonicalEmail = normalizeCanonicalEmail(normalizedEmail);
        const existing = await User.findOne({
            $or: [{ email: normalizedEmail }, { canonicalEmail }],
        });
        if (existing) {
            return res.status(409).json({ error: 'An account with this email already exists. Please sign in instead.' });
        }

        const signupIp = getClientIp(req);
        const deviceFingerprint = getClientFingerprint(req);
        const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

        // Block creating multiple free accounts on the SAME device just by changing email
        if (deviceFingerprint) {
            const existingDeviceAccount = await User.countDocuments({
                deviceFingerprint,
                created_at: { $gte: thirtyDaysAgo },
            });
            if (existingDeviceAccount >= 1) {
                return res.status(429).json({
                    error: 'A free account was already created on this device. Please sign in to your existing account.',
                });
            }
        }

        // Allow coworkers/family on the same Wi-Fi IP using DIFFERENT devices (office safety cap: 10 per 30 days)
        if (signupIp && signupIp !== 'unknown') {
            const recentIpSignups = await User.countDocuments({
                signupIp,
                created_at: { $gte: thirtyDaysAgo },
            });
            if (recentIpSignups >= 10) {
                return res.status(429).json({
                    error: 'Account creation limit reached for this network. Please sign in to your existing account.',
                });
            }
        }

        const referrer = await resolveValidReferrer(req.body?.referralCode, normalizedEmail, deviceFingerprint);
        const passwordHash = await bcrypt.hash(password, 10);
        const user = await User.create({
            email: normalizedEmail,
            canonicalEmail,
            signupIp,
            deviceFingerprint,
            passwordHash,
            ...(referrer
                ? {
                      referred_by_code: referrer.affiliate_code,
                      referred_by_user_id: referrer._id.toString(),
                      referred_at: new Date(),
                  }
                : {}),
        });

        const STARTER_FREE_CREDITS = 6;
        await UserCredits.create({
            user_id: user._id.toString(),
            balance: STARTER_FREE_CREDITS,
            total_earned: STARTER_FREE_CREDITS,
            total_spent: 0,
        });
        await CreditTransaction.create({
            user_id: user._id.toString(),
            amount: STARTER_FREE_CREDITS,
            transaction_type: 'bonus',
            description: 'Welcome starter credits (6 free credits)',
        }).catch(() => {});

        const token = signToken(user);

        // Fire-and-forget Welcome Email to user + New Signup Alert to Admin
        sendWelcomeEmail(normalizedEmail).catch(() => {});
        sendAdminNewSignupAlert(normalizedEmail, signupIp).catch(() => {});

        return res.status(201).json({
            user: formatUser(user),
            token,
        });
    } catch (err) {
        console.error('Signup error:', err);
        if (err.code === 11000) {
            return res.status(409).json({ error: 'An account with this email already exists.' });
        }
        return res.status(500).json({ error: 'Failed to create account. Please try again.' });
    }
});

app.post('/api/auth/login', async (req, res) => {
    try {
        const { email, password } = req.body || {};
        if (!email || !password) {
            return res.status(400).json({ error: 'Email and password are required.' });
        }

        const normalizedEmail = String(email).trim().toLowerCase();
        const user = await User.findOne({ email: normalizedEmail });
        if (!user) {
            return res.status(401).json({ error: 'Invalid login credentials' });
        }

        const valid = await bcrypt.compare(String(password), user.passwordHash);
        if (!valid) {
            return res.status(401).json({ error: 'Invalid login credentials' });
        }

        const token = signToken(user);
        return res.json({
            user: formatUser(user),
            token,
        });
    } catch (err) {
        console.error('Login error:', err);
        return res.status(500).json({ error: 'Failed to sign in. Please try again.' });
    }
});

app.get('/api/auth/google/config', (_req, res) => {
    const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    return res.json({
        enabled: Boolean(clientId),
        clientId: clientId || null,
    });
});

// Mobile Native App Google Sign-In Bridge (runs in Chrome Custom Tab on authorized https://crevo.app origin,
// then hands our signed Crevo JWT back to the Android app via crevo://auth?token=...)
app.get('/api/auth/google/mobile-start', (req, res) => {
    const clientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
    const referralCode = String(req.query?.ref || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
    if (!clientId) {
        return res.status(503).send('Google Sign-In is not configured.');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Sign in to Crevo AI</title>
  <script src="https://accounts.google.com/gsi/client" async defer></script>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100dvh;
      font-family: Inter, system-ui, -apple-system, sans-serif;
      background: linear-gradient(160deg, #1b092e 0%, #42126b 55%, #6d28d9 100%);
      color: #ffffff;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      width: 100%;
      max-width: 380px;
      background: #ffffff;
      color: #111827;
      border-radius: 22px;
      padding: 30px 24px;
      text-align: center;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
    }
    .logo {
      width: 64px;
      height: 64px;
      border-radius: 16px;
      margin: 0 auto 14px;
      display: block;
    }
    h1 { margin: 0 0 6px; font-size: 22px; font-weight: 800; color: #111827; }
    p { margin: 0 0 22px; font-size: 13.5px; color: #6b7280; line-height: 1.45; }
    #gbtn { display: flex; justify-content: center; min-height: 46px; }
    #status { margin-top: 16px; font-size: 13px; font-weight: 600; color: #571c86; min-height: 20px; }
    #err { margin-top: 12px; font-size: 13px; font-weight: 600; color: #dc2626; display: none; }
    .return-btn {
      display: none;
      margin-top: 16px;
      width: 100%;
      padding: 13px 16px;
      border-radius: 12px;
      background: #571c86;
      color: #ffffff;
      font-size: 15px;
      font-weight: 800;
      text-decoration: none;
    }
  </style>
</head>
<body>
  <div class="card">
    <img src="/icon-192.png" alt="Crevo AI" class="logo" />
    <h1>Continue to Crevo AI</h1>
    <p>Choose your Google account below to sign right into the Crevo AI app.</p>
    <div id="gbtn"></div>
    <div id="status">Loading Google Sign-In...</div>
    <div id="err"></div>
    <a id="returnBtn" class="return-btn" href="#">Open Crevo AI App</a>
  </div>
  <script>
    var CLIENT_ID = ${JSON.stringify(clientId)};
    var REF_CODE = ${JSON.stringify(referralCode)};
    var statusEl = document.getElementById('status');
    var errEl = document.getElementById('err');
    var returnBtn = document.getElementById('returnBtn');

    function showError(msg) {
      statusEl.textContent = '';
      errEl.textContent = msg;
      errEl.style.display = 'block';
    }

    async function handleCredential(response) {
      if (!response || !response.credential) {
        showError('Google did not return a sign-in token. Please tap the button again.');
        return;
      }
      errEl.style.display = 'none';
      statusEl.textContent = 'Signing you in...';
      try {
        var payload = { credential: response.credential };
        if (REF_CODE) payload.referralCode = REF_CODE;
        var res = await fetch('/api/auth/google', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        var data = await res.json();
        if (!res.ok || !data.token) {
          throw new Error(data.error || 'Could not complete Google Sign-In.');
        }
        var deepLink = 'crevo://auth?token=' + encodeURIComponent(data.token) + '&new=' + (data.isNewUser ? '1' : '0');
        statusEl.textContent = 'Signed in! Returning to Crevo AI...';
        returnBtn.href = deepLink;
        returnBtn.style.display = 'block';
        window.location.href = deepLink;
      } catch (e) {
        showError(e.message || 'Sign-in failed. Please try again.');
      }
    }

    function initGoogle() {
      if (!window.google || !window.google.accounts || !window.google.accounts.id) {
        setTimeout(initGoogle, 120);
        return;
      }
      statusEl.textContent = '';
      window.google.accounts.id.initialize({
        client_id: CLIENT_ID,
        callback: handleCredential,
        auto_select: false
      });
      window.google.accounts.id.renderButton(document.getElementById('gbtn'), {
        type: 'standard',
        theme: 'filled_blue',
        size: 'large',
        text: 'continue_with',
        shape: 'pill',
        width: 280
      });
      try { window.google.accounts.id.prompt(); } catch (_) {}
    }

    window.addEventListener('load', initGoogle);
  </script>
</body>
</html>`);
});

app.post('/api/auth/google', async (req, res) => {
    try {
        const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
        if (!googleClientId) {
            return res.status(503).json({ error: 'Google Sign-In is not configured on the server.' });
        }

        const credential = String(req.body?.credential || '').trim();
        if (!credential) {
            return res.status(400).json({ error: 'Missing Google credential token.' });
        }

        // Verify Google ID token with Google's tokeninfo endpoint over HTTPS
        const verifyRes = await fetch(
            `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`
        );
        if (!verifyRes.ok) {
            return res.status(401).json({ error: 'Invalid or expired Google sign-in token. Please try again.' });
        }

        const payload = await verifyRes.json();
        const isAudValid = payload?.aud === googleClientId;
        const isEmailVerified = payload?.email_verified === true || payload?.email_verified === 'true';
        const rawEmail = String(payload?.email || '').trim().toLowerCase();

        if (!isAudValid || !isEmailVerified || !rawEmail || !rawEmail.includes('@')) {
            return res.status(401).json({ error: 'Google account verification failed.' });
        }

        const canonicalEmail = normalizeCanonicalEmail(rawEmail);
        let user = await User.findOne({
            $or: [{ email: rawEmail }, { canonicalEmail }],
        });

        let isNewUser = false;
        if (!user) {
            if (isDisposableEmail(rawEmail)) {
                return res.status(400).json({ error: 'Disposable email addresses are not allowed.' });
            }

            const signupIp = getClientIp(req);
            const deviceFingerprint = getClientFingerprint(req);
            const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

            if (deviceFingerprint) {
                const existingDeviceAccount = await User.countDocuments({
                    deviceFingerprint,
                    created_at: { $gte: thirtyDaysAgo },
                });
                if (existingDeviceAccount >= 1) {
                    return res.status(429).json({
                        error: 'A free account was already created on this device. Please sign in with your existing account.',
                    });
                }
            }

            if (signupIp && signupIp !== 'unknown') {
                const recentIpSignups = await User.countDocuments({
                    signupIp,
                    created_at: { $gte: thirtyDaysAgo },
                });
                if (recentIpSignups >= 10) {
                    return res.status(429).json({
                        error: 'Account creation limit reached for this network. Please sign in to your existing account.',
                    });
                }
            }

            const referrer = await resolveValidReferrer(req.body?.referralCode, rawEmail, deviceFingerprint);
            const randomSecret = crypto.randomBytes(32).toString('hex');
            const passwordHash = await bcrypt.hash(randomSecret, 10);
            user = await User.create({
                email: rawEmail,
                canonicalEmail,
                signupIp,
                deviceFingerprint,
                passwordHash,
                ...(referrer
                    ? {
                          referred_by_code: referrer.affiliate_code,
                          referred_by_user_id: referrer._id.toString(),
                          referred_at: new Date(),
                      }
                    : {}),
            });

            const STARTER_FREE_CREDITS = 6;
            await UserCredits.create({
                user_id: user._id.toString(),
                balance: STARTER_FREE_CREDITS,
                total_earned: STARTER_FREE_CREDITS,
                total_spent: 0,
            });
            await CreditTransaction.create({
                user_id: user._id.toString(),
                amount: STARTER_FREE_CREDITS,
                transaction_type: 'bonus',
                description: 'Welcome starter credits (6 free credits)',
            }).catch(() => {});

            isNewUser = true;
            sendWelcomeEmail(rawEmail).catch(() => {});
            sendAdminNewSignupAlert(rawEmail, signupIp).catch(() => {});
        }

        const token = signToken(user);
        return res.json({
            user: formatUser(user),
            token,
            isNewUser,
        });
    } catch (err) {
        console.error('Google auth error:', err);
        return res.status(500).json({ error: 'Failed to sign in with Google. Please try again.' });
    }
});

app.post('/api/auth/forgot-password', async (req, res) => {
    try {
        const email = String(req.body?.email || '').trim().toLowerCase();
        if (!email || !email.includes('@')) {
            return res.status(400).json({ error: 'Please enter a valid email address.' });
        }

        const canonicalEmail = normalizeCanonicalEmail(email);
        const user = await User.findOne({ $or: [{ email }, { canonicalEmail }] });

        if (user) {
            const rawToken = crypto.randomBytes(32).toString('hex');
            const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
            user.resetPasswordTokenHash = tokenHash;
            user.resetPasswordExpiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
            await user.save();

            const baseUrl = (process.env.FRONTEND_URL || 'https://crevo.app').replace(/\/$/, '');
            const resetUrl = `${baseUrl}/reset-password?token=${rawToken}`;
            await sendPasswordResetEmail(user.email, resetUrl);
        }

        return res.json({
            ok: true,
            message: 'If an account exists with that email, a password reset link has been sent.',
        });
    } catch (err) {
        console.error('Forgot password error:', err);
        return res.status(500).json({ error: 'Failed to process password reset request.' });
    }
});

app.post('/api/auth/reset-password', async (req, res) => {
    try {
        const token = String(req.body?.token || '').trim();
        const password = String(req.body?.password || '');

        if (!token || token.length < 32) {
            return res.status(400).json({ error: 'Invalid or missing password reset token.' });
        }
        if (password.length < 6) {
            return res.status(400).json({ error: 'New password must be at least 6 characters.' });
        }

        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        const user = await User.findOne({
            resetPasswordTokenHash: tokenHash,
            resetPasswordExpiresAt: { $gt: new Date() },
        });

        if (!user) {
            return res.status(400).json({ error: 'This reset link is invalid or has expired. Please request a new one.' });
        }

        user.passwordHash = await bcrypt.hash(password, 10);
        user.resetPasswordTokenHash = null;
        user.resetPasswordExpiresAt = null;
        await user.save();

        sendPasswordChangedEmail(user.email).catch(() => {});

        return res.json({
            ok: true,
            message: 'Password updated successfully! You can now sign in.',
        });
    } catch (err) {
        console.error('Reset password error:', err);
        return res.status(500).json({ error: 'Failed to reset password.' });
    }
});

app.get('/api/auth/me', requireAuth, async (req, res) => {
    try {
        const user = await User.findById(req.user.id);
        if (!user) {
            return res.status(404).json({ error: 'User not found' });
        }
        return res.json({ user: formatUser(user) });
    } catch (err) {
        console.error('Get current user error:', err);
        return res.status(500).json({ error: 'Failed to fetch user profile' });
    }
});

app.patch('/api/auth/profile', requireAuth, async (req, res) => {
    try {
        const { email, password } = req.body || {};
        const user = await User.findById(req.user.id);
        if (!user) {
            return res.status(404).json({ error: 'User not found' });
        }

        if (email) {
            const normalizedEmail = String(email).trim().toLowerCase();
            if (!normalizedEmail.includes('@')) {
                return res.status(400).json({ error: 'Please provide a valid email address.' });
            }
            const conflict = await User.findOne({ email: normalizedEmail, _id: { $ne: user._id } });
            if (conflict) {
                return res.status(409).json({ error: 'That email is already in use.' });
            }
            user.email = normalizedEmail;
        }

        if (password) {
            if (String(password).length < 6) {
                return res.status(400).json({ error: 'Password must be at least 6 characters.' });
            }
            user.passwordHash = await bcrypt.hash(String(password), 10);
        }

        await user.save();
        const token = signToken(user);
        return res.json({ user: formatUser(user), token });
    } catch (err) {
        console.error('Update profile error:', err);
        return res.status(500).json({ error: 'Failed to update profile' });
    }
});

// Permanent account deletion (required by Google Play Store user data policy)
app.delete('/api/auth/account', requireAuth, async (req, res) => {
    try {
        const userId = String(req.user.id);
        const works = await UserWork.find({ user_id: userId }).lean();
        for (const w of works) {
            if (w.file_name) {
                const fullPath = path.join(LIBRARY_DIR, path.basename(w.file_name));
                fs.promises.unlink(fullPath).catch(() => {});
            }
        }
        await Promise.all([
            UserWork.deleteMany({ user_id: userId }),
            UserCredits.deleteMany({ user_id: userId }),
            CreditTransaction.deleteMany({ user_id: userId }),
            CreditUsage.deleteMany({ user_id: userId }),
            RepurposeJob.deleteMany({ user_id: userId }),
            User.deleteOne({ _id: userId }),
        ]);
        return res.json({ ok: true, message: 'Account permanently deleted.' });
    } catch (err) {
        console.error('Delete account error:', err);
        return res.status(500).json({ error: 'Failed to delete account' });
    }
});

// ==================== CREDITS & PAYMENTS ROUTES ====================

app.get('/api/credits', requireAuth, async (req, res) => {
    try {
        let credits = await UserCredits.findOne({ user_id: req.user.id }).lean();
        if (!credits) {
            credits = await UserCredits.create({
                user_id: req.user.id,
                balance: 0,
                total_earned: 0,
                total_spent: 0,
            });
        }
        return res.json({
            balance: credits.balance,
            total_earned: credits.total_earned,
            total_spent: credits.total_spent,
        });
    } catch (err) {
        console.error('Get credits error:', err);
        return res.status(500).json({ error: 'Failed to fetch credits' });
    }
});

app.post('/api/credits/deduct', requireAuth, async (req, res) => {
    try {
        const { feature, amount, metadata } = req.body || {};
        const creditsToDeduct = Number(amount || 0);
        if (creditsToDeduct <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid credit amount' });
        }

        const updated = await UserCredits.findOneAndUpdate(
            { user_id: req.user.id, balance: { $gte: creditsToDeduct } },
            { $inc: { balance: -creditsToDeduct, total_spent: creditsToDeduct } },
            { new: true }
        );

        if (!updated) {
            return res.status(400).json({ success: false, error: 'Insufficient credits' });
        }

        const tx = await CreditTransaction.create({
            user_id: req.user.id,
            amount: -creditsToDeduct,
            transaction_type: 'usage',
            description: `Used ${creditsToDeduct} credits for ${feature || 'generation'}`,
            metadata: metadata || {},
        });

        const featureTypeMap = {
            'improve thumbnail': 'thumbnail',
            'youtube thumbnail': 'thumbnail',
            'podcast cover': 'thumbnail',
            'tiktok cover': 'thumbnail',
            'twitter card': 'thumbnail',
            'content repurpose': 'repurpose',
            'video generation': 'video_generation',
            'image generation': 'image_generation',
        };
        const featureType = featureTypeMap[String(feature || '').toLowerCase()] || 'premium';

        await CreditUsage.create({
            user_id: req.user.id,
            transaction_id: tx._id.toString(),
            feature_type: featureType,
            feature_id: metadata?.feature_id || null,
            credits_used: creditsToDeduct,
            platform: metadata?.platform || null,
            metadata: metadata || {},
        });

        return res.json({
            success: true,
            transaction_id: tx._id.toString(),
            balance: updated.balance,
            total_earned: updated.total_earned,
            total_spent: updated.total_spent,
        });
    } catch (err) {
        console.error('Deduct credits error:', err);
        return res.status(500).json({ success: false, error: 'Failed to deduct credits' });
    }
});

// Credits are only minted by the Stripe webhook or the owner-only admin route.
// This endpoint used to trust any logged-in user's `amount`, allowing unlimited free credits.
app.post('/api/credits/add', requireAdmin, async (req, res) => {
    try {
        const { amount, description, referenceId, metadata } = req.body || {};
        const creditsToAdd = Number(amount || 0);
        if (creditsToAdd <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid credit amount' });
        }

        const updated = await UserCredits.findOneAndUpdate(
            { user_id: req.user.id },
            { $inc: { balance: creditsToAdd, total_earned: creditsToAdd } },
            { upsert: true, new: true }
        );

        await CreditTransaction.create({
            user_id: req.user.id,
            amount: creditsToAdd,
            transaction_type: 'purchase',
            description: description || `Added ${creditsToAdd} credits`,
            reference_id: referenceId || null,
            metadata: metadata || {},
        });

        return res.json({
            success: true,
            balance: updated.balance,
            total_earned: updated.total_earned,
            total_spent: updated.total_spent,
        });
    } catch (err) {
        console.error('Add credits error:', err);
        return res.status(500).json({ success: false, error: 'Failed to add credits' });
    }
});

app.get('/api/credits/usage', requireAuth, async (req, res) => {
    try {
        const limit = Math.min(Number(req.query.limit || 10), 100);
        const rows = await CreditUsage.find({ user_id: req.user.id })
            .sort({ created_at: -1 })
            .limit(limit)
            .lean();
        return res.json(rows);
    } catch (err) {
        console.error('Get credit usage error:', err);
        return res.status(500).json({ error: 'Failed to fetch credit usage' });
    }
});

app.get('/api/credits/transactions', requireAuth, async (req, res) => {
    try {
        const limit = Math.min(Number(req.query.limit || 20), 100);
        const rows = await CreditTransaction.find({ user_id: req.user.id })
            .sort({ created_at: -1 })
            .limit(limit)
            .lean();
        return res.json(rows.map((r) => ({ ...r, id: r._id.toString() })));
    } catch (err) {
        console.error('Get credit transactions error:', err);
        return res.status(500).json({ error: 'Failed to fetch credit transactions' });
    }
});

app.get('/api/payments/history', requireAuth, async (req, res) => {
    try {
        const limit = Math.min(Number(req.query.limit || 20), 100);
        const rows = await Payment.find({ user_id: req.user.id })
            .sort({ created_at: -1 })
            .limit(limit)
            .lean();
        return res.json(rows.map((r) => ({ ...r, id: r._id.toString() })));
    } catch (err) {
        console.error('Get payment history error:', err);
        return res.status(500).json({ error: 'Failed to fetch payment history' });
    }
});

app.get('/api/credit-packs/:priceId', async (req, res) => {
    try {
        const pack = await CreditPack.findOne({ stripe_price_id: req.params.priceId }).lean();
        if (!pack) {
            return res.status(404).json({ error: 'Credit pack not found' });
        }
        return res.json({ ...pack, id: pack._id.toString() });
    } catch (err) {
        console.error('Get credit pack error:', err);
        return res.status(500).json({ error: 'Failed to fetch credit pack' });
    }
});

app.post('/api/stripe/create-checkout-session', requireAuth, async (req, res) => {
    try {
        if (!stripe) {
            return res.status(500).json({
                error: 'Stripe is not configured on the server. Add STRIPE_SECRET_KEY to .env.local.',
            });
        }

        const { priceId } = req.body || {};
        if (!priceId) {
            return res.status(400).json({ error: 'priceId is required' });
        }

        const pack = await CreditPack.findOne({ stripe_price_id: priceId }).lean();
        const origin = req.headers.origin || process.env.FRONTEND_URL || 'https://crevo.app';

        // Auto-detect whether this Stripe Price is recurring (subscription) or one-time ($9 pay-as-you-go)
        let checkoutMode = 'payment';
        let stripePrice = null;
        try {
            stripePrice = await stripe.prices.retrieve(priceId);
            if (stripePrice?.type === 'recurring') {
                checkoutMode = 'subscription';
            }
        } catch (priceErr) {
            console.warn('Could not inspect Stripe price type, defaulting to payment:', priceErr?.message);
        }

        const resolvedCredits =
            pack?.credits ||
            Number(stripePrice?.metadata?.credits || 0) ||
            (stripePrice?.unit_amount >= 9000 ? 1000 : stripePrice?.unit_amount >= 2500 ? 200 : 50);

        const session = await stripe.checkout.sessions.create({
            mode: checkoutMode,
            customer_email: req.user.email,
            client_reference_id: req.user.id,
            allow_promotion_codes: true,
            line_items: [{ price: priceId, quantity: 1 }],
            success_url: `${origin}/dashboard/credits?payment=success&session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}/dashboard/credits?payment=cancelled`,
            metadata: {
                user_id: req.user.id,
                credits: String(resolvedCredits),
                pack_name: pack?.name || stripePrice?.nickname || (checkoutMode === 'subscription' ? 'Crevo AI Subscription' : 'Pay As You Go'),
                billing_mode: checkoutMode,
            },
        });

        return res.json({ sessionId: session.id, url: session.url });
    } catch (err) {
        console.error('Create checkout session error:', err);
        return res.status(500).json({ error: err.message || 'Failed to create checkout session' });
    }
});

app.post('/api/stripe/create-portal-session', requireAuth, async (req, res) => {
    try {
        if (!stripe) {
            return res.status(500).json({ error: 'Stripe is not configured on the server.' });
        }

        const origin = req.headers.origin || process.env.FRONTEND_URL || 'https://crevo.app';
        const customers = await stripe.customers.list({
            email: req.user.email,
            limit: 1,
        });

        const customer = customers.data?.[0];
        if (!customer) {
            return res.status(404).json({
                error: 'No Stripe subscription or billing profile found for your account yet. Subscribe to a plan first to manage billing.',
            });
        }

        const portalSession = await stripe.billingPortal.sessions.create({
            customer: customer.id,
            return_url: `${origin}/dashboard/credits`,
        });

        return res.json({ url: portalSession.url });
    } catch (err) {
        console.error('Create billing portal session error:', err);
        return res.status(500).json({ error: err.message || 'Failed to open billing portal' });
    }
});

// ==================== CONTENT REPURPOSE ROUTES ====================

async function userOwnsRepurposedVideo(userId, videoId) {
    if (!videoId) return false;
    const doc = await RepurposedVideo.findOne({ id: String(videoId), user_id: userId }).select('_id').lean();
    return Boolean(doc);
}

app.put('/api/repurpose/videos/:id', requireAuth, async (req, res) => {
    try {
        const existing = await RepurposedVideo.findOne({ id: req.params.id }).select('user_id').lean();
        if (existing && existing.user_id !== req.user.id) {
            return res.status(403).json({ error: 'Not allowed' });
        }
        const video = { ...req.body, id: req.params.id, user_id: req.user.id };
        await RepurposedVideo.findOneAndUpdate({ id: req.params.id }, video, { upsert: true, new: true });
        return res.json({ ok: true });
    } catch (err) {
        console.error('Save repurposed video error:', err);
        return res.status(500).json({ error: err.message });
    }
});

app.get('/api/repurpose/videos/:id', requireAuth, async (req, res) => {
    try {
        const video = await RepurposedVideo.findOne({ id: req.params.id, user_id: req.user.id }).lean();
        return res.json(video || null);
    } catch (err) {
        console.error('Get repurposed video error:', err);
        return res.status(500).json({ error: err.message });
    }
});

app.get('/api/repurpose/videos', requireAuth, async (req, res) => {
    try {
        const videos = await RepurposedVideo.find({ user_id: req.user.id })
            .sort({ created_at: -1 })
            .lean();
        return res.json(videos);
    } catch (err) {
        console.error('Get user repurposed videos error:', err);
        return res.status(500).json({ error: err.message });
    }
});

app.put('/api/repurpose/clips', requireAuth, async (req, res) => {
    try {
        const clips = Array.isArray(req.body?.clips) ? req.body.clips : [];
        if (clips.length > 0) {
            const clipIds = clips.map((clip) => String(clip?.id || '')).filter(Boolean);
            const existingClips = await ViralClip.find({ id: { $in: clipIds } })
                .select('id repurposed_video_id')
                .lean();
            const parentIds = new Set(
                [
                    ...clips.map((clip) => String(clip?.repurposed_video_id || '')),
                    ...existingClips.map((clip) => String(clip?.repurposed_video_id || '')),
                ].filter(Boolean)
            );
            if (parentIds.size > 0) {
                const ownedParents = new Set(
                    (
                        await RepurposedVideo.find({
                            user_id: req.user.id,
                            id: { $in: [...parentIds] },
                        })
                            .select('id')
                            .lean()
                    ).map((v) => v.id)
                );
                for (const parentId of parentIds) {
                    if (!ownedParents.has(parentId)) {
                        return res.status(403).json({ error: 'Not allowed' });
                    }
                }
            }
            await ViralClip.bulkWrite(
                clips.map((clip) => ({
                    updateOne: {
                        filter: { id: clip.id },
                        update: { $set: clip },
                        upsert: true,
                    },
                }))
            );
        }
        return res.json({ ok: true });
    } catch (err) {
        console.error('Save viral clips error:', err);
        return res.status(500).json({ error: err.message });
    }
});

app.get('/api/repurpose/clips/:videoId', requireAuth, async (req, res) => {
    try {
        if (!(await userOwnsRepurposedVideo(req.user.id, req.params.videoId))) {
            return res.status(404).json({ error: 'Not found' });
        }
        const clips = await ViralClip.find({ repurposed_video_id: req.params.videoId })
            .sort({ virality_score: -1 })
            .lean();
        return res.json(clips);
    } catch (err) {
        console.error('Get viral clips error:', err);
        return res.status(500).json({ error: err.message });
    }
});

app.put('/api/repurpose/analyses/:id', requireAuth, async (req, res) => {
    try {
        const parentId = String(req.body?.repurposed_video_id || '');
        if (parentId && !(await userOwnsRepurposedVideo(req.user.id, parentId))) {
            return res.status(403).json({ error: 'Not allowed' });
        }
        const existing = await MLAnalysis.findOne({ id: req.params.id }).select('repurposed_video_id').lean();
        if (existing?.repurposed_video_id && !(await userOwnsRepurposedVideo(req.user.id, existing.repurposed_video_id))) {
            return res.status(403).json({ error: 'Not allowed' });
        }
        const analysis = { ...req.body, id: req.params.id };
        await MLAnalysis.findOneAndUpdate({ id: req.params.id }, analysis, { upsert: true, new: true });
        return res.json({ ok: true });
    } catch (err) {
        console.error('Save ML analysis error:', err);
        return res.status(500).json({ error: err.message });
    }
});

app.get('/api/repurpose/analyses/:videoId', requireAuth, async (req, res) => {
    try {
        if (!(await userOwnsRepurposedVideo(req.user.id, req.params.videoId))) {
            return res.status(404).json({ error: 'Not found' });
        }
        const analysis = await MLAnalysis.findOne({ repurposed_video_id: req.params.videoId }).lean();
        return res.json(analysis || null);
    } catch (err) {
        console.error('Get ML analysis error:', err);
        return res.status(500).json({ error: err.message });
    }
});

app.patch('/api/repurpose/jobs/:id', requireAuth, async (req, res) => {
    try {
        await RepurposeJob.findOneAndUpdate(
            { id: req.params.id, user_id: req.user.id },
            { $set: { ...req.body, updated_at: new Date().toISOString() } }
        );
        return res.json({ ok: true });
    } catch (err) {
        console.error('Update repurpose job error:', err);
        return res.status(500).json({ error: err.message });
    }
});

// ==================== AI GENERATION ROUTE (OpenRouter) ====================

// Only the fal endpoints the app actually ships may be called from the browser.
// Without this, any logged-in user could route arbitrary (expensive) fal models.
const ALLOWED_FAL_ENDPOINT =
    /^(google\/nano-banana-3|openai\/gpt-image-[23](?:\.\d+)?(?:\/[^/]+)?(?:\/(edit|text-to-image))?|microsoft\/mai-image-2\.7|fal-ai\/bytedance\/seedream|blackforestlabs\/flux-3|fal-ai\/seedvr\/upscale|fal-ai\/recraft\/upscale|openrouter\/router|upscale|retouch)\b/i;

function isAllowedFalModel(model) {
    const stripped = String(model || '').trim().replace(/^fal[:/]/i, '').trim();
    return Boolean(stripped) && ALLOWED_FAL_ENDPOINT.test(stripped);
}

// Backstop against credit bypass via direct calls: cap expensive image generations per user.
const aiImageUsage = new Map();
const AI_IMAGE_WINDOW_MS = 60 * 60 * 1000;
const AI_IMAGE_WINDOW_LIMIT = 240;

function isAiImageRateLimited(userId) {
    const now = Date.now();
    const entry = aiImageUsage.get(userId);
    if (!entry || now - entry.startedAt > AI_IMAGE_WINDOW_MS) {
        aiImageUsage.set(userId, { startedAt: now, count: 1 });
        if (aiImageUsage.size > 5000) {
            for (const [key, value] of aiImageUsage) {
                if (now - value.startedAt > AI_IMAGE_WINDOW_MS) aiImageUsage.delete(key);
            }
        }
        return false;
    }
    entry.count += 1;
    return entry.count > AI_IMAGE_WINDOW_LIMIT;
}

app.post('/api/trends/radar', requireAuth, async (req, res) => {
    try {
        const niche = typeof req.body?.niche === 'string' ? req.body.niche.slice(0, 200) : '';
        const location = typeof req.body?.location === 'string' ? req.body.location.slice(0, 80) : '';
        const timezone = typeof req.body?.timezone === 'string' ? req.body.timezone.slice(0, 60) : '';
        const radar = await getLiveTrendRadar({ niche, location, timezone });
        return res.json({ radar });
    } catch (err) {
        return res.json({
            radar: {
                geo: 'US',
                niche: '',
                nicheDiscussions: [],
                viralBuzz: [],
                localTrends: [],
                fetchedAt: new Date().toISOString(),
            },
        });
    }
});

app.post('/api/trends/pinterest-pin', requireAuth, async (req, res) => {
    try {
        const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
        if (!url) {
            return res.status(400).json({ error: 'Pinterest link is required.' });
        }
        const pin = await resolvePinterestPinImage(url);
        return res.json(pin);
    } catch (err) {
        return res.status(400).json({ error: err?.message || 'Could not load that Pinterest Pin.' });
    }
});

app.post('/api/ai/generate', requireAuth, async (req, res) => {
    try {
        const { model, contents, config } = req.body || {};
        if (!contents) {
            return res.status(400).json({ error: 'contents is required' });
        }
        if (isFalModel(model) && !isAllowedFalModel(model)) {
            return res.status(400).json({ error: 'Unsupported model' });
        }
        const requestStartedAt = Date.now();
        const sendAiResult = (payload) => {
            console.log(
                `[ai/generate] ${model || 'default'} -> ${payload?.model || 'n/a'} in ${Date.now() - requestStartedAt}ms`
            );
            return res.json(payload);
        };

        // Enforce credit balance on paid image generation calls so credits cannot be bypassed from the browser
        const modalities = Array.isArray(config?.responseModalities)
            ? config.responseModalities.map((m) => String(m).toUpperCase())
            : [];
        const isImageCall =
            modalities.includes('IMAGE') ||
            isFalModel(model) ||
            String(model || '').toLowerCase().includes('image') ||
            String(model || '').toLowerCase().includes('banana');

        if (isImageCall) {
            const credits = await UserCredits.findOne({ user_id: req.user.id }).lean();
            if (!credits || credits.balance < 1) {
                return res.status(402).json({
                    error: 'Insufficient credits. Please add credits to generate images.',
                });
            }
            if (isAiImageRateLimited(req.user.id)) {
                return res.status(429).json({
                    error: 'Too many image generations in a short time. Please wait a moment and try again.',
                });
            }
        }

        if (isFalModel(model)) {
            try {
                const falResult = await generateWithFal({ model, contents, config });
                return sendAiResult(falResult);
            } catch (falErr) {
                const useFlashImageFallback =
                    isFalUpscaleModel(model) || /\/auto$|:auto$/i.test(String(model || '').trim());
                const fallbackModel = useFlashImageFallback
                    ? 'google/gemini-nano-banana-2.1'
                    : 'google/gemini-3-pro-image';
                const safeErrMsg = String(falErr?.message || 'unknown error').replace(/fal_sk_[A-Za-z0-9:_-]+/g, '[REDACTED_FAL_KEY]');
                console.warn(
                    `fal.ai (${model}) failed (${safeErrMsg}); falling back to OpenRouter ${fallbackModel}...`
                );
                try {
                    const fallbackResult = await generateWithOpenRouter({
                        model: fallbackModel,
                        contents,
                        config,
                    });
                    return sendAiResult(fallbackResult);
                } catch (openRouterErr) {
                    const isPolicyBlock = /content_policy_violation|model_moderated|safety/i.test(safeErrMsg);
                    if (isPolicyBlock) {
                        return res.status(422).json({
                            error: 'The photo or prompt triggered a safety filter. Try adjusting wording or using a different photo.',
                        });
                    }
                    const status = openRouterErr?.status && openRouterErr.status >= 400 && openRouterErr.status < 600
                        ? openRouterErr.status
                        : falErr?.status || 502;
                    return res.status(status).json({
                        error: openRouterErr?.message || 'Image generation failed. Please try again.',
                    });
                }
            }
        }

        // When OpenRouter funds are depleted its 402 retry chain adds ~40s to every text/audit
        // step, so route text straight through fal until the balance is topped up again.
        if (hasFalKey() && openRouterRemainingUsd !== null && openRouterRemainingUsd < 0.5) {
            try {
                const falTextResult = await generateTextWithFal({ model, contents, config });
                return sendAiResult(falTextResult);
            } catch (falTextErr) {
                console.warn(
                    `fal.ai text fast-path failed (${falTextErr?.message || 'unknown'}); trying OpenRouter...`
                );
            }
        }

        try {
            const result = await generateWithOpenRouter({ model, contents, config });
            return sendAiResult(result);
        } catch (openRouterErr) {
            if (hasFalKey()) {
                const safeMsg = String(openRouterErr?.message || 'unknown error');
                console.warn(`OpenRouter (${model || 'default'}) failed (${safeMsg}); falling back to fal.ai...`);
                const falFallback = isImageCall
                    ? await generateWithFal({
                          model: 'fal:microsoft/mai-image-2.7/auto',
                          contents,
                          config,
                      })
                    : await generateTextWithFal({ model, contents, config });
                return sendAiResult(falFallback);
            }
            throw openRouterErr;
        }
    } catch (err) {
        const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
        console.error('OpenRouter AI error:', err.message);
        return res.status(status).json({ error: err.message || 'AI generation failed' });
    }
});

// ==================== OBJECTIVE RETOUCH LIKENESS VERIFICATION ====================

app.post('/api/ai/verify-retouch', requireAuth, async (req, res) => {
    try {
        const { originalDataUrl, candidates, allowBgChange } = req.body || {};
        if (!originalDataUrl || !Array.isArray(candidates) || candidates.length === 0) {
            return res.status(400).json({ error: 'originalDataUrl and candidates array are required' });
        }
        const metrics = await scoreRetouchCandidates(originalDataUrl, candidates.slice(0, 4), {
            allowBgChange: Boolean(allowBgChange),
        });
        return res.json(metrics);
    } catch (err) {
        console.warn('verify-retouch error:', err?.message || err);
        return res.json({ available: false, results: [] });
    }
});

// ==================== YOUTUBE TRANSCRIPT ROUTE ====================

function extractYouTubeVideoId(input) {
    if (!input) return null;
    const str = String(input).trim();
    if (/^[a-zA-Z0-9_-]{11}$/.test(str)) return str;
    try {
        const parsed = new URL(str);
        if (parsed.hostname.includes('youtu.be')) {
            return parsed.pathname.split('/').filter(Boolean)[0] || null;
        }
        const v = parsed.searchParams.get('v');
        if (v) return v;
        const pathMatch = parsed.pathname.match(/\/(shorts|embed|live|v)\/([a-zA-Z0-9_-]{11})/);
        if (pathMatch) return pathMatch[2];
    } catch {
        // fallback regex
    }
    const fallback = str.match(/(?:v=|\/)([a-zA-Z0-9_-]{11})(?:[?&/]|$)/);
    return fallback ? fallback[1] : null;
}

function decodeXmlEntities(text) {
    return text
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&#x27;/g, "'")
        .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)));
}

function formatTimestamp(totalSeconds) {
    const secs = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function cleanCaptionText(raw) {
    return decodeXmlEntities(raw)
        .replace(/<[^>]+>/g, ' ')
        .replace(/>>\s*/g, '')
        .replace(/\s+([,.;:!?])/g, '$1')
        .replace(/([“"'])\s+/g, '$1')
        .replace(/\s+([”"'])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

function parseYouTubeCaptionXml(xml) {
    const rawSegments = [];

    // Format 3 (<p t="ms" d="ms">...</p>)
    const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    let match;
    while ((match = pRegex.exec(xml)) !== null) {
        const attrs = match[1];
        const inner = match[2];
        const tMatch = attrs.match(/\bt="(\d+)"/);
        const seconds = tMatch ? Number(tMatch[1]) / 1000 : 0;
        const hasSpeakerChange = />>/.test(inner);
        const text = cleanCaptionText(inner);
        if (text) {
            rawSegments.push({ seconds, text, hasSpeakerChange });
        }
    }

    // Fallback Format 1 (<text start="sec" dur="sec">...</text>)
    if (rawSegments.length === 0) {
        const textRegex = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi;
        while ((match = textRegex.exec(xml)) !== null) {
            const attrs = match[1];
            const inner = match[2];
            const startMatch = attrs.match(/\bstart="([\d.]+)"/);
            const seconds = startMatch ? Number(startMatch[1]) : 0;
            const hasSpeakerChange = />>/.test(inner);
            const text = cleanCaptionText(inner);
            if (text) {
                rawSegments.push({ seconds, text, hasSpeakerChange });
            }
        }
    }

    // Group short caption lines into clean, readable blocks (new block on speaker change or every ~20s / ~240 chars)
    const grouped = [];
    let current = null;

    for (const seg of rawSegments) {
        const shouldStartNew =
            !current ||
            seg.hasSpeakerChange ||
            seg.seconds - current.seconds >= 20 ||
            current.text.length >= 240;

        if (shouldStartNew) {
            if (current) grouped.push(current);
            current = {
                seconds: seg.seconds,
                time: formatTimestamp(seg.seconds),
                text: seg.text,
            };
        } else {
            current.text = `${current.text} ${seg.text}`;
        }
    }
    if (current) grouped.push(current);

    return grouped;
}

app.get('/api/youtube/transcript', async (req, res) => {
    try {
        const videoUrl = String(req.query.url || '');
        const videoId = extractYouTubeVideoId(videoUrl);
        if (!videoId) {
            return res.status(400).json({ error: 'Invalid YouTube URL' });
        }

        const playerRes = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'com.google.android.youtube/20.10.38 (Linux; U; Android 14)',
            },
            body: JSON.stringify({
                context: {
                    client: {
                        clientName: 'ANDROID',
                        clientVersion: '20.10.38',
                    },
                },
                videoId,
            }),
        });

        if (!playerRes.ok) {
            return res.json({ transcript: null, reason: 'unavailable' });
        }

        const playerData = await playerRes.json();
        const tracks = playerData?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
        if (!Array.isArray(tracks) || tracks.length === 0) {
            return res.json({ transcript: null, reason: 'no_captions' });
        }

        // Prefer English if available, otherwise use the video's primary caption track
        const preferredTrack =
            tracks.find((t) => t.languageCode === 'en' && t.kind !== 'asr') ||
            tracks.find((t) => t.languageCode === 'en') ||
            tracks[0];

        const capRes = await fetch(preferredTrack.baseUrl);
        if (!capRes.ok) {
            return res.json({ transcript: null, reason: 'caption_fetch_failed' });
        }

        const xml = await capRes.text();
        const segments = parseYouTubeCaptionXml(xml);

        if (segments.length === 0) {
            const fallbackText = cleanCaptionText(xml.replace(/<head[\s\S]*?<\/head>/gi, ' '));
            if (!fallbackText) {
                return res.json({ transcript: null, reason: 'empty_captions' });
            }
            return res.json({
                transcript: fallbackText,
                timestampedTranscript: `[00:00] ${fallbackText}`,
                segments: [{ seconds: 0, time: '00:00', text: fallbackText }],
                language: preferredTrack.languageCode || 'unknown',
            });
        }

        const transcript = segments.map((s) => s.text).join('\n\n');
        const timestampedTranscript = segments.map((s) => `[${s.time}] ${s.text}`).join('\n\n');

        return res.json({
            transcript,
            timestampedTranscript,
            segments,
            language: preferredTrack.languageCode || 'unknown',
        });
    } catch (err) {
        console.error('YouTube transcript error:', err.message);
        return res.json({ transcript: null, reason: 'error' });
    }
});

app.get('/api/youtube/thumbnail', async (req, res) => {
    try {
        const videoUrl = String(req.query.url || '').trim();
        const videoId = extractYouTubeVideoId(videoUrl);
        if (!videoId) {
            return res.status(400).json({ error: 'Please paste a valid YouTube video or Shorts link.' });
        }

        const qualities = ['maxresdefault', 'sddefault', 'hqdefault'];
        for (const q of qualities) {
            const thumbUrl = `https://i.ytimg.com/vi/${videoId}/${q}.jpg`;
            const imgRes = await fetch(thumbUrl);
            if (imgRes.ok) {
                const buf = Buffer.from(await imgRes.arrayBuffer());
                if (buf.length > 2000) {
                    const mimeType = imgRes.headers.get('content-type') || 'image/jpeg';
                    const base64 = buf.toString('base64');
                    return res.json({
                        videoId,
                        quality: q,
                        mimeType,
                        base64,
                        dataUrl: `data:${mimeType};base64,${base64}`,
                    });
                }
            }
        }

        return res.status(404).json({ error: 'Could not fetch thumbnail for that YouTube video.' });
    } catch (err) {
        console.error('YouTube thumbnail fetch error:', err.message);
        return res.status(500).json({ error: 'Failed to fetch YouTube thumbnail.' });
    }
});

app.post('/api/public/contact', async (req, res) => {
    try {
        const name = String(req.body?.name || '').trim().slice(0, 120);
        const email = String(req.body?.email || '').trim().toLowerCase().slice(0, 180);
        const subject = String(req.body?.subject || '').trim().slice(0, 200);
        const message = String(req.body?.message || '').trim().slice(0, 4000);

        if (!name || !email || !email.includes('@') || !subject || !message) {
            return res.status(400).json({ error: 'Please fill in all fields with a valid email address.' });
        }

        const resendApiKey = process.env.RESEND_API_KEY;
        const fromAddress = process.env.EMAIL_FROM || 'Crevo AI <hello@crevo.app>';
        const targetInbox = process.env.MAILBUX_USER || 'sam@crevo.app';

        if (!resendApiKey) {
            return res.status(503).json({ error: 'Contact email service is temporarily unavailable.' });
        }

        const r = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${resendApiKey}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                from: fromAddress,
                to: [targetInbox],
                reply_to: email,
                subject: `[Contact Form] ${subject}`,
                text: `From: ${name} <${email}>\n\n${message}`,
            }),
        });

        if (!r.ok) {
            const errTxt = await r.text();
            throw new Error(`Resend failed: ${errTxt}`);
        }

        return res.json({ ok: true });
    } catch (err) {
        console.error('Public contact form error:', err?.message || err);
        return res.status(500).json({ error: 'Failed to send message. Please email sam@crevo.app directly.' });
    }
});

// ==================== PROXY ROUTE (YouTube thumbnails & transcripts) ====================

const ALLOWED_PROXY_HOSTS = new Set([
    'i.ytimg.com',
    'img.youtube.com',
    'yt3.ggpht.com',
    'yt-trans.vercel.app',
]);

app.get('/api/proxy', async (req, res) => {
    try {
        const targetUrl = String(req.query.url || '');
        if (!targetUrl) {
            return res.status(400).json({ error: 'Missing url parameter' });
        }

        let parsed;
        try {
            parsed = new URL(targetUrl);
        } catch {
            return res.status(400).json({ error: 'Invalid URL' });
        }

        if (parsed.protocol !== 'https:' || !ALLOWED_PROXY_HOSTS.has(parsed.hostname)) {
            return res.status(403).json({ error: 'Host not allowed' });
        }

        const upstream = await fetch(parsed.toString());
        if (!upstream.ok) {
            return res.status(upstream.status).send(await upstream.text());
        }

        const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=3600');
        const buffer = Buffer.from(await upstream.arrayBuffer());
        return res.send(buffer);
    } catch (err) {
        console.error('Proxy error:', err);
        return res.status(502).json({ error: 'Failed to fetch upstream resource' });
    }
});

// ==================== NEWSLETTER ROUTE ====================

app.post('/api/newsletter/subscribe', async (req, res) => {
    try {
        const { email } = req.body || {};
        if (!email || typeof email !== 'string' || !email.includes('@')) {
            return res.status(400).json({ error: 'Please enter a valid email address' });
        }
        const normalized = email.trim().toLowerCase();
        await NewsletterSubscriber.findOneAndUpdate(
            { email: normalized },
            { email: normalized },
            { upsert: true, new: true }
        );
        sendNewsletterWelcomeEmail(normalized).catch(() => {});
        return res.json({ ok: true });
    } catch (err) {
        console.error('Newsletter subscribe error:', err);
        return res.status(500).json({ error: 'Failed to subscribe' });
    }
});

// ==================== NATIVE FFMPEG VIDEO CLIPPING ====================

const execFileAsync = promisify(execFile);
const VIDEO_TMP_DIR = path.join(os.tmpdir(), 'revo3-videos');
const MAX_VIDEO_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB
const VIDEO_TTL_MS = 30 * 60 * 1000; // 30 minutes

// Auto-scaling FFmpeg / yt-dlp concurrency queue so traffic spikes queue smoothly instead of overloading CPU
const CPU_CORES = Math.max(1, (os.cpus() || []).length);
const MAX_CONCURRENT_VIDEO_JOBS = Math.max(
    2,
    Math.min(8, Number(process.env.MAX_CONCURRENT_VIDEO_JOBS) || CPU_CORES)
);
const FFMPEG_THREADS_PER_JOB = Math.max(1, Math.min(4, Math.ceil(CPU_CORES / 2)));
const MAX_QUEUED_VIDEO_JOBS = 25;
let activeVideoJobs = 0;
const videoJobQueue = [];

function runWithVideoQueue(taskFn) {
    return new Promise((resolve, reject) => {
        if (activeVideoJobs >= MAX_CONCURRENT_VIDEO_JOBS && videoJobQueue.length >= MAX_QUEUED_VIDEO_JOBS) {
            const busyErr = new Error('Video server is currently busy. Please retry in a few seconds.');
            busyErr.status = 503;
            return reject(busyErr);
        }

        const execute = async () => {
            activeVideoJobs += 1;
            try {
                const result = await taskFn();
                resolve(result);
            } catch (err) {
                reject(err);
            } finally {
                activeVideoJobs = Math.max(0, activeVideoJobs - 1);
                const next = videoJobQueue.shift();
                if (next) next();
            }
        };

        if (activeVideoJobs < MAX_CONCURRENT_VIDEO_JOBS) {
            execute();
        } else {
            videoJobQueue.push(execute);
        }
    });
}

function ensureVideoTmpDir() {
    if (!fs.existsSync(VIDEO_TMP_DIR)) {
        fs.mkdirSync(VIDEO_TMP_DIR, { recursive: true });
    }
}

// yt-dlp needs a JS runtime for YouTube's EJS challenge. Prefer bun (the production image installs it),
// fall back to node (always present because the API itself runs on node) then deno.
let ytdlpJsRuntimeCache;
function resolveYtdlpJsRuntime() {
    if (ytdlpJsRuntimeCache !== undefined) return ytdlpJsRuntimeCache;
    const override = String(process.env.YTDLP_JS_RUNTIME || '').trim();
    if (override) {
        ytdlpJsRuntimeCache = override;
        return override;
    }
    for (const runtime of ['bun', 'node', 'deno']) {
        try {
            execFileSync(runtime, ['--version'], { timeout: 5000, stdio: 'ignore', windowsHide: true });
            ytdlpJsRuntimeCache = runtime;
            return runtime;
        } catch {
            // runtime not installed, try the next one
        }
    }
    ytdlpJsRuntimeCache = '';
    return '';
}

function resolveYtdlpCookiesPath() {
    const candidates = [
        String(process.env.YTDLP_COOKIES_PATH || '').trim(),
        path.join(rootDir, 'cookies.txt'),
        '/tmp/cookies.txt',
    ].filter(Boolean);
    for (const candidate of candidates) {
        try {
            if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
        } catch {
            // ignore unreadable candidates
        }
    }
    return '';
}

function cleanupOldTempVideos() {
    try {
        ensureVideoTmpDir();
        const now = Date.now();
        for (const entry of fs.readdirSync(VIDEO_TMP_DIR)) {
            const fullPath = path.join(VIDEO_TMP_DIR, entry);
            try {
                const stat = fs.statSync(fullPath);
                if (now - stat.mtimeMs > VIDEO_TTL_MS) {
                    fs.unlinkSync(fullPath);
                }
            } catch {
                // ignore individual file errors
            }
        }
    } catch {
        // ignore cleanup errors
    }
}

function isValidUploadId(id) {
    return typeof id === 'string' && /^[a-f0-9-]{16,64}$/i.test(id);
}

async function hasAudioStream(inputPath) {
    try {
        const { stdout } = await execFileAsync('ffprobe', [
            '-v', 'error',
            '-select_streams', 'a:0',
            '-show_entries', 'stream=codec_type',
            '-of', 'csv=p=0',
            inputPath,
        ]);
        return stdout.trim().length > 0;
    } catch {
        return false;
    }
}

function formatAssTime(sec) {
    const clamped = Math.max(0, Number(sec) || 0);
    const hrs = Math.floor(clamped / 3600);
    const mins = Math.floor((clamped % 3600) / 60);
    const secs = Math.floor(clamped % 60);
    const centis = Math.floor((clamped - Math.floor(clamped)) * 100);
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function escapeAssText(text) {
    return String(text || '')
        .replace(/\\/g, '')
        .replace(/\{/g, '(')
        .replace(/\}/g, ')')
        .replace(/\r?\n/g, ' ')
        .trim();
}

function groupWordsIntoCues(words, duration, maxWords = 4, maxChars = 26, maxGap = 0.8) {
    const cues = [];
    let current = null;
    const pushCurrent = () => {
        if (current) {
            cues.push(current);
            current = null;
        }
    };

    for (const rawWord of words || []) {
        const word = {
            start: Math.max(0, Math.min(duration, Number(rawWord.start) || 0)),
            end: Math.max(0, Math.min(duration, Number(rawWord.end) || 0)),
            text: escapeAssText(rawWord.text),
        };
        if (!word.text || word.end <= word.start) continue;

        if (current) {
            const gap = word.start - current.end;
            const joinedLength = current.words.reduce((acc, w) => acc + w.text.length + 1, 0) + word.text.length;
            if (current.words.length >= maxWords || joinedLength > maxChars || gap > maxGap) {
                pushCurrent();
            }
        }

        if (!current) {
            current = { start: word.start, end: word.end, words: [word], text: word.text };
        } else {
            current.words.push(word);
            current.end = Math.max(current.end, word.end);
            current.text = `${current.text} ${word.text}`;
        }

        const last = current.words[current.words.length - 1];
        if (/[.!?…]$/.test(last.text) && current.words.length >= 2) pushCurrent();
        else if (/[,;:]$/.test(last.text) && current.words.length >= 3) pushCurrent();
    }
    pushCurrent();

    // Fold a lone trailing word into the previous cue so no one-word flash remains.
    if (cues.length >= 2 && cues[cues.length - 1].words.length === 1) {
        const tail = cues[cues.length - 1];
        const prev = cues[cues.length - 2];
        if (tail.start - prev.end <= 1.0 && prev.words.length < maxWords + 1) {
            cues.pop();
            prev.words.push(...tail.words);
            prev.end = tail.end;
            prev.text = `${prev.text} ${tail.text}`;
        }
    }
    return cues;
}

async function generateClipCaptionsAss(
    inputPath,
    start,
    duration,
    width,
    height,
    captionStyle = 'hormozi',
    captionPosition = 'bottom'
) {
    const openrouterKey = process.env.OPENROUTER_API_KEY;
    if (!openrouterKey && !hasFalKey()) return null;

    const audioPath = path.join(VIDEO_TMP_DIR, `audio_${crypto.randomUUID()}.mp3`);
    const assPath = path.join(VIDEO_TMP_DIR, `subs_${crypto.randomUUID()}.ass`);

    try {
        await execFileAsync('ffmpeg', [
            '-y',
            '-ss', start.toFixed(3),
            '-i', inputPath,
            '-t', duration.toFixed(3),
            '-vn',
            '-ac', '1',
            '-ar', '16000',
            '-b:a', '32k',
            audioPath,
        ], { maxBuffer: 5 * 1024 * 1024 });

        if (!fs.existsSync(audioPath) || fs.statSync(audioPath).size < 256) {
            return null;
        }

        // Primary: Whisper word timestamps (true karaoke timing). Fallback: Gemini audio cues.
        let cues = [];
        if (hasFalKey()) {
            try {
                const whisper = await transcribeAudioWithFal({ filePath: audioPath, mimeType: 'audio/mpeg' });
                cues = groupWordsIntoCues(whisper.words, duration);
                if (cues.length > 0) {
                    console.log(`[Captions] Whisper word timing: ${whisper.words.length} words -> ${cues.length} cues`);
                }
            } catch (whisperErr) {
                console.warn('[Captions] Whisper transcription failed, falling back to Gemini:', whisperErr?.message || whisperErr);
            }
        }

        if (cues.length === 0 && openrouterKey) {
            const audioB64 = fs.readFileSync(audioPath).toString('base64');
            const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${openrouterKey}`,
                    'Content-Type': 'application/json',
                    'HTTP-Referer': 'https://revo3.ai',
                    'X-Title': 'Revo3.ai Auto Captions',
                },
                body: JSON.stringify({
                    model: 'google/gemini-3.5-flash',
                    temperature: 0.1,
                    max_tokens: 2048,
                    messages: [
                        {
                            role: 'user',
                            content: [
                                {
                                    type: 'text',
                                    text: `Transcribe the spoken words in this ${duration.toFixed(1)}-second audio clip into ultra-punchy viral vertical video subtitle cues (2 to 4 words per cue, max 24 characters per cue).
Return ONLY valid JSON: {"cues":[{"start":0.0,"end":1.6,"text":"SHORT PUNCHY PHRASE"}]}.
Rules:
- Timestamps must be tight and accurate in seconds from 0.0 to ${duration.toFixed(1)} with no dead-air lag.
- Keep each cue 2-4 words so big animated captions look crisp like Opus Clip / Submagic on 9:16 vertical video.
- If there is only music, wind, background noise, or no clear speech, return {"cues":[]}.
- No markdown fences, no commentary, ONLY JSON.`,
                                },
                                {
                                    type: 'input_audio',
                                    input_audio: {
                                        data: audioB64,
                                        format: 'mp3',
                                    },
                                },
                            ],
                        },
                    ],
                }),
            });

            if (response.ok) {
                const data = await response.json();
                const raw = String(data?.choices?.[0]?.message?.content || '').trim();
                const jsonMatch = raw.match(/\{[\s\S]*\}/);
                if (jsonMatch) {
                    const parsed = JSON.parse(jsonMatch[0]);
                    const rawCues = Array.isArray(parsed?.cues) ? parsed.cues : [];
                    cues = rawCues
                        .map((c) => ({
                            start: Math.max(0, Math.min(duration, Number(c.start) || 0)),
                            end: Math.max(0, Math.min(duration, Number(c.end) || 0)),
                            text: escapeAssText(c.text),
                        }))
                        .filter((c) => c.text.length > 0 && c.end > c.start + 0.15);
                }
            }
        }

        if (cues.length === 0) return null;

        const isVertical = width < height;
        const resScale = isVertical ? height / 1280 : width / 1280;
        const styleKey = String(captionStyle || 'hormozi').toLowerCase();
        const posKey = String(captionPosition || 'bottom').toLowerCase();

        // ASS Alignment: 2=bottom-center, 5=middle-center, 8=top-center
        const alignment = posKey === 'top' ? 8 : posKey === 'middle' ? 5 : 2;
        const marginV =
            posKey === 'middle'
                ? 0
                : Math.round(
                      (posKey === 'top'
                          ? (isVertical ? 150 : 55)
                          : (isVertical ? 220 : 70)) * resScale
                  );

        // ASS colors are &HAABBGGRR (Blue-Green-Red!)
        let baseFontPx = isVertical ? 54 : 40;
        let baseColor = '&H00FFFFFF';     // Crisp white inactive words
        let activeColor = '&H0000EAFF';   // Hormozi bright yellow active word
        let outlineColor = '&H00000000';
        let backColor = '&H80000000';
        let borderStyle = 1;
        let outlinePx = 6;
        let shadowPx = 3;
        let uppercase = true;

        if (styleKey === 'green') {
            baseFontPx = isVertical ? 54 : 40;
            baseColor = '&H00FFFFFF';
            activeColor = '&H0045FF2E'; // Opus Clip / Hormozi Money Green pop
            outlineColor = '&H00000000';
            outlinePx = 6;
            shadowPx = 3;
        } else if (styleKey === 'mrbeast') {
            baseFontPx = isVertical ? 58 : 42;
            baseColor = '&H00FFFFFF';
            activeColor = '&H000045FF'; // Vivid red-orange pop
            outlineColor = '&H00000000';
            outlinePx = 7;
            shadowPx = 4;
        } else if (styleKey === 'neon') {
            baseFontPx = isVertical ? 54 : 40;
            baseColor = '&H00FFFFFF';
            activeColor = '&H00FF9BFF'; // Electric neon purple/pink
            outlineColor = '&H00581C87';
            outlinePx = 6;
            shadowPx = 4;
        } else if (styleKey === 'minimal') {
            baseFontPx = isVertical ? 42 : 34;
            baseColor = '&H00FFFFFF';
            activeColor = '&H00FFFFFF';
            outlineColor = '&H99000000';
            backColor = '&H99000000';
            borderStyle = 3; // Opaque pill box background
            outlinePx = 10;
            shadowPx = 0;
            uppercase = false;
        }

        const fontSize = Math.round(baseFontPx * resScale);
        const outline = Math.max(2, Math.round(outlinePx * resScale));
        const shadow = Math.round(shadowPx * resScale);

        const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Viral,DejaVu Sans,${fontSize},${baseColor},${activeColor},${outlineColor},${backColor},-1,0,0,0,100,100,0,0,${borderStyle},${outline},${shadow},${alignment},56,56,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
        // Opus-Clip / Submagic style active-word pop-in highlight.
        // When cues carry Whisper word timestamps, each word highlights on its true ASR timing.
        const lines = [];
        for (const c of cues) {
            const cueText = String(c.text || (Array.isArray(c.words) ? c.words.map((w) => w.text).join(' ') : ''));
            const words = cueText.split(/\s+/).filter(Boolean);
            const exactWords = Array.isArray(c.words) && c.words.length === words.length ? c.words : null;
            const cueStart = Math.max(0, Math.min(duration, Number(c.start) || 0));
            const cueEnd = Math.max(cueStart + 0.2, Math.min(duration, Number(c.end) || cueStart + 1));

            if (styleKey === 'minimal' || words.length <= 1) {
                const display = uppercase ? cueText.toUpperCase() : cueText;
                const anim = styleKey === 'minimal' ? '{\\fad(60,40)}' : '{\\fscx88\\fscy88\\t(0,85,\\fscx100\\fscy100)}';
                lines.push(`Dialogue: 0,${formatAssTime(cueStart)},${formatAssTime(cueEnd)},Viral,,0,0,0,,${anim}${display}`);
                continue;
            }

            const totalDur = Math.max(0.2, cueEnd - cueStart);
            const totalWeight = words.reduce((acc, w) => acc + Math.max(2, w.length), 0) || 1;
            let cursor = cueStart;

            for (let wi = 0; wi < words.length; wi++) {
                let wStart;
                let wEnd;
                if (exactWords) {
                    wStart = Math.max(wi === 0 ? cueStart : cursor, Math.min(duration, exactWords[wi].start));
                    const ownEnd = Math.min(duration, exactWords[wi].end);
                    const nextStart = wi < exactWords.length - 1 ? Math.min(duration, exactWords[wi + 1].start) : null;
                    wEnd = wi === words.length - 1
                        ? Math.max(wStart + 0.12, Math.min(duration, cueEnd + 0.1))
                        : Math.max(wStart + 0.1, nextStart !== null ? Math.max(ownEnd, Math.min(nextStart, ownEnd + 0.5)) : ownEnd + 0.15);
                } else {
                    const wDur = (Math.max(2, words[wi].length) / totalWeight) * totalDur;
                    wStart = cursor;
                    wEnd = wi === words.length - 1 ? cueEnd : Math.min(cueEnd, cursor + wDur);
                }
                cursor = wEnd;

                const displayWords = uppercase ? words.map((w) => w.toUpperCase()) : words;
                const cueIntro = wi === 0 ? '{\\fscx90\\fscy90\\t(0,75,\\fscx100\\fscy100)}' : '';
                const rendered = displayWords
                    .map((w, idx) =>
                        idx === wi
                            ? `{\\1c${activeColor}\\fscx112\\fscy112\\t(0,80,\\fscx104\\fscy104)}${w}{\\1c${baseColor}\\fscx100\\fscy100}`
                            : w
                    )
                    .join(' ');
                lines.push(`Dialogue: 0,${formatAssTime(wStart)},${formatAssTime(wEnd)},Viral,,0,0,0,,${cueIntro}${rendered}`);
            }
        }
        fs.writeFileSync(assPath, header + lines.join('\n') + '\n', 'utf8');
        return assPath;
    } catch (err) {
        console.warn('Auto-caption generation skipped:', err?.message || err);
        return null;
    } finally {
        try {
            if (fs.existsSync(audioPath)) fs.unlinkSync(audioPath);
        } catch {
            // ignore
        }
    }
}

async function probeVideoDimensions(inputPath) {
    try {
        const { stdout } = await execFileAsync('ffprobe', [
            '-v', 'error',
            '-select_streams', 'v:0',
            '-show_entries', 'stream=width,height',
            '-of', 'json',
            inputPath,
        ], { timeout: 15000 });
        const parsed = JSON.parse(stdout || '{}');
        const stream = Array.isArray(parsed?.streams) ? parsed.streams[0] : null;
        const width = Number(stream?.width);
        const height = Number(stream?.height);
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
        return { width, height };
    } catch {
        return null;
    }
}

function parseFaceLocationsJson(rawText, sampleCount) {
    if (!rawText) return null;
    const cleaned = String(rawText).replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();

    // 1. Standard JSON object parse
    const jsonMatch = cleaned.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
        try {
            const parsed = JSON.parse(jsonMatch[0]);
            if (Array.isArray(parsed?.frames) && parsed.frames.length > 0) {
                return parsed.frames.slice(0, sampleCount).map((entry) => {
                    const faces = Array.isArray(entry?.faces)
                        ? entry.faces.map(Number).filter((n) => Number.isFinite(n) && n >= 0 && n <= 1)
                        : [];
                    const sp = Number(entry?.speaker);
                    const speaker = Number.isFinite(sp)
                        ? Math.max(0, Math.min(1, sp))
                        : faces.length > 0
                          ? faces[Math.floor(faces.length / 2)]
                          : 0.5;
                    return { faces, speaker };
                });
            }
            if (Array.isArray(parsed?.centers) && parsed.centers.length > 0) {
                return parsed.centers.slice(0, sampleCount).map((v) => {
                    const c = Math.max(0, Math.min(1, Number(v) || 0.5));
                    return { faces: [c], speaker: c };
                });
            }
        } catch {
            // Fall through to partial-JSON recovery below
        }
    }

    // 2. Partial-JSON recovery if a vision model truncated the tail of the array
    const salvaged = [];
    const itemRe = /\{\s*"faces"\s*:\s*\[([^\]]*)\]\s*,\s*"speaker"\s*:\s*([\d.]+)\s*\}/g;
    let m;
    while ((m = itemRe.exec(cleaned)) !== null && salvaged.length < sampleCount) {
        const faces = m[1]
            .split(',')
            .map((s) => Number(s.trim()))
            .filter((n) => Number.isFinite(n) && n >= 0 && n <= 1);
        const sp = Number(m[2]);
        const speaker = Number.isFinite(sp)
            ? Math.max(0, Math.min(1, sp))
            : faces.length > 0
              ? faces[Math.floor(faces.length / 2)]
              : 0.5;
        salvaged.push({ faces, speaker });
    }
    if (salvaged.length >= Math.max(2, Math.ceil(sampleCount * 0.5))) {
        return salvaged;
    }

    return null;
}

// Locates ALL visible human faces + active speaker horizontal positions (0.0 left -> 1.0 right)
// across a single labeled contact sheet (#1..#N) using FAL vision (Gemini -> GPT-4o-mini retry),
// with OpenRouter fallback and partial-JSON recovery.
async function locateFacesInContactSheet(sheet, sampleCount) {
    if (!sheet?.base64 || !sampleCount) return null;

    const prompt =
        `The image above is a ${sheet.cols}x${sheet.rows} grid of ${sampleCount} numbered video frames (#1 through #${sampleCount}, left-to-right, top-to-bottom). ` +
        `Each tile preserves the full original horizontal width from 0.0 (left edge of that tile) to 1.0 (right edge of that tile).\n` +
        `For EACH tile #1 to #${sampleCount} in exact order, find EVERY visible human face/person inside that tile:\n` +
        `- "faces": array of horizontal center coordinates (0.0 to 1.0 within that tile) for every clearly visible person's face, sorted left-to-right (use [] if no person is visible).\n` +
        `- "speaker": horizontal center coordinate (0.0 to 1.0 within that tile) of the primary/active speaker (or 0.5 if no person is visible).\n` +
        `Be accurate to the actual horizontal position of each face inside its tile — do NOT default to 0.5 when a person is on the left (~0.2-0.35) or right (~0.65-0.8).\n` +
        `Return ONLY compact valid JSON with exactly ${sampleCount} entries:\n` +
        `{"frames":[{"faces":[0.24,0.76],"speaker":0.24}]}`;

    // 1. Prefer FAL vision router (Gemini 3.5 Flash first, then fast non-reasoning GPT-4o-mini retry if needed)
    if (hasFalKey()) {
        const falModels = ['google/gemini-3.5-flash', 'openai/gpt-4o-mini'];
        for (const modelSlug of falModels) {
            try {
                const falRes = await generateTextWithFal({
                    model: modelSlug,
                    contents: {
                        parts: [
                            { inlineData: { data: sheet.base64, mimeType: sheet.mimeType || 'image/jpeg' } },
                            { text: prompt },
                        ],
                    },
                    config: {
                        responseMimeType: 'application/json',
                        temperature: 0.1,
                        maxOutputTokens: 4096,
                    },
                });
                const parsed = parseFaceLocationsJson(falRes?.text || '', sampleCount);
                if (parsed && parsed.length > 0) {
                    return parsed;
                }
                console.warn(
                    `[SmartFrame] FAL vision (${modelSlug}) returned unparseable output (${String(falRes?.text || '').slice(0, 120)}), trying next model...`
                );
            } catch (falErr) {
                console.warn(`[SmartFrame] FAL vision (${modelSlug}) failed:`, falErr?.message || falErr);
            }
        }
    }

    // 2. Fallback to direct OpenRouter if FAL was unavailable
    if (process.env.OPENROUTER_API_KEY) {
        try {
            const resp = await fetch('https://openrouter.ai/api/v1/chat/completions', {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
                    'Content-Type': 'application/json',
                    'HTTP-Referer': 'https://revo3.ai',
                    'X-Title': 'Revo3.ai Smart Face Framing',
                },
                body: JSON.stringify({
                    model: process.env.OPENROUTER_TEXT_MODEL || 'google/gemini-3.5-flash',
                    temperature: 0.1,
                    max_tokens: 3000,
                    messages: [
                        {
                            role: 'user',
                            content: [
                                {
                                    type: 'image_url',
                                    image_url: { url: `data:${sheet.mimeType || 'image/jpeg'};base64,${sheet.base64}` },
                                },
                                { type: 'text', text: prompt },
                            ],
                        },
                    ],
                }),
            });
            if (resp.ok) {
                const data = await resp.json();
                const parsed = parseFaceLocationsJson(data?.choices?.[0]?.message?.content || '', sampleCount);
                if (parsed && parsed.length > 0) return parsed;
            } else {
                console.warn(`[SmartFrame] OpenRouter vision fallback returned ${resp.status}`);
            }
        } catch (orErr) {
            console.warn('[SmartFrame] OpenRouter vision fallback failed:', orErr?.message || orErr);
        }
    }

    return null;
}

function buildDynamicZoomFilter(outputWidth, outputHeight, duration) {
    const d = Math.max(0.1, duration).toFixed(3);
    // Slow push-in: frame grows 0-6% across the clip, then center-crops back to the target size.
    return `scale=w='trunc(iw*(1+0.06*min(t/${d},1))/2)*2':h='trunc(ih*(1+0.06*min(t/${d},1))/2)*2':eval=frame:flags=bilinear,crop=${outputWidth}:${outputHeight}:(iw-${outputWidth})/2:(ih-${outputHeight})/2`;
}

function decodeBrandLogo(dataUrl) {
    if (typeof dataUrl !== 'string') return null;
    const match = dataUrl.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) return null;
    try {
        const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
        if (buffer.length < 64 || buffer.length > 4 * 1024 * 1024) return null;
        const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
        const filePath = path.join(VIDEO_TMP_DIR, `logo_${crypto.randomUUID()}.${ext}`);
        fs.writeFileSync(filePath, buffer);
        return filePath;
    } catch {
        return null;
    }
}

// Objective retention signals computed straight from the media (no AI guesswork):
// audio loudness via volumedetect and visual pacing via scene-change detection.
async function analyzeClipObjectiveSignals({ inputPath, start, duration }) {
    const signals = { meanVolumeDb: null, maxVolumeDb: null, sceneCuts: 0 };
    try {
        const vol = await execFileAsync('ffmpeg', [
            '-hide_banner',
            '-ss', start.toFixed(3),
            '-i', inputPath,
            '-t', duration.toFixed(3),
            '-vn',
            '-af', 'volumedetect',
            '-f', 'null', '-',
        ], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
        const errText = String(vol?.stderr || '');
        const meanMatch = errText.match(/mean_volume:\s*(-?[\d.]+)\s*dB/);
        const maxMatch = errText.match(/max_volume:\s*(-?[\d.]+)\s*dB/);
        if (meanMatch) signals.meanVolumeDb = Number(meanMatch[1]);
        if (maxMatch) signals.maxVolumeDb = Number(maxMatch[1]);
    } catch {
        // signals are optional enrichment
    }
    try {
        const sc = await execFileAsync('ffmpeg', [
            '-hide_banner',
            '-ss', start.toFixed(3),
            '-i', inputPath,
            '-t', duration.toFixed(3),
            '-an',
            '-vf', "select='gt(scene,0.3)',showinfo",
            '-f', 'null', '-',
        ], { timeout: 45000, maxBuffer: 4 * 1024 * 1024 });
        const errText = String(sc?.stderr || '');
        const matches = errText.match(/pts_time:/g);
        signals.sceneCuts = matches ? matches.length : 0;
    } catch {
        // signals are optional enrichment
    }
    return signals;
}

// Blend the LLM hook score with measured signals so the number is defensible, not vibes.
function blendViralityScore(baseScore, signals, duration) {
    let score = Number(baseScore) || 85;
    const reasons = [];
    if (Number.isFinite(signals?.meanVolumeDb)) {
        if (signals.meanVolumeDb > -18) {
            score += 3;
            reasons.push('Loud, high-energy audio throughout');
        } else if (signals.meanVolumeDb < -30) {
            score -= 3;
        }
    }
    if (Number.isFinite(signals?.maxVolumeDb) && signals.maxVolumeDb > -1.5) {
        score += 1;
    }
    const cutsPer10s = ((signals?.sceneCuts || 0) / Math.max(1, duration)) * 10;
    if (cutsPer10s >= 2.5) {
        score += 3;
        reasons.push('Frequent visual cuts keep it moving');
    }
    return { score: Math.max(50, Math.min(99, Math.round(score))), reasons };
}

// Shared video filter graph for both the interactive clip endpoint and background job renders.
// Handles framing (center / left / right / split / blur / auto_track), captions, polish and watermark.
async function buildClipVideoFilterGraph({
    inputPath,
    start,
    duration,
    outputWidth,
    outputHeight,
    cropMode,
    assPath,
    includeTransitions,
    progressBar = false,
    dynamicZoom = false,
    logoPath = null,
    logoPosition = 'top-right',
}) {
    const postFilters = [];
    if (assPath && fs.existsSync(assPath)) {
        const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
        postFilters.push(`ass='${escapedAss}'`);
    }
    if (includeTransitions && duration >= 1.5) {
        // Keep instant hook at 0:00 (no black opening frame!) and apply smooth outro fade
        const fadeDur = 0.4;
        const fadeOutStart = Math.max(0, duration - fadeDur).toFixed(3);
        postFilters.push(`fade=t=out:st=${fadeOutStart}:d=${fadeDur}`);
    }

    const polishFilters = [];
    if (dynamicZoom) {
        polishFilters.push(buildDynamicZoomFilter(outputWidth, outputHeight, duration));
    }

    const chainTail = [...polishFilters, ...postFilters].join(',');
    const tail = chainTail ? `,${chainTail}` : '';
    // Keep full headroom & edges on split-screen / blur-fit layouts (avoid zoom cropping faces or edges)
    const noZoomTail = postFilters.length > 0 ? `,${postFilters.join(',')}` : '';
    const normalizedCrop = String(cropMode || 'auto_track').toLowerCase();
    console.log(
        `[ClipFrame] cropMode=${normalizedCrop} size=${outputWidth}x${outputHeight} start=${start.toFixed(1)}s dur=${duration.toFixed(1)}s`
    );
    const filterParts = [];
    const hasLogo = Boolean(logoPath && fs.existsSync(logoPath));
    const wantBar = Boolean(progressBar);
    const finalLabel = hasLogo || wantBar ? '[vbase]' : '[v]';

    if (normalizedCrop === 'split_podcast' && outputHeight > outputWidth) {
        // 2-Speaker Podcast Split-Screen (Full Vertical Headroom + Local Neural Face Centering):
        // Uses offline UltraFace ONNX (~90ms) to locate the real left & right faces before horizontal crop.
        const halfH = Math.floor(outputHeight / 2);
        const dims = await probeVideoDimensions(inputPath);
        const halfScaledW = dims
            ? Math.max(outputWidth, Math.round((dims.width * halfH) / dims.height / 2) * 2)
            : Math.max(outputWidth, Math.round((16 * halfH) / 9 / 2) * 2);
        const { leftFaceX, rightFaceX } = await detectSplitPodcastCenters(
            inputPath,
            start,
            duration,
            VIDEO_TMP_DIR
        );
        const topX = computeExactCropX(leftFaceX, halfScaledW, outputWidth);
        const botX = computeExactCropX(rightFaceX, halfScaledW, outputWidth);
        console.log(
            `[SplitPodcast] leftFaceX=${leftFaceX.toFixed(2)} (topX=${topX}px), rightFaceX=${rightFaceX.toFixed(2)} (botX=${botX}px)`
        );
        filterParts.push(`[0:v]split=2[left_raw][right_raw]`);
        filterParts.push(`[left_raw]scale=${halfScaledW}:${halfH}:flags=lanczos,crop=${outputWidth}:${halfH}:${topX}:0[top_v]`);
        filterParts.push(`[right_raw]scale=${halfScaledW}:${halfH}:flags=lanczos,crop=${outputWidth}:${halfH}:${botX}:0[bot_v]`);
        filterParts.push(
            `[top_v][bot_v]vstack=inputs=2,drawbox=x=0:y=${halfH - 2}:w=${outputWidth}:h=4:color=black@0.85:t=fill${noZoomTail}${finalLabel}`
        );
    } else if (normalizedCrop === 'blur_fit' && outputHeight > outputWidth) {
        // Cinematic Full-Frame Blur Fit: full uncropped 16:9 frame centered over a silky blurred vertical backdrop
        filterParts.push(`[0:v]split=2[bg_raw][fg_raw]`);
        filterParts.push(
            `[bg_raw]scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=increase:flags=lanczos,crop=${outputWidth}:${outputHeight},boxblur=26:5,eq=brightness=-0.12[bg_v]`
        );
        filterParts.push(
            `[fg_raw]scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=decrease:flags=lanczos[fg_v]`
        );
        filterParts.push(`[bg_v][fg_v]overlay=(W-w)/2:(H-h)/2${noZoomTail}${finalLabel}`);
    } else if (normalizedCrop === 'auto_track' && outputHeight > outputWidth) {
        // Shot-aware Smart Face Framing:
        // - Single speaker / tight group -> exact centered 9:16 crop that snaps instantly on scene cuts
        // - 2 people side-by-side too wide for 9:16 -> automatic top/bottom face-centered split (neither face cut off!)
        // - 3+ people wide group shot -> automatic full-frame blur-fit so everyone stays visible
        const dims = await probeVideoDimensions(inputPath);
        if (dims) {
            try {
                const plan = await planShotAwareFaceFraming({
                    inputPath,
                    start,
                    duration,
                    dims,
                    outputWidth,
                    outputHeight,
                    tmpDir: VIDEO_TMP_DIR,
                    visionLocateFn: locateFacesInContactSheet,
                });
                const summary = (plan.shotsPlan || [])
                    .map((s) => `${s.mode}(${s.start.toFixed(1)}-${s.end.toFixed(1)}s)`)
                    .join(', ');
                console.log(
                    `[SmartFrame] detector=${plan.detector}, ${plan.shotsPlan.length} shot(s), ${plan.sampleCount} sample(s), panRange=${plan.panRange}px -> ${summary}`
                );
                const smartParts = buildSmartReframeFilterParts({
                    plan,
                    dims,
                    outputWidth,
                    outputHeight,
                    tail: plan.hasMultiFaceLayout ? noZoomTail : tail,
                    finalLabel,
                });
                filterParts.push(...smartParts);
            } catch (trackErr) {
                console.warn('[SmartFrame] failed, falling back to center crop:', trackErr?.message || trackErr);
                filterParts.push(
                    `[0:v]scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=increase:flags=lanczos,crop=${outputWidth}:${outputHeight}${tail}${finalLabel}`
                );
            }
        } else {
            console.warn('[SmartFrame] could not probe source dimensions; using center crop');
            filterParts.push(
                `[0:v]scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=increase:flags=lanczos,crop=${outputWidth}:${outputHeight}${tail}${finalLabel}`
            );
        }
    } else {
        let cropExpr = `crop=${outputWidth}:${outputHeight}`;
        if (normalizedCrop === 'left') {
            cropExpr = `crop=${outputWidth}:${outputHeight}:0:(ih-${outputHeight})/2`;
        } else if (normalizedCrop === 'right') {
            cropExpr = `crop=${outputWidth}:${outputHeight}:iw-${outputWidth}:(ih-${outputHeight})/2`;
        }
        filterParts.push(
            `[0:v]scale=${outputWidth}:${outputHeight}:force_original_aspect_ratio=increase:flags=lanczos,${cropExpr}${tail}${finalLabel}`
        );
    }

    const extraInputs = [];
    if (hasLogo) {
        extraInputs.push('-i', logoPath);
    }

    let lastLabel = 'vbase';
    if (wantBar) {
        // Animated watch-progress bar: a solid overlay slides left->right, revealing itself at the bottom.
        const barHeight = Math.max(6, Math.round(outputHeight * 0.006));
        const barIdx = hasLogo ? 2 : 1;
        const barDuration = Math.max(0.1, duration).toFixed(3);
        extraInputs.push('-f', 'lavfi', '-i', `color=c=0x00E5FF@0.9:s=${outputWidth}x${barHeight}:r=30`);
        filterParts.push(`[${barIdx}:v]format=rgba[bar]`);
        const barLabel = hasLogo ? 'vbar' : 'v';
        filterParts.push(
            `[${lastLabel}][bar]overlay=x='-${outputWidth}+${outputWidth}*t/${barDuration}':y=${outputHeight - barHeight}[${barLabel}]`
        );
        lastLabel = barLabel;
    }

    if (hasLogo) {
        const logoWidth = Math.max(24, Math.round(Math.min(outputWidth * 0.18, outputHeight * 0.14) / 2) * 2);
        const margin = Math.round(outputWidth * 0.04);
        const pos = String(logoPosition || 'top-right').toLowerCase();
        let xExpr = `W-w-${margin}`;
        let yExpr = String(margin);
        if (pos === 'top-left') {
            xExpr = String(margin);
        } else if (pos === 'bottom-left') {
            xExpr = String(margin);
            yExpr = `H-h-${margin}`;
        } else if (pos === 'bottom-right') {
            yExpr = `H-h-${margin}`;
        } else if (pos === 'center') {
            xExpr = '(W-w)/2';
            yExpr = '(H-h)/2';
        }
        filterParts.push(`[1:v]scale=${logoWidth}:-2:flags=lanczos,format=rgba,colorchannelmixer=aa=0.9[wm]`);
        filterParts.push(`[${lastLabel}][wm]overlay=${xExpr}:${yExpr}[v]`);
    }

    return { filterComplex: filterParts.join(';'), extraInputs };
}

app.post('/api/video/upload', requireAuth, (req, res) => {
    cleanupOldTempVideos();
    ensureVideoTmpDir();

    const uploadId = crypto.randomUUID();
    const filePath = path.join(VIDEO_TMP_DIR, `${uploadId}.mp4`);
    const writeStream = fs.createWriteStream(filePath);
    let totalBytes = 0;
    let aborted = false;

    const cleanup = () => {
        try {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
            // ignore
        }
    };

    req.on('data', (chunk) => {
        if (aborted) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_VIDEO_UPLOAD_BYTES) {
            aborted = true;
            writeStream.destroy();
            cleanup();
            if (!res.headersSent) {
                res.status(413).json({ error: 'Video file exceeds 5 GB limit' });
            }
            req.destroy();
        }
    });

    req.on('error', (err) => {
        aborted = true;
        writeStream.destroy();
        cleanup();
        if (!res.headersSent) {
            res.status(500).json({ error: `Upload stream error: ${err.message}` });
        }
    });

    writeStream.on('error', (err) => {
        aborted = true;
        cleanup();
        if (!res.headersSent) {
            res.status(500).json({ error: `Disk write error: ${err.message}` });
        }
    });

    writeStream.on('finish', () => {
        if (aborted || res.headersSent) return;
        if (totalBytes === 0) {
            cleanup();
            return res.status(400).json({ error: 'Empty video upload' });
        }
        return res.json({ uploadId, size: totalBytes });
    });

    req.pipe(writeStream);
});

app.get('/api/video/stream/:uploadId', (req, res, next) => {
    if (!req.headers.authorization && typeof req.query.token === 'string' && req.query.token.trim()) {
        req.headers.authorization = `Bearer ${req.query.token.trim()}`;
    }
    return requireAuth(req, res, next);
}, (req, res) => {
    const uploadId = String(req.params.uploadId || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(uploadId)) {
        return res.status(400).json({ error: 'Invalid uploadId' });
    }
    const filePath = path.join(VIDEO_TMP_DIR, `${uploadId}.mp4`);
    if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'Video expired or not found' });
    }
    res.setHeader('Content-Type', 'video/mp4');
    return res.sendFile(filePath);
});

// Convert incompatible mobile phone codecs (HEVC/H.265, 10-bit HDR, MOV) to universal H.264 MP4 for Studio preview
app.post('/api/video/transcode-preview', requireAuth, (req, res) => {
    cleanupOldTempVideos();
    ensureVideoTmpDir();

    const MAX_PREVIEW_BYTES = 250 * 1024 * 1024; // 250 MB
    const rawId = crypto.randomUUID();
    const outId = crypto.randomUUID();
    const srcPath = path.join(VIDEO_TMP_DIR, `${rawId}_src.bin`);
    const outPath = path.join(VIDEO_TMP_DIR, `${outId}.mp4`);
    const writeStream = fs.createWriteStream(srcPath);
    let totalBytes = 0;
    let aborted = false;

    const cleanupSrc = () => {
        try {
            if (fs.existsSync(srcPath)) fs.unlinkSync(srcPath);
        } catch {
            // ignore
        }
    };
    const cleanupOut = () => {
        try {
            if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
        } catch {
            // ignore
        }
    };

    req.on('data', (chunk) => {
        if (aborted) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_PREVIEW_BYTES) {
            aborted = true;
            writeStream.destroy();
            cleanupSrc();
            if (!res.headersSent) {
                res.status(413).json({ error: 'Video exceeds 250 MB preview conversion limit' });
            }
            req.destroy();
        }
    });

    req.on('error', (err) => {
        aborted = true;
        writeStream.destroy();
        cleanupSrc();
        if (!res.headersSent) {
            res.status(500).json({ error: `Upload stream error: ${err.message}` });
        }
    });

    writeStream.on('error', (err) => {
        aborted = true;
        cleanupSrc();
        if (!res.headersSent) {
            res.status(500).json({ error: `Disk write error: ${err.message}` });
        }
    });

    writeStream.on('finish', async () => {
        if (aborted || res.headersSent) return;
        if (totalBytes === 0) {
            cleanupSrc();
            return res.status(400).json({ error: 'Empty video upload' });
        }
        try {
            await execFileAsync(
                'ffmpeg',
                [
                    '-y',
                    '-i',
                    srcPath,
                    '-c:v',
                    'libx264',
                    '-preset',
                    'ultrafast',
                    '-crf',
                    '24',
                    '-pix_fmt',
                    'yuv420p',
                    '-vf',
                    "scale='min(1280,iw)':-2",
                    '-c:a',
                    'aac',
                    '-b:a',
                    '128k',
                    '-movflags',
                    '+faststart',
                    outPath,
                ],
                { timeout: 120000, maxBuffer: 10 * 1024 * 1024 }
            );
            cleanupSrc();
            return res.json({ uploadId: outId });
        } catch (err) {
            cleanupSrc();
            cleanupOut();
            console.error('Preview transcode failed:', err?.stderr || err?.message || err);
            return res.status(422).json({ error: 'Could not convert this video format for preview.' });
        }
    });

    req.pipe(writeStream);
});

// In-memory store for live YouTube import progress (auto-pruned after 30 min)
const youtubeImportJobs = new Map();
const YT_IMPORT_JOB_TTL_MS = 30 * 60 * 1000;

function cleanupOldYoutubeImportJobs() {
    const now = Date.now();
    for (const [id, job] of youtubeImportJobs.entries()) {
        if (now - (job.updatedAt || 0) > YT_IMPORT_JOB_TTL_MS) {
            youtubeImportJobs.delete(id);
        }
    }
}

function runYtdlpWithProgress(ytArgs, ytPath, onProgress) {
    return new Promise((resolve, reject) => {
        const child = spawn('yt-dlp', ytArgs, {
            env: {
                ...process.env,
                PATH: ytPath,
                PYTHONUNBUFFERED: '1',
            },
            windowsHide: true,
        });

        let title = '';
        let stderrBuf = '';
        let stdoutTail = '';
        let stderrTail = '';
        let streamIndex = 0; // 0 = connecting, 1 = video stream, 2 = audio stream
        let lastRawPct = 0;
        let settled = false;

        const timeoutId = setTimeout(() => {
            if (!settled) {
                settled = true;
                try {
                    child.kill('SIGKILL');
                } catch {
                    // ignore
                }
                reject(new Error('YouTube download timed out after 10 minutes.'));
            }
        }, 600000);

        const handleLine = (rawLine) => {
            const line = String(rawLine || '').trim();
            if (!line) return;

            if (line.startsWith('REVO_TITLE:')) {
                const parsedTitle = line.slice('REVO_TITLE:'.length).trim();
                if (parsedTitle) title = parsedTitle;
                return;
            }

            if (line.startsWith('[youtube]') || line.startsWith('[info]')) {
                onProgress?.({ progress: 6, stage: 'Fetching video info from YouTube...' });
                return;
            }

            if (line.startsWith('[download] Destination:')) {
                streamIndex++;
                lastRawPct = 0;
                onProgress?.({
                    progress: streamIndex === 1 ? 8 : 73,
                    stage: streamIndex === 1 ? 'Downloading video (0%)...' : 'Downloading audio (0%)...',
                });
                return;
            }

            if (line.startsWith('[Merger]') || line.includes('Merging formats')) {
                onProgress?.({ progress: 83, stage: 'Merging video & audio...', speed: '', eta: '' });
                return;
            }

            // Custom template: REVO_PROG| 42.3%| 8.42MiB/s|00:08  OR standard [download] 42.3% ...
            let pct = null;
            let speed = '';
            let eta = '';
            if (line.startsWith('REVO_PROG|')) {
                const parts = line.split('|');
                const pMatch = String(parts[1] || '').match(/([\d.]+)%/);
                if (pMatch) pct = Math.max(0, Math.min(100, Number(pMatch[1])));
                speed = String(parts[2] || '').replace(/NA|Unknown/gi, '').trim();
                eta = String(parts[3] || '').replace(/NA|Unknown/gi, '').trim();
            } else {
                const dlMatch = line.match(/\[download\]\s+([\d.]+)%/);
                if (dlMatch) {
                    pct = Math.max(0, Math.min(100, Number(dlMatch[1])));
                    const spdMatch = line.match(/at\s+([^\s]+)\s+/);
                    const etaMatch = line.match(/ETA\s+([^\s]+)/);
                    if (spdMatch && !/Unknown/i.test(spdMatch[1])) speed = spdMatch[1];
                    if (etaMatch && !/Unknown/i.test(etaMatch[1])) eta = etaMatch[1];
                }
            }

            if (pct !== null && Number.isFinite(pct)) {
                if (streamIndex === 0) streamIndex = 1;
                if (streamIndex === 1 && lastRawPct >= 90 && pct < 25) {
                    streamIndex = 2;
                }
                lastRawPct = pct;

                // Map stream 1 (video) -> 8..72%, stream 2 (audio) -> 73..81%
                const mapped =
                    streamIndex <= 1
                        ? Math.round(8 + (pct / 100) * 64)
                        : Math.round(73 + (pct / 100) * 8);
                const label = streamIndex <= 1 ? 'Downloading video' : 'Downloading audio';
                const extra = [speed, eta ? `ETA ${eta}` : ''].filter(Boolean).join(' · ');
                onProgress?.({
                    progress: Math.min(81, Math.max(8, mapped)),
                    stage: `${label} (${Math.round(pct)}%)${extra ? ` · ${extra}` : ''}`,
                    speed,
                    eta,
                });
            }
        };

        const feedChunk = (chunk, isErr) => {
            const text = chunk.toString('utf8');
            if (isErr) stderrBuf = (stderrBuf + text).slice(-16000);
            const combined = (isErr ? stderrTail : stdoutTail) + text;
            const parts = combined.split(/\r\n|\n|\r/);
            const remainder = parts.pop() || '';
            if (isErr) stderrTail = remainder;
            else stdoutTail = remainder;
            for (const line of parts) handleLine(line);
        };

        child.stdout.on('data', (c) => feedChunk(c, false));
        child.stderr.on('data', (c) => feedChunk(c, true));

        child.on('error', (err) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeoutId);
            reject(err);
        });

        child.on('close', (code) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeoutId);
            if (stdoutTail) handleLine(stdoutTail);
            if (stderrTail) handleLine(stderrTail);
            if (code === 0) {
                resolve({ title: title || 'YouTube Video' });
            } else {
                const err = new Error(stderrBuf.trim() || `yt-dlp exited with code ${code}`);
                err.stderr = stderrBuf;
                reject(err);
            }
        });
    });
}

async function executeYoutubeImport({ parsedUrl, onProgress }) {
    const uploadId = crypto.randomUUID();
    const filePath = path.join(VIDEO_TMP_DIR, `${uploadId}.mp4`);
    const frameFiles = [];

    let tmpCookiesPath = '';
    const cleanupCookies = () => {
        if (!tmpCookiesPath) return;
        try {
            if (fs.existsSync(tmpCookiesPath)) fs.unlinkSync(tmpCookiesPath);
        } catch {
            // ignore
        }
        tmpCookiesPath = '';
    };

    const cleanup = () => {
        cleanupCookies();
        try {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
            // ignore
        }
        for (const f of frameFiles) {
            try {
                if (fs.existsSync(f)) fs.unlinkSync(f);
            } catch {
                // ignore
            }
        }
    };

    try {
        onProgress?.({ progress: 4, stage: 'Connecting to YouTube...' });

        // Copy cookies file per request so read-only mounts work and concurrent yt-dlp jobs never race
        const configuredCookiesPath = resolveYtdlpCookiesPath();
        if (configuredCookiesPath) {
            tmpCookiesPath = path.join(VIDEO_TMP_DIR, `yt_cookies_${uploadId}.txt`);
            fs.copyFileSync(configuredCookiesPath, tmpCookiesPath);
            try {
                fs.chmodSync(tmpCookiesPath, 0o600);
            } catch {
                // ignore on platforms without POSIX chmod
            }
        }

        const jsRuntime = resolveYtdlpJsRuntime();
        const pluginDirs = String(process.env.YTDLP_PLUGIN_DIRS || '').trim();
        const potBaseUrl = String(process.env.YTDLP_POT_BASE_URL || 'http://172.17.0.1:4416').trim();

        // Download up to 1080p Full HD MP4 via yt-dlp (capped at 500MB) with live progress lines
        const ytArgs = [
            ...(tmpCookiesPath ? ['--cookies', tmpCookiesPath] : []),
            ...(jsRuntime ? ['--js-runtimes', jsRuntime] : []),
            ...(pluginDirs ? ['--plugin-dirs', pluginDirs] : []),
            ...(potBaseUrl ? ['--extractor-args', `youtubepot-bgutilhttp:base_url=${potBaseUrl}`] : []),
            '--remote-components', 'ejs:github',
            '--no-playlist',
            '--no-warnings',
            '--no-simulate',
            '--progress',
            '--newline',
            '--progress-template', 'download:REVO_PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
            '--max-filesize', '500M',
            '-f', 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080][ext=mp4]/best[ext=mp4]/best',
            '--merge-output-format', 'mp4',
            '--print', 'after_move:REVO_TITLE:%(title)s',
            '-o', filePath,
            parsedUrl.toString(),
        ];

        const basePath = process.env.PATH || '';
        const ytPath =
            process.platform === 'win32' || basePath.split(':').includes('/usr/local/bin')
                ? basePath
                : `/usr/local/bin${basePath ? `:${basePath}` : ''}`;

        let title = 'YouTube Video';
        try {
            const ytRes = await runWithVideoQueue(() =>
                runYtdlpWithProgress(ytArgs, ytPath, onProgress)
            );
            title = ytRes?.title || 'YouTube Video';
        } finally {
            cleanupCookies();
        }

        if (!fs.existsSync(filePath)) {
            throw new Error('Video could not be downloaded. It may exceed 500MB or be unavailable.');
        }

        const stat = fs.statSync(filePath);
        onProgress?.({ progress: 86, stage: 'Reading video metadata...', speed: '', eta: '' });

        // Probe exact duration & dimensions with ffprobe
        let duration = 60;
        let width = 1280;
        let height = 720;
        try {
            const { stdout: probeOut } = await execFileAsync('ffprobe', [
                '-v', 'error',
                '-select_streams', 'v:0',
                '-show_entries', 'stream=width,height:format=duration',
                '-of', 'json',
                filePath,
            ], { timeout: 20000 });
            const parsed = JSON.parse(probeOut || '{}');
            const parsedDur = Number(parsed?.format?.duration || 0);
            if (Number.isFinite(parsedDur) && parsedDur > 0) duration = parsedDur;
            const st = Array.isArray(parsed?.streams) ? parsed.streams[0] : null;
            if (st?.width) width = Number(st.width);
            if (st?.height) height = Number(st.height);
        } catch (probeErr) {
            console.warn('ffprobe warning on imported YouTube video:', probeErr?.message || probeErr);
        }

        onProgress?.({ progress: 91, stage: 'Scanning scene cuts, audio peaks & sharp frames...' });

        // Run deterministic signal analysis (scene cuts, audio energy/silences, sharpness-scored frames + contact sheet)
        let signals = null;
        let frames = [];
        try {
            const targetFrameCount = Math.min(12, Math.max(6, Math.ceil(duration / 15)));
            signals = await analyzeVideoSignals(filePath, {
                tmpDir: VIDEO_TMP_DIR,
                maxFrames: targetFrameCount,
                mode: 'full',
                buildContactSheet: true,
                frameMaxWidth: 640,
            });
            frames = (signals.frames || []).map((f) => f.url).filter(Boolean);
        } catch (sigErr) {
            console.warn('Signal analysis fallback on YouTube import:', sigErr?.message || sigErr);
        }

        // Fallback to uniform preview frames if signal analysis yielded none
        if (frames.length === 0) {
            const frameCount = Math.min(10, Math.max(6, Math.ceil(duration / 15)));
            const safeStart = duration > 2 ? 0.5 : 0;
            const safeSpan = Math.max(1, duration - safeStart - 0.5);

            for (let i = 0; i < frameCount; i++) {
                const ts = safeStart + (safeSpan * (i + 0.5)) / frameCount;
                const outImg = path.join(VIDEO_TMP_DIR, `yt_frame_${uploadId}_${i}.jpg`);
                frameFiles.push(outImg);
                try {
                    await execFileAsync('ffmpeg', [
                        '-y',
                        '-ss', ts.toFixed(3),
                        '-i', filePath,
                        '-frames:v', '1',
                        '-vf', "scale='min(640,iw)':-2",
                        '-q:v', '4',
                        outImg,
                    ], { timeout: 20000 });
                    if (fs.existsSync(outImg)) {
                        const b64 = fs.readFileSync(outImg).toString('base64');
                        frames.push(`data:image/jpeg;base64,${b64}`);
                    }
                } catch {
                    // skip individual frame errors
                }
            }

            // Clean up temporary frame JPEGs (keep the downloaded MP4 for clipping!)
            for (const f of frameFiles) {
                try {
                    if (fs.existsSync(f)) fs.unlinkSync(f);
                } catch {
                    // ignore
                }
            }
        }

        onProgress?.({ progress: 100, stage: 'Import complete!' });

        return {
            uploadId,
            title,
            duration,
            width,
            height,
            size: stat.size,
            frames,
            signals,
            previewUrl: `/api/video/stream/${uploadId}`,
        };
    } catch (err) {
        cleanup();
        const rawErr = String(err?.stderr || err?.message || 'YouTube import failed');
        console.error('YouTube import error:', rawErr.slice(0, 400));
        let friendly = 'Could not import that YouTube video. Try another public video or upload the MP4 directly.';
        if (/Sign in to confirm|bot|cookies/i.test(rawErr)) {
            friendly = 'YouTube temporarily blocked automated download for this video. Please download the MP4 and upload it directly.';
        } else if (/Private video|Video unavailable|members-only/i.test(rawErr)) {
            friendly = 'This YouTube video is private, members-only, or unavailable.';
        } else if (/max-filesize|File is larger/i.test(rawErr)) {
            friendly = 'This YouTube video exceeds the 500MB import limit. Please upload a shorter clip or local file.';
        }
        const wrapped = new Error(friendly);
        throw wrapped;
    }
}

app.get('/api/video/import-url/status/:importJobId', requireAuth, (req, res) => {
    cleanupOldYoutubeImportJobs();
    const job = youtubeImportJobs.get(req.params.importJobId);
    if (!job || job.userId !== req.user.id) {
        return res.status(404).json({ error: 'Import job not found or expired.' });
    }
    return res.json({
        importJobId: job.id,
        status: job.status,
        progress: job.progress,
        stage: job.stage,
        speed: job.speed || '',
        eta: job.eta || '',
        result: job.status === 'completed' ? job.result : null,
        error: job.status === 'failed' ? job.error : null,
    });
});

app.post('/api/video/import-url', requireAuth, async (req, res) => {
    cleanupOldTempVideos();
    cleanupOldYoutubeImportJobs();
    ensureVideoTmpDir();

    const rawUrl = String(req.body?.url || '').trim();
    if (!rawUrl) {
        return res.status(400).json({ error: 'Please enter a YouTube URL' });
    }

    let parsedUrl;
    try {
        parsedUrl = new URL(rawUrl);
    } catch {
        return res.status(400).json({ error: 'Invalid URL format' });
    }

    const host = parsedUrl.hostname.toLowerCase();
    const isYouTube =
        host === 'youtu.be' ||
        host === 'youtube.com' ||
        host === 'www.youtube.com' ||
        host === 'm.youtube.com';

    if (!['http:', 'https:'].includes(parsedUrl.protocol) || !isYouTube) {
        return res.status(400).json({
            error: 'Please paste a valid YouTube link (youtube.com or youtu.be)',
        });
    }

    // Async mode with real-time percentage tracking via /api/video/import-url/status/:importJobId
    if (req.body?.async === true) {
        const importJobId = crypto.randomUUID();
        const job = {
            id: importJobId,
            userId: req.user.id,
            status: 'downloading',
            progress: 3,
            stage: 'Connecting to YouTube...',
            speed: '',
            eta: '',
            result: null,
            error: null,
            updatedAt: Date.now(),
        };
        youtubeImportJobs.set(importJobId, job);

        // Kick off download & signal analysis in background and stream live progress updates into job
        (async () => {
            try {
                const result = await executeYoutubeImport({
                    parsedUrl,
                    onProgress: (patch) => {
                        if (typeof patch?.progress === 'number') {
                            job.progress = Math.max(job.progress, Math.min(99, Math.round(patch.progress)));
                        }
                        if (patch?.stage) job.stage = patch.stage;
                        if (patch?.speed !== undefined) job.speed = patch.speed;
                        if (patch?.eta !== undefined) job.eta = patch.eta;
                        job.updatedAt = Date.now();
                    },
                });
                job.status = 'completed';
                job.progress = 100;
                job.stage = 'Import complete!';
                job.result = result;
                job.updatedAt = Date.now();
            } catch (err) {
                job.status = 'failed';
                job.error = err?.message || 'Could not import that YouTube video.';
                job.updatedAt = Date.now();
            }
        })();

        return res.json({
            importJobId,
            status: job.status,
            progress: job.progress,
            stage: job.stage,
        });
    }

    // Backwards-compatible synchronous mode
    try {
        const result = await executeYoutubeImport({ parsedUrl });
        return res.json(result);
    } catch (err) {
        return res.status(400).json({ error: err?.message || 'YouTube import failed' });
    }
});

app.post('/api/video/extract-frames', requireAuth, (req, res) => {
    cleanupOldTempVideos();
    ensureVideoTmpDir();

    const startParam = Math.max(0, Number(req.query.start || 0) || 0);
    const endParam = Math.max(0, Number(req.query.end || 0) || 0);
    const frameCount = Math.min(8, Math.max(1, Number(req.query.count || 5) || 5));

    const jobId = crypto.randomUUID();
    const inputPath = path.join(VIDEO_TMP_DIR, `frames_in_${jobId}.bin`);
    const outFiles = [];
    const writeStream = fs.createWriteStream(inputPath);
    let totalBytes = 0;
    let aborted = false;

    const cleanupAll = () => {
        try {
            if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
        } catch {
            // ignore
        }
        for (const f of outFiles) {
            try {
                if (fs.existsSync(f)) fs.unlinkSync(f);
            } catch {
                // ignore
            }
        }
    };

    req.on('data', (chunk) => {
        if (aborted) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_VIDEO_UPLOAD_BYTES) {
            aborted = true;
            writeStream.destroy();
            cleanupAll();
            if (!res.headersSent) {
                res.status(413).json({ error: 'Video file exceeds 5 GB limit' });
            }
            req.destroy();
        }
    });

    req.on('error', (err) => {
        aborted = true;
        writeStream.destroy();
        cleanupAll();
        if (!res.headersSent) {
            res.status(500).json({ error: `Video stream error: ${err.message}` });
        }
    });

    writeStream.on('error', (err) => {
        aborted = true;
        cleanupAll();
        if (!res.headersSent) {
            res.status(500).json({ error: `Disk write error: ${err.message}` });
        }
    });

    writeStream.on('finish', async () => {
        if (aborted || res.headersSent) return;
        if (totalBytes === 0) {
            cleanupAll();
            return res.status(400).json({ error: 'Empty video file' });
        }

        try {
            let duration = 0;
            try {
                const { stdout } = await execFileAsync('ffprobe', [
                    '-v', 'error',
                    '-show_entries', 'format=duration',
                    '-of', 'default=noprint_wrappers=1:nokey=1',
                    inputPath,
                ]);
                duration = Math.max(0, parseFloat(String(stdout || '').trim()) || 0);
            } catch {
                duration = endParam > startParam ? endParam : 10;
            }

            const safeDur = duration > 0 ? duration : 10;
            const effectiveStart = Math.min(startParam, Math.max(0, safeDur - 0.2));
            const effectiveEnd = endParam > effectiveStart ? Math.min(endParam, safeDur) : safeDur;
            const span = Math.max(0.1, effectiveEnd - effectiveStart);

            const frames = [];
            for (let i = 0; i < frameCount; i++) {
                const t = frameCount === 1
                    ? effectiveStart
                    : Math.min(Math.max(0, effectiveStart + (span * i) / (frameCount - 1)), Math.max(0, safeDur - 0.1));
                const outPath = path.join(VIDEO_TMP_DIR, `frame_${jobId}_${i}.jpg`);
                outFiles.push(outPath);

                try {
                    await execFileAsync('ffmpeg', [
                        '-y',
                        '-ss', t.toFixed(2),
                        '-i', inputPath,
                        '-frames:v', '1',
                        '-vf', 'scale=min(1024\\,iw):-2',
                        '-q:v', '4',
                        outPath,
                    ], { maxBuffer: 5 * 1024 * 1024 });

                    if (fs.existsSync(outPath)) {
                        const buf = fs.readFileSync(outPath);
                        if (buf.length > 500) {
                            const base64 = buf.toString('base64');
                            frames.push({
                                id: `srv_frame_${Date.now()}_${i}`,
                                base64,
                                mimeType: 'image/jpeg',
                                url: `data:image/jpeg;base64,${base64}`,
                            });
                        }
                    }
                } catch (frameErr) {
                    console.warn(`FFmpeg single frame ${i} failed:`, frameErr?.message);
                }
            }

            cleanupAll();
            if (frames.length === 0) {
                return res.status(422).json({ error: 'Could not decode any video frames from this file.' });
            }
            return res.json({ duration: safeDur, frames });
        } catch (err) {
            cleanupAll();
            console.error('Server extract-frames error:', err?.message || err);
            return res.status(500).json({ error: 'Failed to extract frames from video.' });
        }
    });

    req.pipe(writeStream);
});

// Deterministic signal-first video analyzer (inspired by rea-video):
// Accepts either JSON `{ uploadId, start, end, maxFrames, mode }` or raw binary video body.
app.post('/api/video/analyze-signals', requireAuth, async (req, res) => {
    cleanupOldTempVideos();
    ensureVideoTmpDir();

    const contentType = String(req.headers['content-type'] || '').toLowerCase();

    // Path A: Analyze an already-uploaded server video by uploadId (zero re-upload!)
    if (contentType.includes('application/json')) {
        const {
            uploadId,
            start = 0,
            end = null,
            maxFrames = 12,
            mode = 'full',
            buildContactSheet = true,
        } = req.body || {};

        if (!isValidUploadId(uploadId)) {
            return res.status(400).json({ error: 'Valid uploadId is required.' });
        }
        const filePath = path.join(VIDEO_TMP_DIR, `${uploadId}.mp4`);
        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'Uploaded video expired or not found.' });
        }

        try {
            const analysis = await analyzeVideoSignals(filePath, {
                tmpDir: VIDEO_TMP_DIR,
                start: Math.max(0, Number(start) || 0),
                end: end !== null && end !== undefined && Number(end) > 0 ? Number(end) : null,
                maxFrames: Math.min(16, Math.max(4, Number(maxFrames) || 12)),
                mode: mode === 'thumbnail' ? 'thumbnail' : 'full',
                buildContactSheet: buildContactSheet !== false,
                frameMaxWidth: mode === 'thumbnail' ? 960 : 768,
            });
            return res.json(analysis);
        } catch (err) {
            console.error('Server analyze-signals (uploadId) error:', err?.message || err);
            return res.status(500).json({ error: 'Failed to analyze video signals.' });
        }
    }

    // Path B: Stream raw video file directly (used by Thumbnail Studio / direct uploads)
    const startParam = Math.max(0, Number(req.query.start || 0) || 0);
    const endParam = Math.max(0, Number(req.query.end || 0) || 0);
    const maxFrames = Math.min(16, Math.max(4, Number(req.query.count || req.query.maxFrames || 10) || 10));
    const mode = req.query.mode === 'thumbnail' ? 'thumbnail' : 'full';
    const buildContactSheet = req.query.contactSheet !== '0';

    const jobId = crypto.randomUUID();
    const inputPath = path.join(VIDEO_TMP_DIR, `signals_in_${jobId}.bin`);
    const writeStream = fs.createWriteStream(inputPath);
    let totalBytes = 0;
    let aborted = false;

    const cleanupInput = () => {
        try {
            if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
        } catch {
            // ignore
        }
    };

    req.on('data', (chunk) => {
        if (aborted) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_VIDEO_UPLOAD_BYTES) {
            aborted = true;
            writeStream.destroy();
            cleanupInput();
            if (!res.headersSent) {
                res.status(413).json({ error: 'Video file exceeds 5 GB limit' });
            }
            req.destroy();
        }
    });

    req.on('error', (err) => {
        aborted = true;
        writeStream.destroy();
        cleanupInput();
        if (!res.headersSent) {
            res.status(500).json({ error: `Video stream error: ${err.message}` });
        }
    });

    writeStream.on('error', (err) => {
        aborted = true;
        cleanupInput();
        if (!res.headersSent) {
            res.status(500).json({ error: `Disk write error: ${err.message}` });
        }
    });

    writeStream.on('finish', async () => {
        if (aborted || res.headersSent) return;
        if (totalBytes === 0) {
            cleanupInput();
            return res.status(400).json({ error: 'Empty video file' });
        }
        try {
            const analysis = await analyzeVideoSignals(inputPath, {
                tmpDir: VIDEO_TMP_DIR,
                start: startParam,
                end: endParam > startParam ? endParam : null,
                maxFrames,
                mode,
                buildContactSheet,
                frameMaxWidth: mode === 'thumbnail' ? 960 : 768,
            });
            cleanupInput();
            return res.json(analysis);
        } catch (err) {
            cleanupInput();
            console.error('Server analyze-signals (stream) error:', err?.message || err);
            return res.status(500).json({ error: 'Failed to analyze video signals.' });
        }
    });

    req.pipe(writeStream);
});

app.post('/api/video/clip', requireAuth, async (req, res) => {
    const {
        uploadId,
        startTime = 0,
        endTime = 15,
        aspectRatio = '9:16',
        fps = 30,
        includeAudio = true,
        includeTransitions = false,
        includeCaptions = false,
        captionStyle = 'hormozi',
        captionPosition = 'bottom',
        cropMode = 'auto_track',
        polish = {},
    } = req.body || {};

    if (!isValidUploadId(uploadId)) {
        return res.status(400).json({ error: 'Invalid uploadId' });
    }

    const inputPath = path.join(VIDEO_TMP_DIR, `${uploadId}.mp4`);
    if (!fs.existsSync(inputPath)) {
        return res.status(404).json({ error: 'Uploaded video expired or not found. Please try again.' });
    }

    const start = Math.max(0, Number(startTime) || 0);
    const end = Math.max(start + 1, Number(endTime) || start + 15);
    const duration = Math.max(1, end - start);

    let outputWidth = 1080;
    let outputHeight = 1920;
    if (aspectRatio === '16:9') {
        outputWidth = 1920;
        outputHeight = 1080;
    } else if (aspectRatio === '1:1') {
        outputWidth = 1080;
        outputHeight = 1080;
    } else if (aspectRatio === '4:5') {
        outputWidth = 1080;
        outputHeight = 1350;
    }

    const targetFps = Math.min(60, Math.max(15, Number(fps) || 30));
    const outputPath = path.join(VIDEO_TMP_DIR, `clip_${crypto.randomUUID()}.mp4`);
    let assPath = null;

    const removeTempFiles = () => {
        try {
            if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
        } catch {
            // ignore
        }
        try {
            if (assPath && fs.existsSync(assPath)) fs.unlinkSync(assPath);
        } catch {
            // ignore
        }
    };

    try {
        const audioAvailable = includeAudio !== false ? await hasAudioStream(inputPath) : false;

        if (includeCaptions && audioAvailable) {
            assPath = await generateClipCaptionsAss(
                inputPath,
                start,
                duration,
                outputWidth,
                outputHeight,
                captionStyle,
                captionPosition
            );
        }

        const wantProgressBar = polish?.progressBar !== false;
        const wantDynamicZoom = polish?.dynamicZoom !== false;
        const wantWatermark = polish?.watermark !== false;
        let logoPath = null;
        let logoPosition = 'top-right';
        if (wantWatermark) {
            try {
                const userDoc = await User.findById(req.user.id).select('brand_kit').lean();
                logoPath = decodeBrandLogo(userDoc?.brand_kit?.logo_data_url);
                logoPosition = userDoc?.brand_kit?.logo_position || 'top-right';
            } catch {
                // watermark is optional
            }
        }

        const { filterComplex, extraInputs } = await buildClipVideoFilterGraph({
            inputPath,
            start,
            duration,
            outputWidth,
            outputHeight,
            cropMode,
            assPath,
            includeTransitions,
            progressBar: wantProgressBar,
            dynamicZoom: wantDynamicZoom,
            logoPath,
            logoPosition,
        });

        let fullFilter = filterComplex;
        let useAudioFilter = false;
        if (audioAvailable && includeTransitions && duration >= 1.5) {
            const aFadeDur = 0.35;
            const aFadeOutStart = Math.max(0, duration - aFadeDur).toFixed(3);
            fullFilter += `;[0:a]afade=t=out:st=${aFadeOutStart}:d=${aFadeDur}[a]`;
            useAudioFilter = true;
        }

        const args = [
            '-y',
            '-threads', String(FFMPEG_THREADS_PER_JOB),
            '-ss', start.toFixed(3),
            '-i', inputPath,
            ...extraInputs,
            '-t', duration.toFixed(3),
            '-filter_complex', fullFilter,
            '-map', '[v]',
            '-c:v', 'libx264',
            '-preset', 'veryfast',
            '-crf', '18',
            '-pix_fmt', 'yuv420p',
            '-r', String(targetFps),
            '-movflags', '+faststart',
        ];

        if (audioAvailable) {
            args.push('-map', useAudioFilter ? '[a]' : '0:a', '-c:a', 'aac', '-b:a', '192k');
        } else {
            args.push('-an');
        }

        args.push(outputPath);

        try {
            await runWithVideoQueue(() => execFileAsync('ffmpeg', args, { maxBuffer: 10 * 1024 * 1024 }));
        } finally {
            if (logoPath) {
                try {
                    if (fs.existsSync(logoPath)) fs.unlinkSync(logoPath);
                } catch {
                    // ignore
                }
            }
        }
        const stat = fs.statSync(outputPath);
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Length', String(stat.size));
        res.setHeader('X-Clip-Width', String(outputWidth));
        res.setHeader('X-Clip-Height', String(outputHeight));
        res.setHeader('X-Captions-Applied', assPath ? 'true' : 'false');
        const readStream = fs.createReadStream(outputPath);
        readStream.on('close', removeTempFiles);
        readStream.on('error', (err) => {
            removeTempFiles();
            if (!res.headersSent) {
                res.status(500).json({ error: `Failed to stream clip: ${err.message}` });
            }
        });
        return readStream.pipe(res);
    } catch (err) {
        removeTempFiles();
        if (err && err.code === 'ENOENT') {
            return res.status(501).json({
                error: 'Native FFmpeg is not installed on this server',
                code: 'FFMPEG_UNAVAILABLE',
            });
        }
        console.error('Native FFmpeg clip error:', err?.stderr || err?.message || err);
        return res.status(500).json({
            error: `FFmpeg failed to cut clip: ${err?.message || 'unknown error'}`,
        });
    }
});

app.delete('/api/video/upload/:uploadId', requireAuth, (req, res) => {
    const { uploadId } = req.params;
    if (isValidUploadId(uploadId)) {
        const filePath = path.join(VIDEO_TMP_DIR, `${uploadId}.mp4`);
        try {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
            // ignore
        }
    }
    return res.json({ ok: true });
});

// ==================== BACKGROUND QUEUED REPURPOSE JOBS + EMAIL NOTIFICATIONS ====================

async function renderClipToLibraryFile({
    inputPath,
    outputPath,
    startTime,
    endTime,
    aspectRatio = '9:16',
    fps = 30,
    includeAudio = true,
    includeTransitions = false,
    includeCaptions = false,
    captionStyle = 'hormozi',
    captionPosition = 'bottom',
    cropMode = 'auto_track',
    polish = {},
    logoPath = null,
    logoPosition = 'top-right',
}) {
    const start = Math.max(0, Number(startTime) || 0);
    const end = Math.max(start + 1, Number(endTime) || start + 15);
    const duration = Math.max(1, end - start);

    let outputWidth = 1080;
    let outputHeight = 1920;
    if (aspectRatio === '16:9') {
        outputWidth = 1920;
        outputHeight = 1080;
    } else if (aspectRatio === '1:1') {
        outputWidth = 1080;
        outputHeight = 1080;
    } else if (aspectRatio === '4:5') {
        outputWidth = 1080;
        outputHeight = 1350;
    }

    const targetFps = Math.min(60, Math.max(15, Number(fps) || 30));
    let assPath = null;

    try {
        const audioAvailable = includeAudio !== false ? await hasAudioStream(inputPath) : false;

        if (includeCaptions && audioAvailable) {
            assPath = await generateClipCaptionsAss(
                inputPath,
                start,
                duration,
                outputWidth,
                outputHeight,
                captionStyle,
                captionPosition
            );
        }

        const wantProgressBar = polish?.progressBar !== false;
        const wantDynamicZoom = polish?.dynamicZoom !== false;
        const { filterComplex, extraInputs } = await buildClipVideoFilterGraph({
            inputPath,
            start,
            duration,
            outputWidth,
            outputHeight,
            cropMode,
            assPath,
            includeTransitions,
            progressBar: wantProgressBar,
            dynamicZoom: wantDynamicZoom,
            logoPath,
            logoPosition,
        });

        let fullFilter = filterComplex;
        let useAudioFilter = false;
        if (audioAvailable && includeTransitions && duration >= 1.5) {
            const aFadeDur = 0.35;
            const aFadeOutStart = Math.max(0, duration - aFadeDur).toFixed(3);
            fullFilter += `;[0:a]afade=t=out:st=${aFadeOutStart}:d=${aFadeDur}[a]`;
            useAudioFilter = true;
        }

        const args = [
            '-y',
            '-threads', String(FFMPEG_THREADS_PER_JOB),
            '-ss', start.toFixed(3),
            '-i', inputPath,
            ...extraInputs,
            '-t', duration.toFixed(3),
            '-filter_complex', fullFilter,
            '-map', '[v]',
            '-c:v', 'libx264',
            '-preset', 'veryfast',
            '-crf', '18',
            '-pix_fmt', 'yuv420p',
            '-r', String(targetFps),
            '-movflags', '+faststart',
        ];

        if (audioAvailable) {
            args.push('-map', useAudioFilter ? '[a]' : '0:a', '-c:a', 'aac', '-b:a', '192k');
        } else {
            args.push('-an');
        }
        args.push(outputPath);

        await execFileAsync('ffmpeg', args, { maxBuffer: 10 * 1024 * 1024 });

        // Extract the sharpest, brightest, highest-contrast poster frame across 5 interior candidates
        let thumbnailDataUrl = '';
        try {
            thumbnailDataUrl = await extractSmartPosterFrame(outputPath, {
                duration,
                maxWidth: 540,
                tmpDir: VIDEO_TMP_DIR,
            });
        } catch {
            // optional poster
        }

        const stat = fs.statSync(outputPath);
        const objectiveSignals = await analyzeClipObjectiveSignals({ inputPath, start, duration });
        return {
            width: outputWidth,
            height: outputHeight,
            size: stat.size,
            duration,
            captionsApplied: Boolean(assPath),
            thumbnailDataUrl,
            objectiveSignals,
        };
    } finally {
        try {
            if (assPath && fs.existsSync(assPath)) fs.unlinkSync(assPath);
        } catch {
            // ignore
        }
    }
}

app.get('/api/repurpose/queue-status', requireAuth, (_req, res) => {
    return res.json({
        active: activeVideoJobs,
        queued: videoJobQueue.length,
        maxConcurrent: MAX_CONCURRENT_VIDEO_JOBS,
    });
});

app.get('/api/repurpose/jobs', requireAuth, async (req, res) => {
    try {
        const jobs = await RepurposeJob.find({ user_id: req.user.id })
            .sort({ created_at: -1 })
            .limit(8)
            .lean();
        return res.json({
            jobs,
            queue: {
                active: activeVideoJobs,
                queued: videoJobQueue.length,
                maxConcurrent: MAX_CONCURRENT_VIDEO_JOBS,
            },
        });
    } catch (err) {
        console.error('List repurpose jobs error:', err);
        return res.status(500).json({ error: 'Failed to load repurpose jobs' });
    }
});

app.get('/api/repurpose/jobs/:jobId', requireAuth, async (req, res) => {
    try {
        const job = await RepurposeJob.findOne({ id: req.params.jobId, user_id: req.user.id }).lean();
        if (!job) {
            return res.status(404).json({ error: 'Job not found' });
        }
        return res.json({
            job,
            queue: {
                active: activeVideoJobs,
                queued: videoJobQueue.length,
                maxConcurrent: MAX_CONCURRENT_VIDEO_JOBS,
            },
        });
    } catch (err) {
        console.error('Get repurpose job error:', err);
        return res.status(500).json({ error: 'Failed to check job status' });
    }
});

app.post('/api/repurpose/jobs', requireAuth, async (req, res) => {
    try {
        const {
            uploadId,
            originalTitle = 'Video Repurpose',
            clipSpecs = [],
            includeCaptions = false,
            captionStyle = 'hormozi',
            captionPosition = 'bottom',
            cropMode = 'auto_track',
            includeTransitions = true,
            notifyByEmail = true,
            polish = {},
        } = req.body || {};

        if (!isValidUploadId(uploadId)) {
            return res.status(400).json({ error: 'Invalid uploadId' });
        }

        const inputPath = path.join(VIDEO_TMP_DIR, `${uploadId}.mp4`);
        if (!fs.existsSync(inputPath)) {
            return res.status(404).json({ error: 'Uploaded video expired or not found. Please upload again.' });
        }

        if (!Array.isArray(clipSpecs) || clipSpecs.length === 0) {
            return res.status(400).json({ error: 'No clip specifications provided' });
        }

        const safeSpecs = clipSpecs.slice(0, 12);
        const creditCost = safeSpecs.length >= 6 ? 5 : 3;

        // Pre-check credits on the server so closing the tab can never leak credits
        const userCredits = await UserCredits.findOne({ user_id: req.user.id }).lean();
        if (!userCredits || Number(userCredits.balance || 0) < creditCost) {
            return res.status(402).json({
                error: `Insufficient credits. You need ${creditCost} credits to generate ${safeSpecs.length} clips.`,
            });
        }

        const userDoc = await User.findById(req.user.id).select('email full_name').lean();
        const userEmail = userDoc?.email || req.user.email || '';
        const userName = userDoc?.full_name || '';

        const jobId = `job_${crypto.randomUUID()}`;
        const estimatedQueuePos = activeVideoJobs >= MAX_CONCURRENT_VIDEO_JOBS ? videoJobQueue.length + 1 : 0;
        const nowIso = new Date().toISOString();

        await RepurposeJob.create({
            id: jobId,
            user_id: req.user.id,
            user_email: userEmail,
            original_title: String(originalTitle || 'Video Repurpose').slice(0, 140),
            upload_id: uploadId,
            status: estimatedQueuePos > 0 ? 'queued' : 'processing',
            queue_position: estimatedQueuePos,
            progress: estimatedQueuePos > 0 ? 5 : 10,
            status_text:
                estimatedQueuePos > 0
                    ? `In queue (position #${estimatedQueuePos}) — safe to close tab, we'll email you when ready!`
                    : `Starting 1080p HD encoding for ${safeSpecs.length} clip${safeSpecs.length === 1 ? '' : 's'}...`,
            notify_email: notifyByEmail !== false,
            email_sent: false,
            clips: [],
            created_at: nowIso,
            updated_at: nowIso,
        });

        // Fire-and-forget background worker inside the concurrency queue
        runWithVideoQueue(async () => {
            ensureLibraryDir();
            const finishedClips = [];

            // Polish layer: subtle zoom + progress bar always available, brand watermark when the
            // user has uploaded a logo in their Brand Kit.
            const polishOptions = {
                progressBar: polish?.progressBar !== false,
                dynamicZoom: polish?.dynamicZoom !== false,
            };
            let logoPath = null;
            let logoPosition = 'top-right';
            if (polish?.watermark !== false) {
                try {
                    const brandDoc = await User.findById(req.user.id).select('brand_kit').lean();
                    logoPath = decodeBrandLogo(brandDoc?.brand_kit?.logo_data_url);
                    logoPosition = brandDoc?.brand_kit?.logo_position || 'top-right';
                } catch {
                    // watermark is optional
                }
            }

            await RepurposeJob.updateOne(
                { id: jobId },
                {
                    $set: {
                        status: 'processing',
                        queue_position: 0,
                        progress: 12,
                        status_text: `Encoding clip 1 of ${safeSpecs.length} in Full HD 1080p...`,
                        updated_at: new Date().toISOString(),
                    },
                }
            );

            for (let i = 0; i < safeSpecs.length; i++) {
                const spec = safeSpecs[i];
                const fileName = `${crypto.randomUUID()}.mp4`;
                const outputPath = path.join(LIBRARY_DIR, fileName);

                await RepurposeJob.updateOne(
                    { id: jobId },
                    {
                        $set: {
                            progress: Math.min(92, Math.round(15 + (i / safeSpecs.length) * 75)),
                            status_text: `Encoding clip ${i + 1} of ${safeSpecs.length} in Full HD 1080p${includeCaptions ? ' + AI Captions' : ''}...`,
                            updated_at: new Date().toISOString(),
                        },
                    }
                );

                const rendered = await renderClipToLibraryFile({
                    inputPath,
                    outputPath,
                    startTime: spec.startTime,
                    endTime: spec.endTime,
                    aspectRatio: spec.aspectRatio || '9:16',
                    fps: 30,
                    includeAudio: true,
                    includeTransitions,
                    includeCaptions,
                    captionStyle,
                    captionPosition,
                    cropMode,
                    polish: polishOptions,
                    logoPath,
                    logoPosition,
                });

                const hookTitle = String(spec.hookTitle || spec.title || `Viral Clip ${i + 1}`).slice(0, 120);
                const blendedScore = blendViralityScore(spec.viralityScore, rendered.objectiveSignals, rendered.duration);
                const viralityReasons = [
                    ...(Array.isArray(spec.viralityReasons) ? spec.viralityReasons.map((r) => String(r)) : []),
                    ...blendedScore.reasons,
                ].filter(Boolean).slice(0, 4);
                const workDoc = await UserWork.create({
                    user_id: req.user.id,
                    type: 'clip',
                    title: hookTitle,
                    platform: String(spec.platform || 'youtube_shorts').replace('_', ' '),
                    aspect_ratio: String(spec.aspectRatio || '9:16'),
                    mime_type: 'video/mp4',
                    file_name: fileName,
                    file_size: rendered.size,
                    expires_at: new Date(Date.now() + LIBRARY_TTL_MS),
                });

                finishedClips.push({
                    id: `clip_${workDoc._id.toString()}`,
                    library_work_id: workDoc._id.toString(),
                    repurposed_video_id: jobId,
                    clip_url: `/api/library/file/${workDoc._id.toString()}`,
                    clip_storage_path: fileName,
                    start_time: Number(spec.startTime) || 0,
                    end_time: Number(spec.endTime) || 15,
                    duration: rendered.duration,
                    virality_score: blendedScore.score,
                    engagement_score: Math.min(99, blendedScore.score),
                    title: hookTitle,
                    hook_title: hookTitle,
                    description: String(spec.socialCaption || ''),
                    hashtags: Array.isArray(spec.hashtags) ? spec.hashtags : ['#shorts', '#viral'],
                    thumbnail_url: rendered.thumbnailDataUrl || '',
                    transcript_snippet: String(spec.socialCaption || ''),
                    platform_format: spec.platform || 'youtube_shorts',
                    aspect_ratio: spec.aspectRatio || '9:16',
                    created_at: new Date().toISOString(),
                    metadata: {
                        frame_count: Math.ceil(rendered.duration * 30),
                        fps: 30,
                        resolution: `${rendered.width}x${rendered.height}`,
                        file_size: rendered.size,
                        audio_enabled: true,
                        captions_enabled: rendered.captionsApplied,
                        target_platforms: Array.isArray(spec.targetPlatforms) ? spec.targetPlatforms : [spec.platform || 'youtube_shorts'],
                        virality_reasons: viralityReasons,
                        objective_signals: rendered.objectiveSignals || null,
                        polish: {
                            progress_bar: polishOptions.progressBar,
                            dynamic_zoom: polishOptions.dynamicZoom,
                            watermark: Boolean(logoPath),
                        },
                    },
                });
            }

            if (logoPath) {
                try {
                    if (fs.existsSync(logoPath)) fs.unlinkSync(logoPath);
                } catch {
                    // ignore
                }
            }

            // Deduct credits atomically on the server after clips succeed
            const actualCost = finishedClips.length >= 6 ? 5 : 3;
            const updatedCreds = await UserCredits.findOneAndUpdate(
                { user_id: req.user.id, balance: { $gte: actualCost } },
                { $inc: { balance: -actualCost, total_spent: actualCost } },
                { returnDocument: 'after' }
            );
            if (updatedCreds) {
                await CreditTransaction.create({
                    user_id: req.user.id,
                    transaction_type: 'usage',
                    amount: -actualCost,
                    description: `Content Repurpose (${finishedClips.length} clips)`,
                    reference_id: jobId,
                });
                await CreditUsage.create({
                    user_id: req.user.id,
                    feature_type: 'Content Repurpose',
                    credits_used: actualCost,
                    metadata: { feature: 'content_repurpose', clipCount: finishedClips.length, jobId },
                });
            }

            let emailSent = false;
            if (notifyByEmail !== false && userEmail) {
                try {
                    const emailRes = await sendClipsReadyEmail({
                        toEmail: userEmail,
                        fullName: userName,
                        originalTitle: String(originalTitle || ''),
                        clips: finishedClips,
                    });
                    emailSent = Boolean(emailRes?.sent);
                } catch (mailErr) {
                    console.warn('Clips ready email failed:', mailErr?.message || mailErr);
                }
            }

            await RepurposeJob.updateOne(
                { id: jobId },
                {
                    $set: {
                        status: 'completed',
                        queue_position: 0,
                        progress: 100,
                        status_text: `All ${finishedClips.length} Full HD clips are ready!`,
                        clips: finishedClips,
                        email_sent: emailSent,
                        completed_at: new Date().toISOString(),
                        updated_at: new Date().toISOString(),
                    },
                }
            );
        }).catch(async (jobErr) => {
            console.error(`Background repurpose job ${jobId} failed:`, jobErr?.message || jobErr);
            try {
                await RepurposeJob.updateOne(
                    { id: jobId },
                    {
                        $set: {
                            status: 'failed',
                            queue_position: 0,
                            status_text: 'Processing failed',
                            error_message: jobErr?.message || 'Failed to generate clips',
                            updated_at: new Date().toISOString(),
                        },
                    }
                );
            } catch {
                // ignore
            }
        });

        return res.status(202).json({
            jobId,
            status: estimatedQueuePos > 0 ? 'queued' : 'processing',
            queuePosition: estimatedQueuePos,
            activeJobs: activeVideoJobs,
            queuedJobs: videoJobQueue.length,
            notifyEmail: notifyByEmail !== false ? userEmail : '',
        });
    } catch (err) {
        console.error('Create repurpose job error:', err);
        return res.status(500).json({ error: err?.message || 'Failed to start repurpose job' });
    }
});

// ==================== PUBLIC FREE TRIAL AI RESIZE (PER-DEVICE + OFFICE IP CEILING) ====================

const PUBLIC_FREE_AI_RESIZE_LIMIT = 2;          // 2 free tries per unique physical device
const PUBLIC_FREE_AI_RESIZE_IP_DAILY_CAP = 12;  // Safety cap per Wi-Fi IP per 24h (allows ~6 coworkers on same office Wi-Fi)

async function countFreeTrialUses(tool, ip, fingerprint) {
    if (fingerprint) {
        const deviceUses = await FreeTrialUsage.countDocuments({ tool, fingerprint });
        if (deviceUses >= PUBLIC_FREE_AI_RESIZE_LIMIT) {
            return deviceUses;
        }
        // Check office-wide 24h IP safety ceiling so bots can't abuse fake fingerprints
        if (ip && ip !== 'unknown') {
            const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
            const ipDailyUses = await FreeTrialUsage.countDocuments({
                tool,
                ip,
                created_at: { $gte: oneDayAgo },
            });
            if (ipDailyUses >= PUBLIC_FREE_AI_RESIZE_IP_DAILY_CAP) {
                return PUBLIC_FREE_AI_RESIZE_LIMIT;
            }
        }
        return deviceUses;
    }
    return FreeTrialUsage.countDocuments({ tool, ip });
}

app.get('/api/public/trial-status', async (req, res) => {
    try {
        const tool = String(req.query.tool || 'ai_resize');
        const ip = getClientIp(req);
        const fingerprint = getClientFingerprint(req);
        const used = await countFreeTrialUses(tool, ip, fingerprint);
        const limit = PUBLIC_FREE_AI_RESIZE_LIMIT;
        return res.json({
            tool,
            used,
            limit,
            remaining: Math.max(0, limit - used),
        });
    } catch (err) {
        console.error('Trial status error:', err);
        return res.json({ tool: 'ai_resize', used: 0, limit: PUBLIC_FREE_AI_RESIZE_LIMIT, remaining: PUBLIC_FREE_AI_RESIZE_LIMIT });
    }
});

app.post('/api/public/ai-resize', async (req, res) => {
    try {
        const ip = getClientIp(req);
        const fingerprint = getClientFingerprint(req);
        const used = await countFreeTrialUses('ai_resize', ip, fingerprint);

        if (used >= PUBLIC_FREE_AI_RESIZE_LIMIT) {
            return res.status(429).json({
                error: 'You have used your 2 free AI Smart Resizes. Create a free Crevo account to continue!',
                code: 'FREE_TRIAL_LIMIT_REACHED',
                used,
                limit: PUBLIC_FREE_AI_RESIZE_LIMIT,
                remaining: 0,
            });
        }

        const { imageBase64, mimeType = 'image/jpeg', aspectRatio = '16:9', targetLabel = 'YouTube Thumbnail (16:9)' } = req.body || {};
        if (!imageBase64 || typeof imageBase64 !== 'string') {
            return res.status(400).json({ error: 'Please upload an image to resize.' });
        }

        const validRatios = new Set(['16:9', '9:16', '1:1', '4:5', '1.91:1', '4:3', '3:4']);
        const safeRatio = validRatios.has(aspectRatio) ? aspectRatio : '16:9';
        const openrouterRatio = safeRatio === '1.91:1' ? '16:9' : safeRatio;

        const prompt = `Recompose and smart-resize this exact image to fit a ${safeRatio} (${targetLabel}) frame.
STRICT RULES:
1. Keep the EXACT same main subject, faces, products, colors, lighting, and any existing text sharp, uncropped, and centered cleanly in the new ${safeRatio} composition.
2. Intelligently extend/outpaint the background naturally to fill the new ${safeRatio} aspect ratio — NEVER stretch or distort the subject, and NEVER add black bars or borders.
3. Do NOT add any new watermarks, aspect ratio labels, or extra text that was not in the original image.
4. Output a crisp, studio-quality ${safeRatio} image ready for publishing.`;

        const contents = {
            parts: [
                { inlineData: { data: imageBase64, mimeType } },
                { text: prompt },
            ],
        };

        let result = null;
        const models = [
            ...(hasFalKey() ? ['fal:microsoft/mai-image-2.7/auto'] : []),
            'google/gemini-nano-banana-2.1',
            'google/gemini-3.1-flash-image',
        ];
        let lastErr = null;
        for (const model of models) {
            try {
                result = isFalModel(model)
                    ? await generateWithFal({
                          model,
                          contents,
                          config: {
                              responseModalities: ['IMAGE', 'TEXT'],
                              imageConfig: { aspectRatio: openrouterRatio },
                          },
                      })
                    : await generateWithOpenRouter({
                          model,
                          contents,
                          config: {
                              responseModalities: ['IMAGE', 'TEXT'],
                              imageConfig: { aspectRatio: openrouterRatio },
                          },
                      });
                const imgPart = result?.candidates?.[0]?.content?.parts?.find((p) => p?.inlineData?.data);
                if (imgPart?.inlineData?.data) {
                    await FreeTrialUsage.create({ tool: 'ai_resize', ip, fingerprint });
                    const newUsed = used + 1;
                    return res.json({
                        imageDataUrl: `data:${imgPart.inlineData.mimeType || 'image/png'};base64,${imgPart.inlineData.data}`,
                        used: newUsed,
                        limit: PUBLIC_FREE_AI_RESIZE_LIMIT,
                        remaining: Math.max(0, PUBLIC_FREE_AI_RESIZE_LIMIT - newUsed),
                    });
                }
            } catch (err) {
                lastErr = err;
                console.warn(`Public AI resize failed on ${model}:`, err?.message || err);
            }
        }

        return res.status(502).json({
            error: lastErr?.message || 'AI Smart Resize failed. Please try again.',
        });
    } catch (err) {
        console.error('Public AI resize error:', err);
        return res.status(500).json({ error: 'Failed to process AI Smart Resize.' });
    }
});

// ==================== ADMIN ROUTES (OWNER-ONLY) ====================

const ADMIN_EMAIL_SET = new Set(
    (process.env.ADMIN_EMAILS || 'sarcharo@gmail.com')
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean)
);

function requireAdmin(req, res, next) {
    return requireAuth(req, res, () => {
        const email = String(req.user?.email || '').trim().toLowerCase();
        if (!email || !ADMIN_EMAIL_SET.has(email)) {
            return res.status(403).json({ error: 'Admin access required' });
        }
        return next();
    });
}

app.get('/api/admin/overview', requireAdmin, async (_req, res) => {
    try {
        const [
            users,
            allCredits,
            payments,
            repurposedCount,
            viralClipsCount,
            freeTrials,
            subscribers,
            allUsages,
        ] = await Promise.all([
            User.find({}, { passwordHash: 0 }).sort({ created_at: -1 }).lean(),
            UserCredits.find({}).lean(),
            Payment.find({}).sort({ created_at: -1 }).limit(100).lean(),
            RepurposedVideo.countDocuments({}),
            ViralClip.countDocuments({}),
            FreeTrialUsage.find({}).sort({ created_at: -1 }).limit(100).lean(),
            NewsletterSubscriber.find({}).sort({ created_at: -1 }).limit(100).lean(),
            CreditUsage.find({}).sort({ created_at: -1 }).limit(2000).lean(),
        ]);

        const creditsByUser = new Map();
        let totalCreditsBalance = 0;
        let totalCreditsSpent = 0;
        for (const c of allCredits) {
            creditsByUser.set(String(c.user_id), c);
            totalCreditsBalance += Number(c.balance || 0);
            totalCreditsSpent += Number(c.total_spent || 0);
        }

        const paidByUser = new Map();
        const userEmailById = new Map();
        for (const u of users) {
            userEmailById.set(String(u._id), u.email);
        }

        let totalRevenueCents = 0;
        const paidUserIds = new Set();
        for (const p of payments) {
            const isPaid = p.status === 'succeeded' || p.status === 'completed' || p.status === 'paid';
            if (isPaid) {
                const cents = Number(p.amount_cents || 0);
                totalRevenueCents += cents;
                const uid = String(p.user_id);
                paidUserIds.add(uid);
                paidByUser.set(uid, (paidByUser.get(uid) || 0) + cents);
            }
        }

        const formattedUsers = users.map((u) => {
            const uid = String(u._id);
            const cred = creditsByUser.get(uid);
            const paidCents = paidByUser.get(uid) || 0;
            return {
                id: uid,
                email: u.email,
                signup_ip: u.signupIp || '-',
                created_at: u.created_at,
                balance: Number(cred?.balance || 0),
                total_earned: Number(cred?.total_earned || 0),
                total_spent: Number(cred?.total_spent || 0),
                total_paid_cents: paidCents,
                is_paid: paidCents > 0,
            };
        });

        const formattedPayments = payments.map((p) => ({
            id: String(p._id),
            user_id: String(p.user_id),
            email: userEmailById.get(String(p.user_id)) || p.user_id,
            amount_cents: Number(p.amount_cents || 0),
            currency: p.currency || 'usd',
            credits_purchased: Number(p.credits_purchased || 0),
            status: p.status || 'pending',
            pack_name: p.metadata?.pack_name || '',
            created_at: p.created_at,
        }));

        const totalFreeTrials = await FreeTrialUsage.countDocuments({});

        const classifyUsageActivity = (u) => {
            const p = String(u.platform || u.metadata?.platform || '').toLowerCase();
            const f = String(u.metadata?.feature || '').toLowerCase();
            const ft = String(u.feature_type || '').toLowerCase();

            if (p === 'youtube_improve') return { key: 'youtube_improve', label: 'Improve YouTube Thumbnail', icon: '✨' };
            if (p === 'youtube') return { key: 'youtube', label: 'YouTube Thumbnail', icon: '🎬' };
            if (p === 'podcast') return { key: 'podcast', label: 'Podcast Cover', icon: '🎙️' };
            if (p === 'tiktok') return { key: 'tiktok', label: 'TikTok / Shorts Cover', icon: '📱' };
            if (p === 'twitter_card' || p === 'twitter') return { key: 'twitter', label: 'Twitter / X Card', icon: '🐦' };
            if (p === 'resize') return { key: 'resize', label: 'Smart Image Resize', icon: '🪄' };
            if (f === 'content_repurpose' || ft === 'repurpose') return { key: 'repurpose', label: 'Video Repurpose (Viral Clips)', icon: '✂️' };
            if (f === 'image_generation' || ft === 'image_generation') return { key: 'image_generation', label: 'AI Image Generator', icon: '🖼️' };
            if (f === 'image_edit') return { key: 'image_edit', label: 'AI Image Edit', icon: '🖌️' };
            if (f === 'image_upscale') return { key: 'image_upscale', label: 'AI Image Upscale', icon: '🔍' };
            if (f === 'extract_faces') return { key: 'extract_faces', label: 'Video Face Extraction', icon: '👤' };
            if (f === 'analyze_video') return { key: 'analyze_video', label: 'Video Style Analysis', icon: '🧠' };
            if (f === 'video_generation' || ft === 'video_generation') return { key: 'video_generation', label: 'AI Video Generation', icon: '🎥' };
            if (ft === 'thumbnail') return { key: 'youtube', label: 'YouTube Thumbnail', icon: '🎬' };
            return { key: 'other', label: 'Other Studio Action', icon: '⚡' };
        };

        const activityMap = new Map();
        const recentActivity = [];
        let totalActivityRuns = 0;

        for (const u of allUsages) {
            const cat = classifyUsageActivity(u);
            totalActivityRuns += 1;
            let entry = activityMap.get(cat.key);
            if (!entry) {
                entry = {
                    key: cat.key,
                    label: cat.label,
                    icon: cat.icon,
                    runs: 0,
                    credits_used: 0,
                    userSet: new Set(),
                };
                activityMap.set(cat.key, entry);
            }
            entry.runs += 1;
            entry.credits_used += Number(u.credits_used || 0);
            if (u.user_id) entry.userSet.add(String(u.user_id));

            if (recentActivity.length < 100) {
                recentActivity.push({
                    id: String(u._id),
                    email: userEmailById.get(String(u.user_id)) || String(u.user_id || '-'),
                    activity_key: cat.key,
                    activity_label: cat.label,
                    activity_icon: cat.icon,
                    credits_used: Number(u.credits_used || 0),
                    created_at: u.created_at,
                });
            }
        }

        const activityBreakdown = Array.from(activityMap.values())
            .map((e) => ({
                key: e.key,
                label: e.label,
                icon: e.icon,
                runs: e.runs,
                unique_users: e.userSet.size,
                credits_used: e.credits_used,
                share_pct: totalActivityRuns > 0 ? Math.round((e.runs / totalActivityRuns) * 100) : 0,
            }))
            .sort((a, b) => b.runs - a.runs);

        return res.json({
            summary: {
                total_users: users.length,
                paid_users: paidUserIds.size,
                free_users: Math.max(0, users.length - paidUserIds.size),
                total_revenue_cents: totalRevenueCents,
                total_credits_balance: totalCreditsBalance,
                total_credits_spent: totalCreditsSpent,
                total_repurposed_videos: repurposedCount,
                total_viral_clips: viralClipsCount,
                total_free_trials: totalFreeTrials,
                total_subscribers: subscribers.length,
                total_activity_runs: totalActivityRuns,
            },
            activity_breakdown: activityBreakdown,
            recent_activity: recentActivity,
            users: formattedUsers,
            payments: formattedPayments,
            free_trials: freeTrials.map((t) => ({
                id: String(t._id),
                tool: t.tool,
                ip: t.ip,
                fingerprint: t.fingerprint || '-',
                created_at: t.created_at,
            })),
            subscribers: subscribers.map((s) => ({
                id: String(s._id),
                email: s.email,
                created_at: s.created_at,
            })),
        });
    } catch (err) {
        console.error('Admin overview error:', err);
        return res.status(500).json({ error: 'Failed to load admin overview' });
    }
});

app.post('/api/admin/users/:userId/credits', requireAdmin, async (req, res) => {
    try {
        const { userId } = req.params;
        const amount = Number(req.body?.amount);
        const note = String(req.body?.note || 'Admin bonus credits').trim().slice(0, 140);

        if (!Number.isFinite(amount) || amount === 0 || Math.abs(amount) > 100000) {
            return res.status(400).json({ error: 'Please provide a valid non-zero credit amount.' });
        }

        const updated = await UserCredits.findOneAndUpdate(
            { user_id: userId },
            {
                $inc: {
                    balance: amount,
                    ...(amount > 0 ? { total_earned: amount } : {}),
                },
                $set: { updated_at: new Date() },
            },
            { upsert: true, returnDocument: 'after' }
        );

        await CreditTransaction.create({
            user_id: userId,
            amount,
            transaction_type: amount > 0 ? 'bonus' : 'adjustment',
            description: note,
        });

        if (amount > 0) {
            const targetUser = await User.findById(userId, { email: 1 }).lean();
            if (targetUser?.email) {
                sendBonusCreditsEmail(targetUser.email, amount, note, updated.balance).catch(() => {});
            }
        }

        return res.json({
            ok: true,
            balance: updated.balance,
            total_earned: updated.total_earned,
        });
    } catch (err) {
        console.error('Admin credit update error:', err);
        return res.status(500).json({ error: 'Failed to update user credits' });
    }
});

// ==================== ADMIN MAILBUX INBOX (OWNER-ONLY) ====================

app.get('/api/admin/mail/messages', requireAdmin, async (req, res) => {
    try {
        const folder = String(req.query.folder || 'inbox');
        const limit = Number(req.query.limit || 30);
        const result = await listMailMessages(folder, limit);
        return res.json(result);
    } catch (err) {
        console.error('Admin mail list error:', err?.message || err);
        return res.status(500).json({ error: err?.message || 'Failed to load mailbox' });
    }
});

app.get('/api/admin/mail/messages/:id', requireAdmin, async (req, res) => {
    try {
        const msg = await getMailMessage(req.params.id);
        if (!msg) return res.status(404).json({ error: 'Message not found' });
        return res.json(msg);
    } catch (err) {
        console.error('Admin mail get error:', err?.message || err);
        return res.status(500).json({ error: err?.message || 'Failed to load message' });
    }
});

app.delete('/api/admin/mail/messages/:id', requireAdmin, async (req, res) => {
    try {
        await deleteMailMessage(req.params.id);
        return res.json({ ok: true });
    } catch (err) {
        console.error('Admin mail delete error:', err?.message || err);
        return res.status(500).json({ error: err?.message || 'Failed to delete message' });
    }
});

app.post('/api/admin/mail/send', requireAdmin, async (req, res) => {
    try {
        const { to, subject, body, inReplyTo, references } = req.body || {};
        if (!to || !subject || !body) {
            return res.status(400).json({ error: 'Recipient, subject, and message body are required.' });
        }
        const result = await sendMailMessage({ to, subject, body, inReplyTo, references });
        return res.json(result);
    } catch (err) {
        console.error('Admin mail send error:', err?.message || err);
        return res.status(500).json({ error: err?.message || 'Failed to send email' });
    }
});

// ==================== 7-DAY TEMPORARY USER WORK LIBRARY ====================

// ==================== POSTING STREAK ====================
const STREAK_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function computePostingStreak(daySet, todayKey) {
    const keyOf = (dt) => dt.toISOString().slice(0, 10);
    const cursor = new Date(`${todayKey}T12:00:00Z`);
    if (!daySet.has(todayKey)) cursor.setUTCDate(cursor.getUTCDate() - 1);
    let count = 0;
    while (daySet.has(keyOf(cursor))) {
        count += 1;
        cursor.setUTCDate(cursor.getUTCDate() - 1);
    }
    return count;
}

async function buildStreakPayload(userId, todayKey) {
    const rows = await PostedDay.find({ user_id: userId }).select('date_key').lean();
    const days = rows.map((r) => r.date_key).filter((d) => STREAK_DATE_RE.test(d)).sort();
    const daySet = new Set(days);
    return {
        count: computePostingStreak(daySet, todayKey),
        posted_today: daySet.has(todayKey),
        days: days.slice(-14),
    };
}

app.get('/api/streak', requireAuth, async (req, res) => {
    try {
        const todayKey = STREAK_DATE_RE.test(String(req.query.today || ''))
            ? String(req.query.today)
            : new Date().toISOString().slice(0, 10);
        const payload = await buildStreakPayload(req.user.id, todayKey);
        return res.json(payload);
    } catch (err) {
        console.error('Streak load error:', err);
        return res.status(500).json({ error: 'Failed to load streak' });
    }
});

app.post('/api/streak/posted', requireAuth, async (req, res) => {
    try {
        const dateKey = String(req.body?.dateKey || '');
        if (!STREAK_DATE_RE.test(dateKey)) {
            return res.status(400).json({ error: 'Invalid date key' });
        }
        await PostedDay.updateOne(
            { user_id: req.user.id, date_key: dateKey },
            { $setOnInsert: { user_id: req.user.id, date_key: dateKey } },
            { upsert: true }
        );
        const payload = await buildStreakPayload(req.user.id, dateKey);
        return res.json(payload);
    } catch (err) {
        console.error('Streak post error:', err);
        return res.status(500).json({ error: 'Failed to save posted day' });
    }
});

const LIBRARY_DIR = process.env.USER_WORK_DIR || path.join(os.tmpdir(), 'revo3-library');
const LIBRARY_TTL_DAYS = 7;
const LIBRARY_TTL_MS = LIBRARY_TTL_DAYS * 24 * 60 * 60 * 1000;
const MAX_LIBRARY_CLIP_BYTES = 200 * 1024 * 1024; // 200 MB per saved clip

function ensureLibraryDir() {
    if (!fs.existsSync(LIBRARY_DIR)) {
        fs.mkdirSync(LIBRARY_DIR, { recursive: true });
    }
}

async function cleanupExpiredUserWork() {
    try {
        ensureLibraryDir();
        const now = new Date();
        const expired = await UserWork.find({ expires_at: { $lte: now } }).lean();
        if (expired.length === 0) return;

        for (const item of expired) {
            const fullPath = path.join(LIBRARY_DIR, path.basename(item.file_name));
            try {
                if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
            } catch {
                // ignore file deletion error
            }
        }
        await UserWork.deleteMany({ _id: { $in: expired.map((i) => i._id) } });
        console.log(`[Library] Cleaned up ${expired.length} expired work item(s).`);
    } catch (err) {
        console.warn('[Library] Cleanup error:', err?.message || err);
    }
}

app.post('/api/library/save-image', requireAuth, async (req, res) => {
    try {
        ensureLibraryDir();
        const { dataUrl, type = 'thumbnail', title = 'Untitled Design', platform = '', aspectRatio = '', editState = null, replaceId = '' } = req.body || {};
        if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
            return res.status(400).json({ error: 'Valid image dataUrl is required' });
        }

        const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
        if (!match) {
            return res.status(400).json({ error: 'Malformed image dataUrl' });
        }

        let safeEditState = null;
        if (editState && typeof editState === 'object') {
            if (JSON.stringify(editState).length > 20000) {
                return res.status(413).json({ error: 'Edit state too large' });
            }
            safeEditState = editState;
        }

        const mimeType = match[1];
        const ext = mimeType.includes('jpeg') || mimeType.includes('jpg') ? 'jpg' : mimeType.includes('webp') ? 'webp' : 'png';
        const buffer = Buffer.from(match[2], 'base64');
        if (buffer.length > 25 * 1024 * 1024) {
            return res.status(413).json({ error: 'Image exceeds 25 MB limit' });
        }

        const fileName = `${crypto.randomUUID()}.${ext}`;
        fs.writeFileSync(path.join(LIBRARY_DIR, fileName), buffer);

        const safeType = type === 'resize' ? 'resize' : type === 'carousel_bg' ? 'carousel_bg' : 'thumbnail';

        if (replaceId && typeof replaceId === 'string') {
            const existing = await UserWork.findOne({ _id: replaceId, user_id: req.user.id });
            if (existing) {
                const oldPath = path.join(LIBRARY_DIR, path.basename(existing.file_name));
                try {
                    if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath);
                } catch {
                    // ignore old file cleanup error
                }
                existing.mime_type = mimeType;
                existing.file_name = fileName;
                existing.file_size = buffer.length;
                existing.aspect_ratio = String(aspectRatio || existing.aspect_ratio || '').slice(0, 20);
                if (title) existing.title = String(title).slice(0, 120);
                existing.edit_state = safeEditState;
                existing.expires_at = new Date(Date.now() + LIBRARY_TTL_MS);
                await existing.save();
                return res.status(200).json({
                    id: existing._id.toString(),
                    replaced: true,
                    expires_at: existing.expires_at,
                });
            }
        }

        const doc = await UserWork.create({
            user_id: req.user.id,
            type: safeType,
            title: String(title || 'Untitled Design').slice(0, 120),
            platform: String(platform || '').slice(0, 60),
            aspect_ratio: String(aspectRatio || '').slice(0, 20),
            mime_type: mimeType,
            file_name: fileName,
            file_size: buffer.length,
            expires_at: new Date(Date.now() + LIBRARY_TTL_MS),
            edit_state: safeEditState,
        });

        return res.status(201).json({
            id: doc._id.toString(),
            expires_at: doc.expires_at,
        });
    } catch (err) {
        console.error('Library save-image error:', err);
        return res.status(500).json({ error: 'Failed to save image to library' });
    }
});

app.post('/api/library/save-video', requireAuth, (req, res) => {
    ensureLibraryDir();
    const fileName = `${crypto.randomUUID()}.mp4`;
    const filePath = path.join(LIBRARY_DIR, fileName);
    const writeStream = fs.createWriteStream(filePath);
    let totalBytes = 0;
    let aborted = false;

    const removePartial = () => {
        try {
            if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } catch {
            // ignore
        }
    };

    req.on('data', (chunk) => {
        if (aborted) return;
        totalBytes += chunk.length;
        if (totalBytes > MAX_LIBRARY_CLIP_BYTES) {
            aborted = true;
            writeStream.destroy();
            removePartial();
            if (!res.headersSent) res.status(413).json({ error: 'Clip exceeds 200 MB limit' });
            req.destroy();
        }
    });

    req.on('error', () => {
        aborted = true;
        writeStream.destroy();
        removePartial();
        if (!res.headersSent) res.status(500).json({ error: 'Upload stream failed' });
    });

    writeStream.on('error', () => {
        aborted = true;
        removePartial();
        if (!res.headersSent) res.status(500).json({ error: 'Failed writing clip to disk' });
    });

    writeStream.on('finish', async () => {
        if (aborted || res.headersSent) return;
        if (totalBytes === 0) {
            removePartial();
            return res.status(400).json({ error: 'Empty clip upload' });
        }
        try {
            const doc = await UserWork.create({
                user_id: req.user.id,
                type: 'clip',
                title: String(req.query.title || 'Viral Short Clip').slice(0, 120),
                platform: String(req.query.platform || '9:16').slice(0, 80),
                aspect_ratio: String(req.query.aspectRatio || '9:16').slice(0, 20),
                mime_type: 'video/mp4',
                file_name: fileName,
                file_size: totalBytes,
                expires_at: new Date(Date.now() + LIBRARY_TTL_MS),
            });
            return res.status(201).json({
                id: doc._id.toString(),
                expires_at: doc.expires_at,
            });
        } catch (err) {
            removePartial();
            console.error('Library save-video DB error:', err);
            return res.status(500).json({ error: 'Failed to save clip record' });
        }
    });

    req.pipe(writeStream);
});

app.get('/api/library', requireAuth, async (req, res) => {
    try {
        const now = new Date();
        const items = await UserWork.find({
            user_id: req.user.id,
            type: { $ne: 'carousel_bg' },
            expires_at: { $gt: now },
        })
            .sort({ created_at: -1 })
            .limit(100)
            .lean();

        return res.json({
            retention_days: LIBRARY_TTL_DAYS,
            items: items.map((item) => {
                const msLeft = Math.max(0, new Date(item.expires_at).getTime() - now.getTime());
                const daysLeft = Math.max(1, Math.ceil(msLeft / (24 * 60 * 60 * 1000)));
                return {
                    id: item._id.toString(),
                    type: item.type,
                    title: item.title,
                    platform: item.platform,
                    aspect_ratio: item.aspect_ratio,
                    mime_type: item.mime_type,
                    file_size: item.file_size,
                    created_at: item.created_at,
                    expires_at: item.expires_at,
                    days_left: daysLeft,
                    file_url: `/api/library/file/${item._id.toString()}?v=${path.basename(item.file_name || '').replace(/\.[a-z0-9]+$/i, '')}`,
                    edit_state: item.edit_state || null,
                };
            }),
        });
    } catch (err) {
        console.error('Library list error:', err);
        return res.status(500).json({ error: 'Failed to load library' });
    }
});

app.get('/api/library/file/:id', async (req, res) => {
    try {
        let token = '';
        const authHeader = req.headers.authorization || '';
        if (authHeader.startsWith('Bearer ')) {
            token = authHeader.slice(7).trim();
        } else if (typeof req.query.token === 'string') {
            token = req.query.token.trim();
        }
        if (!token) {
            return res.status(401).json({ error: 'Authentication required' });
        }

        let payload;
        try {
            const jwtSecret = process.env.JWT_SECRET;
            if (!jwtSecret) {
                return res.status(500).json({ error: 'Server auth is not configured' });
            }
            payload = jwt.verify(token, jwtSecret);
        } catch {
            return res.status(401).json({ error: 'Invalid or expired token' });
        }

        const item = await UserWork.findOne({ _id: req.params.id, user_id: String(payload.sub || payload.id) }).lean();
        if (!item) {
            return res.status(404).json({ error: 'File not found or expired' });
        }

        const fullPath = path.join(LIBRARY_DIR, path.basename(item.file_name));
        if (!fs.existsSync(fullPath)) {
            return res.status(404).json({ error: 'File no longer exists on server' });
        }

        // Never serve user files with an attacker-chosen inline MIME (SVG/HTML would be stored XSS).
        const SAFE_INLINE_MIME = new Set([
            'image/png',
            'image/jpeg',
            'image/webp',
            'image/gif',
            'video/mp4',
            'video/webm',
        ]);
        const storedMime = String(item.mime_type || '').toLowerCase().split(';')[0].trim();
        const inlineMime = SAFE_INLINE_MIME.has(storedMime);
        res.setHeader('Content-Type', inlineMime ? storedMime : 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=3600');
        if (req.query.download === '1' || !inlineMime) {
            const safeDownloadName = path.basename(item.file_name || 'crevo-file').replace(/[^a-zA-Z0-9._-]/g, '_');
            res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
        }
        return res.sendFile(fullPath);
    } catch (err) {
        console.error('Library stream error:', err);
        return res.status(500).json({ error: 'Failed to load file' });
    }
});

app.delete('/api/library/:id', requireAuth, async (req, res) => {
    try {
        const item = await UserWork.findOne({ _id: req.params.id, user_id: req.user.id });
        if (!item) {
            return res.status(404).json({ error: 'Item not found' });
        }
        const fullPath = path.join(LIBRARY_DIR, path.basename(item.file_name));
        try {
            if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
        } catch {
            // ignore
        }
        await item.deleteOne();
        return res.json({ ok: true });
    } catch (err) {
        console.error('Library delete error:', err);
        return res.status(500).json({ error: 'Failed to delete item' });
    }
});

// ==================== SAVED FULL LAUNCH PACKS ====================

app.post('/api/launch-packs', requireAuth, async (req, res) => {
    try {
        const { id, topic, pack_data, repurpose_job_id = '' } = req.body || {};
        if (!pack_data || typeof pack_data !== 'object') {
            return res.status(400).json({ error: 'pack_data object is required' });
        }

        const expiresAt = new Date(Date.now() + LIBRARY_TTL_MS);
        const cleanTopic = String(topic || pack_data?.videoTopic || 'Launch Pack').slice(0, 140);
        const cleanJobId = String(repurpose_job_id || '').slice(0, 80);

        if (id && mongoose.Types.ObjectId.isValid(String(id))) {
            const existing = await LaunchPack.findOneAndUpdate(
                { _id: id, user_id: req.user.id },
                {
                    topic: cleanTopic,
                    pack_data,
                    repurpose_job_id: cleanJobId,
                    expires_at: expiresAt,
                },
                { returnDocument: 'after' }
            );
            if (existing) {
                return res.json({
                    id: existing._id.toString(),
                    created_at: existing.created_at,
                    expires_at: existing.expires_at,
                });
            }
        }

        const doc = await LaunchPack.create({
            user_id: req.user.id,
            topic: cleanTopic,
            pack_data,
            repurpose_job_id: cleanJobId,
            expires_at: expiresAt,
        });

        return res.status(201).json({
            id: doc._id.toString(),
            created_at: doc.created_at,
            expires_at: doc.expires_at,
        });
    } catch (err) {
        console.error('Save launch pack error:', err);
        return res.status(500).json({ error: 'Failed to save launch pack' });
    }
});

app.get('/api/launch-packs', requireAuth, async (req, res) => {
    try {
        const now = new Date();
        const docs = await LaunchPack.find({
            user_id: req.user.id,
            expires_at: { $gt: now },
        })
            .sort({ created_at: -1 })
            .limit(20)
            .lean();

        const packs = docs.map((d) => ({
            id: d._id.toString(),
            topic: d.topic,
            pack_data: d.pack_data,
            repurpose_job_id: d.repurpose_job_id || '',
            created_at: d.created_at,
            expires_at: d.expires_at,
        }));

        return res.json({ packs });
    } catch (err) {
        console.error('Fetch launch packs error:', err);
        return res.status(500).json({ error: 'Failed to load launch packs' });
    }
});

app.delete('/api/launch-packs/:id', requireAuth, async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) {
            return res.status(404).json({ error: 'Pack not found' });
        }
        const deleted = await LaunchPack.findOneAndDelete({
            _id: req.params.id,
            user_id: req.user.id,
        });
        if (!deleted) {
            return res.status(404).json({ error: 'Pack not found' });
        }
        return res.json({ ok: true });
    } catch (err) {
        console.error('Delete launch pack error:', err);
        return res.status(500).json({ error: 'Failed to delete launch pack' });
    }
});

// ==================== SAVED CAROUSEL DECKS ====================

app.post('/api/carousels', requireAuth, async (req, res) => {
    try {
        const { id, topic, deck_data } = req.body || {};
        if (!deck_data || typeof deck_data !== 'object') {
            return res.status(400).json({ error: 'deck_data object is required' });
        }

        const expiresAt = new Date(Date.now() + LIBRARY_TTL_MS);
        const cleanTopic = String(topic || deck_data?.topic || 'Untitled Carousel').slice(0, 140);

        if (id && mongoose.Types.ObjectId.isValid(String(id))) {
            const existing = await CarouselDeck.findOneAndUpdate(
                { _id: id, user_id: req.user.id },
                {
                    topic: cleanTopic,
                    deck_data,
                    expires_at: expiresAt,
                },
                { returnDocument: 'after' }
            );
            if (existing) {
                return res.json({
                    id: existing._id.toString(),
                    created_at: existing.created_at,
                    expires_at: existing.expires_at,
                });
            }
        }

        const doc = await CarouselDeck.create({
            user_id: req.user.id,
            topic: cleanTopic,
            deck_data,
            expires_at: expiresAt,
        });

        return res.status(201).json({
            id: doc._id.toString(),
            created_at: doc.created_at,
            expires_at: doc.expires_at,
        });
    } catch (err) {
        console.error('Save carousel deck error:', err);
        return res.status(500).json({ error: 'Failed to save carousel' });
    }
});

app.get('/api/carousels', requireAuth, async (req, res) => {
    try {
        const now = new Date();
        const docs = await CarouselDeck.find({
            user_id: req.user.id,
            expires_at: { $gt: now },
        })
            .sort({ created_at: -1 })
            .limit(20)
            .lean();

        const decks = docs.map((d) => ({
            id: d._id.toString(),
            topic: d.topic,
            deck_data: d.deck_data,
            created_at: d.created_at,
            expires_at: d.expires_at,
        }));

        return res.json({ decks });
    } catch (err) {
        console.error('Fetch carousel decks error:', err);
        return res.status(500).json({ error: 'Failed to load carousels' });
    }
});

app.delete('/api/carousels/:id', requireAuth, async (req, res) => {
    try {
        if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) {
            return res.status(404).json({ error: 'Carousel not found' });
        }
        const deleted = await CarouselDeck.findOneAndDelete({
            _id: req.params.id,
            user_id: req.user.id,
        });
        if (!deleted) {
            return res.status(404).json({ error: 'Carousel not found' });
        }
        return res.json({ ok: true });
    } catch (err) {
        console.error('Delete carousel error:', err);
        return res.status(500).json({ error: 'Failed to delete carousel' });
    }
});

// ==================== AFFILIATE PROGRAM (30% RECURRING FOR 12 MONTHS) ====================

const AFFILIATE_COMMISSION_RATE = 0.3;
const AFFILIATE_WINDOW_DAYS = 365; // 12-month recurring commission cap per referred customer
const AFFILIATE_HOLD_DAYS = 14;    // 14-day refund hold before payout eligibility
const AFFILIATE_MIN_PAYOUT_CENTS = 2500; // $25 minimum payout

async function ensureUserAffiliateCode(userDoc) {
    if (!userDoc) return '';
    if (userDoc.affiliate_code) return userDoc.affiliate_code;
    const prefix =
        String(userDoc.email || 'CREVO')
            .split('@')[0]
            .replace(/[^a-zA-Z0-9]/g, '')
            .toUpperCase()
            .slice(0, 5) || 'CREVO';
    for (let attempt = 0; attempt < 6; attempt++) {
        const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
        const candidate = `${prefix}${suffix}`;
        try {
            const updated = await User.findByIdAndUpdate(
                userDoc._id,
                { $set: { affiliate_code: candidate } },
                { returnDocument: 'after' }
            );
            if (updated?.affiliate_code) return updated.affiliate_code;
        } catch (err) {
            if (err?.code !== 11000) throw err;
        }
    }
    return '';
}

async function resolveValidReferrer(rawCode, buyerEmail, buyerFingerprint) {
    const code = String(rawCode || '').trim().toUpperCase();
    if (!code || code.length < 3 || code.length > 32) return null;
    const affiliate = await User.findOne({ affiliate_code: code }).lean();
    if (!affiliate) return null;

    // Anti-self-referral checks: block same email, same canonical email, or same hardware device fingerprint
    const buyerLower = String(buyerEmail || '').trim().toLowerCase();
    const buyerCanon = normalizeCanonicalEmail(buyerLower);
    if (affiliate.email === buyerLower || (buyerCanon && affiliate.canonicalEmail === buyerCanon)) {
        return null;
    }
    if (buyerFingerprint && affiliate.deviceFingerprint && affiliate.deviceFingerprint === buyerFingerprint) {
        return null;
    }
    return affiliate;
}

async function recordAffiliateCommissionForPayment({ buyerUserId, stripePaymentId, amountCents, planName }) {
    if (!buyerUserId || !stripePaymentId || !amountCents || amountCents <= 0) return null;
    const buyer = await User.findById(buyerUserId).lean();
    if (!buyer || !buyer.referred_by_user_id) return null;
    if (buyer.referred_by_user_id === buyer._id.toString()) return null;

    // Enforce strict 12-month recurring commission cap per referred customer
    const refDate = buyer.referred_at ? new Date(buyer.referred_at).getTime() : new Date(buyer.created_at).getTime();
    const maxWindowMs = AFFILIATE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    if (!Number.isFinite(refDate) || Date.now() - refDate > maxWindowMs) {
        return null;
    }

    const affiliate = await User.findById(buyer.referred_by_user_id).lean();
    if (!affiliate) return null;

    const commissionCents = Math.round(Number(amountCents) * AFFILIATE_COMMISSION_RATE);
    if (commissionCents <= 0) return null;

    const eligibleAt = new Date(Date.now() + AFFILIATE_HOLD_DAYS * 24 * 60 * 60 * 1000);
    try {
        const doc = await AffiliateCommission.create({
            affiliate_user_id: affiliate._id.toString(),
            affiliate_code: affiliate.affiliate_code || buyer.referred_by_code || '',
            referred_user_id: buyer._id.toString(),
            referred_email: buyer.email,
            stripe_payment_id: String(stripePaymentId),
            plan_name: String(planName || 'Crevo AI Plan'),
            sale_amount_cents: Number(amountCents),
            commission_rate: AFFILIATE_COMMISSION_RATE,
            commission_cents: commissionCents,
            status: 'pending',
            eligible_at: eligibleAt,
        });

        sendAffiliateCommissionEmail({
            toEmail: affiliate.email,
            planName: String(planName || 'Crevo AI Plan'),
            saleAmountCents: Number(amountCents),
            commissionCents,
        }).catch(() => {});

        return doc;
    } catch (err) {
        if (err?.code === 11000) return null; // duplicate webhook idempotency
        console.error('Failed to record affiliate commission:', err?.message || err);
        return null;
    }
}

app.post('/api/affiliates/track-click', async (req, res) => {
    try {
        const code = String(req.body?.code || '').trim().toUpperCase();
        if (!code || code.length < 3 || code.length > 32) {
            return res.json({ tracked: false });
        }
        const affiliate = await User.findOne({ affiliate_code: code }).select('_id affiliate_code').lean();
        if (!affiliate) {
            return res.json({ tracked: false });
        }
        const ip = getClientIp(req);
        const fingerprint = getClientFingerprint(req);
        const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const existing = await AffiliateClick.findOne({
            code,
            ip,
            created_at: { $gte: oneDayAgo },
        }).lean();
        if (!existing) {
            await AffiliateClick.create({
                code,
                affiliate_user_id: affiliate._id.toString(),
                ip,
                fingerprint,
                landing_path: String(req.body?.landingPath || '/').slice(0, 120),
            });
        }
        return res.json({ tracked: true, code });
    } catch (err) {
        console.warn('Affiliate click track error:', err?.message || err);
        return res.json({ tracked: false });
    }
});

app.get('/api/affiliates/me', requireAuth, async (req, res) => {
    try {
        const userDoc = await User.findById(req.user.id);
        if (!userDoc) return res.status(404).json({ error: 'User not found' });

        const affiliateCode = await ensureUserAffiliateCode(userDoc);
        const userId = userDoc._id.toString();

        const [clicks, signups, commissions] = await Promise.all([
            AffiliateClick.countDocuments({ affiliate_user_id: userId }),
            User.countDocuments({ referred_by_user_id: userId }),
            AffiliateCommission.find({ affiliate_user_id: userId }).sort({ created_at: -1 }).limit(100).lean(),
        ]);

        const nowMs = Date.now();
        let pendingHoldCents = 0;
        let payableCents = 0;
        let paidCents = 0;
        let totalEarnedCents = 0;
        const paidUsersSet = new Set();

        for (const c of commissions) {
            if (c.status === 'void') continue;
            totalEarnedCents += Number(c.commission_cents || 0);
            if (c.referred_user_id) paidUsersSet.add(c.referred_user_id);
            if (c.status === 'paid') {
                paidCents += Number(c.commission_cents || 0);
            } else if (c.eligible_at && new Date(c.eligible_at).getTime() <= nowMs) {
                payableCents += Number(c.commission_cents || 0);
            } else {
                pendingHoldCents += Number(c.commission_cents || 0);
            }
        }

        const baseUrl = (process.env.FRONTEND_URL || 'https://crevo.app').replace(/\/$/, '');
        return res.json({
            affiliateCode,
            referralLink: `${baseUrl}/?ref=${affiliateCode}`,
            commissionRatePercent: Math.round(AFFILIATE_COMMISSION_RATE * 100),
            recurringMonths: 12,
            holdDays: AFFILIATE_HOLD_DAYS,
            minPayoutCents: AFFILIATE_MIN_PAYOUT_CENTS,
            payoutMethod: userDoc.affiliate_payout_method || 'paypal',
            payoutEmail: userDoc.affiliate_payout_email || '',
            payoutName: userDoc.affiliate_payout_name || '',
            stats: {
                clicks,
                signups,
                paidConversions: paidUsersSet.size,
                pendingHoldCents,
                payableCents,
                paidCents,
                totalEarnedCents,
            },
            commissions: commissions.map((c) => ({
                id: c._id.toString(),
                planName: c.plan_name,
                saleAmountCents: c.sale_amount_cents,
                commissionCents: c.commission_cents,
                status:
                    c.status === 'paid'
                        ? 'paid'
                        : c.status === 'void'
                          ? 'void'
                          : c.eligible_at && new Date(c.eligible_at).getTime() <= nowMs
                            ? 'payable'
                            : 'pending_hold',
                eligibleAt: c.eligible_at,
                paidAt: c.paid_at,
                createdAt: c.created_at,
            })),
        });
    } catch (err) {
        console.error('Get affiliate dashboard error:', err);
        return res.status(500).json({ error: 'Failed to load affiliate dashboard' });
    }
});

app.patch('/api/affiliates/code', requireAuth, async (req, res) => {
    try {
        const raw = String(req.body?.code || '').trim().toUpperCase();
        if (!/^[A-Z0-9_-]{3,24}$/.test(raw)) {
            return res.status(400).json({
                error: 'Code must be 3–24 characters using only letters, numbers, hyphens, or underscores.',
            });
        }
        const reserved = new Set(['ADMIN', 'SUPPORT', 'CREVO', 'BILLING', 'API', 'LOGIN', 'SIGNUP', 'AFFILIATES']);
        if (reserved.has(raw)) {
            return res.status(400).json({ error: 'That code is reserved. Please choose another name.' });
        }
        const existing = await User.findOne({ affiliate_code: raw, _id: { $ne: req.user.id } }).select('_id').lean();
        if (existing) {
            return res.status(409).json({ error: 'That referral code is already taken. Try adding a number or your channel name.' });
        }
        await User.findByIdAndUpdate(req.user.id, { $set: { affiliate_code: raw } });
        const baseUrl = (process.env.FRONTEND_URL || 'https://crevo.app').replace(/\/$/, '');
        return res.json({
            ok: true,
            affiliateCode: raw,
            referralLink: `${baseUrl}/?ref=${raw}`,
        });
    } catch (err) {
        if (err?.code === 11000) {
            return res.status(409).json({ error: 'That referral code is already taken.' });
        }
        console.error('Update affiliate code error:', err);
        return res.status(500).json({ error: 'Failed to update referral code' });
    }
});

app.patch('/api/affiliates/payout-settings', requireAuth, async (req, res) => {
    try {
        const method = String(req.body?.payoutMethod || 'paypal').trim().toLowerCase();
        const payoutEmail = String(req.body?.payoutEmail || '').trim().toLowerCase();
        const payoutName = String(req.body?.payoutName || '').trim().slice(0, 100);
        if (!['paypal', 'wise'].includes(method)) {
            return res.status(400).json({ error: 'Payout method must be PayPal or Wise' });
        }
        if (!payoutEmail || !payoutEmail.includes('@')) {
            return res.status(400).json({ error: 'Please enter a valid payout email address' });
        }
        await User.findByIdAndUpdate(req.user.id, {
            $set: {
                affiliate_payout_method: method,
                affiliate_payout_email: payoutEmail,
                affiliate_payout_name: payoutName,
            },
        });
        return res.json({ ok: true, payoutMethod: method, payoutEmail, payoutName });
    } catch (err) {
        console.error('Update affiliate payout settings error:', err);
        return res.status(500).json({ error: 'Failed to save payout settings' });
    }
});

app.get('/api/admin/affiliates', requireAdmin, async (_req, res) => {
    try {
        const nowMs = Date.now();
        const [affiliates, allCommissions, clicksAgg, signupsAgg] = await Promise.all([
            User.find({ affiliate_code: { $exists: true, $ne: '' } })
                .select('email affiliate_code affiliate_payout_method affiliate_payout_email affiliate_payout_name created_at')
                .lean(),
            AffiliateCommission.find().sort({ created_at: -1 }).limit(300).lean(),
            AffiliateClick.aggregate([{ $group: { _id: '$affiliate_user_id', clicks: { $sum: 1 } } }]),
            User.aggregate([
                { $match: { referred_by_user_id: { $ne: '' } } },
                { $group: { _id: '$referred_by_user_id', signups: { $sum: 1 } } },
            ]),
        ]);

        const clickMap = new Map(clicksAgg.map((x) => [String(x._id), x.clicks]));
        const signupMap = new Map(signupsAgg.map((x) => [String(x._id), x.signups]));
        const commByAff = new Map();
        for (const c of allCommissions) {
            const list = commByAff.get(c.affiliate_user_id) || [];
            list.push(c);
            commByAff.set(c.affiliate_user_id, list);
        }

        const rows = affiliates
            .map((u) => {
                const uid = u._id.toString();
                const list = commByAff.get(uid) || [];
                let pendingHoldCents = 0;
                let payableCents = 0;
                let paidCents = 0;
                for (const c of list) {
                    if (c.status === 'void') continue;
                    if (c.status === 'paid') paidCents += c.commission_cents;
                    else if (c.eligible_at && new Date(c.eligible_at).getTime() <= nowMs) payableCents += c.commission_cents;
                    else pendingHoldCents += c.commission_cents;
                }
                return {
                    userId: uid,
                    email: u.email,
                    payoutName: u.affiliate_payout_name || '',
                    affiliateCode: u.affiliate_code,
                    payoutMethod: u.affiliate_payout_method || 'paypal',
                    payoutEmail: u.affiliate_payout_email || '',
                    clicks: clickMap.get(uid) || 0,
                    signups: signupMap.get(uid) || 0,
                    salesCount: list.filter((c) => c.status !== 'void').length,
                    pendingHoldCents,
                    payableCents,
                    paidCents,
                    totalEarnedCents: pendingHoldCents + payableCents + paidCents,
                };
            })
            .sort((a, b) => b.payableCents - a.payableCents || b.totalEarnedCents - a.totalEarnedCents || b.signups - a.signups);

        return res.json({
            affiliates: rows,
            summary: {
                totalAffiliates: rows.length,
                totalPayableCents: rows.reduce((s, r) => s + r.payableCents, 0),
                totalPendingHoldCents: rows.reduce((s, r) => s + r.pendingHoldCents, 0),
                totalPaidCents: rows.reduce((s, r) => s + r.paidCents, 0),
            },
        });
    } catch (err) {
        console.error('Admin affiliates error:', err);
        return res.status(500).json({ error: 'Failed to load affiliates overview' });
    }
});

app.post('/api/admin/affiliates/:userId/mark-paid', requireAdmin, async (req, res) => {
    try {
        const targetUserId = String(req.params.userId || '').trim();
        const note = String(req.body?.note || 'Monthly affiliate payout').slice(0, 140);
        const includeHold = req.body?.includeHold === true;
        const query = {
            affiliate_user_id: targetUserId,
            status: 'pending',
            ...(includeHold ? {} : { eligible_at: { $lte: new Date() } }),
        };
        const result = await AffiliateCommission.updateMany(query, {
            $set: {
                status: 'paid',
                paid_at: new Date(),
                payout_note: note,
            },
        });
        return res.json({ ok: true, markedPaidCount: result.modifiedCount || 0 });
    } catch (err) {
        console.error('Admin mark affiliate paid error:', err);
        return res.status(500).json({ error: 'Failed to mark commissions as paid' });
    }
});

// ==================== PRODUCTION STATIC FRONTEND + SERVER-SIDE SEO META ====================

const SSR_SEO_ROUTES = {
    '/': {
        title: 'Crevo AI — YouTube Thumbnail Generator & Viral Short Clip Studio',
        description:
            'Create high-CTR YouTube thumbnails, improve existing thumbnails with AI scoring, repurpose long videos (up to 5GB) into viral Shorts, TikToks & Reels with auto-captions, and download transcripts free.',
    },
    '/tools/youtube-transcript': {
        title: 'Free YouTube Transcript & HD Thumbnail Downloader | Crevo AI',
        description:
            'Extract timestamped YouTube video & Shorts transcripts and download full HD 1280x720 thumbnails free online — no login required to try.',
    },
    '/tools/image-resizer': {
        title: 'Free AI Image Resizer Without Cropping (YouTube, TikTok, Instagram) | Crevo AI',
        description:
            'Smart AI image resizer that extends backgrounds naturally to 16:9, 9:16, 1:1, and 4:5 without cropping faces or text. Try 2 free AI Smart Resizes online.',
    },
    '/tools/youtube-thumbnail-resizer': {
        title: 'YouTube Thumbnail Resizer 1280x720 (AI Resize Without Cropping) | Crevo AI',
        description:
            'Convert any vertical or square photo into a crisp 1280x720 (16:9) YouTube thumbnail using AI background extension — no black bars or awkward cropping.',
    },
    '/tools/tiktok-image-resizer': {
        title: 'TikTok & YouTube Shorts 9:16 Image Resizer (AI Smart Expand) | Crevo AI',
        description:
            'Turn wide horizontal thumbnails and photos into vertical 1080x1920 (9:16) TikTok, Shorts & Reels covers automatically with Crevo AI Smart Resize.',
    },
    '/tools/instagram-image-resizer': {
        title: 'Instagram 4:5 & 1:1 Image Resizer Without Cropping | Crevo AI',
        description:
            'Resize any image to Instagram Portrait (1080x1350, 4:5) or Square (1080x1080, 1:1) using AI background fill so nothing gets cut off.',
    },
    '/features': {
        title: 'Features — AI Thumbnail Improver, 5GB Video-to-Shorts & Captions | Crevo AI',
        description:
            'Explore Crevo AI creator tools: Improve YouTube Thumbnail with CTR scoring, Viral Hook Copywriter, 5GB Video-to-Shorts Repurposing with AI captions, and Smart Resize.',
    },
    '/pricing': {
        title: 'Pricing — Flexible Credit Packs for YouTube & Short-Form Creators | Crevo AI',
        description:
            'Transparent Crevo AI pricing. Try free tools with no signup and pay only for the AI thumbnails and viral short clips you create.',
    },
    '/platforms/youtube': {
        title: 'AI YouTube Thumbnail Generator & CTR Improver | Crevo AI',
        description:
            'Analyze your YouTube thumbnail CTR, get AI hook title ideas, and generate scroll-stopping 16:9 thumbnails that get more clicks.',
    },
    '/platforms/repurpose': {
        title: 'AI Video to YouTube Shorts, TikTok & Reels Maker (Up to 5GB) | Crevo AI',
        description:
            'Upload podcasts or long YouTube videos up to 5GB and let Crevo AI detect viral moments, crop to 9:16 HD, add transitions, and burn in bold social captions.',
    },
    '/platforms/tiktok': {
        title: 'AI TikTok & Reels Cover Designer + Vertical Clip Studio | Crevo AI',
        description:
            'Create bold 9:16 TikTok & Reels covers and auto-cut viral vertical clips with burned-in AI subtitles in seconds.',
    },
    '/platforms/podcast': {
        title: 'AI Podcast Cover Art Generator & Viral Clip Repurposer | Crevo AI',
        description:
            'Design 1:1 podcast cover art for Spotify & Apple Podcasts and turn full podcast episodes into viral vertical clips automatically.',
    },
    '/platforms/twitter': {
        title: 'AI X / Twitter Card Designer & Widescreen Clip Maker | Crevo AI',
        description:
            'Create high-engagement 1.91:1 X/Twitter link cards and 16:9 viral video clips in seconds with Crevo AI.',
    },
    '/business': {
        title: 'Crevo AI for YouTube Agencies & Media Teams',
        description:
            'Scale high-CTR thumbnail production and automated short-form video repurposing across multiple channels with Crevo AI.',
    },
    '/privacy': {
        title: 'Privacy Policy | Crevo AI',
        description: 'Learn how Crevo AI protects your account, local video processing, and 7-day temporary cloud work library.',
    },
    '/terms': {
        title: 'Terms of Service | Crevo AI',
        description: 'Crevo AI terms of service covering credits, Stripe subscriptions, commercial ownership, and acceptable use.',
    },
    '/contact': {
        title: 'Contact Crevo AI Support & Sales',
        description: 'Contact the Crevo AI team for creator support, billing help, or agency inquiries.',
    },
};

function escapeHtmlAttr(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

const distDir = path.join(rootDir, 'dist');
const indexHtmlPath = path.join(distDir, 'index.html');
let cachedIndexHtml = fs.existsSync(indexHtmlPath) ? fs.readFileSync(indexHtmlPath, 'utf8') : null;

if (fs.existsSync(distDir)) {
    app.use('/assets', express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
        fallthrough: true,
    }));
    // Never return index.html for missing hashed JS/CSS chunks (prevents MIME-type crashes after deploys)
    app.get(/^\/assets\/.*/, (_req, res) => {
        return res.status(404).type('text/plain').send('Asset not found');
    });
    app.use(express.static(distDir, {
        index: false,
        setHeaders: (res, filePath) => {
            if (filePath.endsWith('sw.js') || filePath.endsWith('manifest.json')) {
                res.setHeader('Cache-Control', 'no-cache');
            }
        },
    }));
    app.get(/^(?!\/api\/).*/, (req, res) => {
        if (!cachedIndexHtml && fs.existsSync(indexHtmlPath)) {
            cachedIndexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
        }
        if (!cachedIndexHtml) {
            return res.status(404).send('Not found');
        }

        res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');

        const cleanPath = (req.path || '/').replace(/\/+$/, '') || '/';
        const meta = SSR_SEO_ROUTES[cleanPath];
        if (!meta) {
            return res.type('html').send(cachedIndexHtml);
        }

        const safeTitle = escapeHtmlAttr(meta.title);
        const safeDesc = escapeHtmlAttr(meta.description);
        const canonicalUrl = `https://crevo.app${cleanPath === '/' ? '/' : cleanPath}`;

        const html = cachedIndexHtml
            .replace(/<title>[\s\S]*?<\/title>/i, `<title>${safeTitle}</title>`)
            .replace(/<meta\s+name="description"[\s\S]*?\/>/i, `<meta name="description" content="${safeDesc}" />`)
            .replace(/<link\s+rel="canonical"[\s\S]*?\/>/i, `<link rel="canonical" href="${canonicalUrl}" />`)
            .replace(/<meta\s+property="og:url"[\s\S]*?\/>/i, `<meta property="og:url" content="${canonicalUrl}" />`)
            .replace(/<meta\s+property="og:title"[\s\S]*?\/>/i, `<meta property="og:title" content="${safeTitle}" />`)
            .replace(/<meta\s+property="og:description"[\s\S]*?\/>/i, `<meta property="og:description" content="${safeDesc}" />`)
            .replace(/<meta\s+name="twitter:title"[\s\S]*?\/>/i, `<meta name="twitter:title" content="${safeTitle}" />`)
            .replace(/<meta\s+name="twitter:description"[\s\S]*?\/>/i, `<meta name="twitter:description" content="${safeDesc}" />`);

        res.setHeader('Cache-Control', 'no-cache');
        return res.type('html').send(html);
    });
}

// ==================== START SERVER ====================

async function start() {
    if (!MONGODB_URI) {
        console.error('❌ MONGODB_URI is not set in .env.local');
        process.exit(1);
    }

    try {
        await mongoose.connect(MONGODB_URI, {
            dbName: MONGODB_DB_NAME,
            serverSelectionTimeoutMS: 10000,
        });
        console.log(`✅ Connected to MongoDB Atlas (db: ${MONGODB_DB_NAME})`);

        // Ensure live Crevo AI Stripe credit packs exist in MongoDB
        const defaultPacks = [
            {
                stripe_price_id: process.env.STRIPE_PRICE_PAYG || 'price_1UfkBAELJu3kIHjxxWOcwsh0',
                name: 'Pay As You Go',
                credits: 35,
                price_cents: 900,
                active: true,
            },
            {
                stripe_price_id: process.env.STRIPE_PRICE_PRO || 'price_1UfkBBELJu3kIHjxvfZceTS4',
                name: 'Pro Plan',
                credits: 200,
                price_cents: 2900,
                active: true,
            },
            {
                stripe_price_id: process.env.STRIPE_PRICE_ENTERPRISE || 'price_1UfkBCELJu3kIHjxPeUkdZJp',
                name: 'Enterprise Plan',
                credits: 1000,
                price_cents: 9900,
                active: true,
            },
        ];
        for (const pack of defaultPacks) {
            await CreditPack.findOneAndUpdate(
                { stripe_price_id: pack.stripe_price_id },
                { $set: pack },
                { upsert: true, new: true }
            );
        }
        console.log('✅ Synced live Stripe CreditPacks in MongoDB');
    } catch (err) {
        console.error('❌ Failed to connect to MongoDB:', err.message);
        process.exit(1);
    }

    const server = app.listen(PORT, () => {
        console.log(`🚀 API server running on http://localhost:${PORT}`);
    });
    // Allow long-running multi-GB video uploads without Node's default 5-minute request timeout
    server.requestTimeout = 0;

    // Run 7-day temporary work cleanup on startup and every hour
    cleanupExpiredUserWork();
    setInterval(cleanupExpiredUserWork, 60 * 60 * 1000);

    // Monitor OpenRouter balance on startup and every 15 minutes (alerts when < $2.00)
    checkOpenRouterLowBalance();
    setInterval(checkOpenRouterLowBalance, 15 * 60 * 1000);
}

const OPENROUTER_LOW_BALANCE_THRESHOLD_USD = Number(process.env.OPENROUTER_LOW_BALANCE_USD || 2);
const OPENROUTER_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000; // Repeat at most once every 6 hours while still low
let lastOpenRouterLowAlertAt = 0;
let openRouterRemainingUsd = null;

async function fetchOpenRouterBalance() {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) {
        return { configured: false, error: 'OPENROUTER_API_KEY is not configured' };
    }
    const headers = { Authorization: `Bearer ${apiKey}` };
    const [creditsResp, keyResp] = await Promise.all([
        fetch('https://openrouter.ai/api/v1/credits', { headers }),
        fetch('https://openrouter.ai/api/v1/auth/key', { headers }).catch(() => null),
    ]);
    if (!creditsResp.ok) {
        throw new Error(`OpenRouter credits API returned ${creditsResp.status}`);
    }
    const creditsJson = await creditsResp.json();
    const totalCreditsUsd = Number(creditsJson?.data?.total_credits || 0);
    const totalUsageUsd = Number(creditsJson?.data?.total_usage || 0);
    const remainingUsd = Math.max(0, Number((totalCreditsUsd - totalUsageUsd).toFixed(4)));

    let dailyUsageUsd = 0;
    let keyTotalUsageUsd = 0;
    if (keyResp && keyResp.ok) {
        const keyJson = await keyResp.json().catch(() => ({}));
        dailyUsageUsd = Number(keyJson?.data?.usage_daily || 0);
        keyTotalUsageUsd = Number(keyJson?.data?.usage || 0);
    }

    return {
        configured: true,
        remainingUsd,
        totalCreditsUsd,
        totalUsageUsd,
        dailyUsageUsd,
        keyTotalUsageUsd,
        thresholdUsd: OPENROUTER_LOW_BALANCE_THRESHOLD_USD,
        isLow: remainingUsd < OPENROUTER_LOW_BALANCE_THRESHOLD_USD,
        checkedAt: new Date().toISOString(),
    };
}

async function checkOpenRouterLowBalance() {
    try {
        const info = await fetchOpenRouterBalance();
        if (!info.configured) return;
        openRouterRemainingUsd = info.remainingUsd;

        if (info.remainingUsd < info.thresholdUsd) {
            const now = Date.now();
            if (now - lastOpenRouterLowAlertAt >= OPENROUTER_ALERT_COOLDOWN_MS) {
                lastOpenRouterLowAlertAt = now;
                console.warn(
                    `⚠️ OpenRouter balance low: $${info.remainingUsd.toFixed(2)} (threshold $${info.thresholdUsd.toFixed(2)}). Sending alert email...`
                );
                await sendOpenRouterLowBalanceAlert(info);
            }
        } else {
            // Reset cooldown once topped up above threshold
            lastOpenRouterLowAlertAt = 0;
        }
    } catch (err) {
        console.warn('OpenRouter balance check failed:', err?.message || err);
    }
}

app.get('/api/admin/openrouter-balance', requireAdmin, async (_req, res) => {
    try {
        const info = await fetchOpenRouterBalance();
        return res.json(info);
    } catch (err) {
        return res.status(500).json({ error: err?.message || 'Failed to check OpenRouter balance' });
    }
});

// ==================== Saved Face & Brand Kit ====================
app.get('/api/user/brand-kit', requireAuth, async (req, res) => {
    try {
        const userDoc = await User.findById(req.user.id).select('brand_kit').lean();
        return res.json({ brandKit: userDoc?.brand_kit || null });
    } catch (err) {
        return res.status(500).json({ error: err?.message || 'Failed to load Brand Kit' });
    }
});

app.put('/api/user/brand-kit', requireAuth, async (req, res) => {
    try {
        const body = req.body || {};

        const rawCharacters = Array.isArray(body.characters) ? body.characters.slice(0, 6) : [];
        const characters = [];
        for (const c of rawCharacters) {
            const rawPhotos = Array.isArray(c?.photos) ? c.photos.slice(0, 3) : [];
            const photos = [];
            for (const p of rawPhotos) {
                const dataUrl = typeof p?.data_url === 'string' ? p.data_url.trim() : '';
                if (!dataUrl.startsWith('data:image/') || dataUrl.length > 900_000) continue;
                photos.push({
                    id: String(p.id || `bk_photo_${photos.length + 1}`).slice(0, 64),
                    data_url: dataUrl,
                    mime_type: String(p.mime_type || 'image/jpeg').slice(0, 40),
                });
            }
            if (photos.length === 0) continue;
            const charName = typeof c?.name === 'string' && c.name.trim()
                ? c.name.trim().slice(0, 40)
                : `Character ${characters.length + 1}`;
            const charNiche = typeof c?.niche === 'string' ? c.niche.trim().slice(0, 220) : '';
            characters.push({
                id: String(c.id || `bk_char_${characters.length + 1}`).slice(0, 64),
                name: charName,
                niche: charNiche,
                photos,
            });
        }

        const rawFaces = Array.isArray(body.face_images) ? body.face_images.slice(0, 6) : [];
        const face_images = [];
        for (const f of rawFaces) {
            const dataUrl = typeof f?.data_url === 'string' ? f.data_url.trim() : '';
            if (!dataUrl.startsWith('data:image/') || dataUrl.length > 900_000) continue;
            face_images.push({
                id: String(f.id || `bk_face_${face_images.length + 1}`).slice(0, 64),
                label: String(f.label || `Character ${face_images.length + 1}`).trim().slice(0, 40),
                data_url: dataUrl,
                mime_type: String(f.mime_type || 'image/jpeg').slice(0, 40),
            });
        }

        const rawLogo = typeof body.logo_data_url === 'string' ? body.logo_data_url.trim() : '';
        const logo_data_url = rawLogo.startsWith('data:image/') && rawLogo.length <= 600_000 ? rawLogo : '';

        // Keep the saved content mode and product list when a partial save (e.g. the
        // first-run onboarding step) omits those fields.
        const existingKitDoc = await User.findById(req.user.id).select('brand_kit').lean();
        const existingKit = existingKitDoc?.brand_kit || {};
        const existingMode = existingKit.content_mode === 'business' ? 'business' : 'creator';
        const content_mode =
            body.content_mode === 'business' ? 'business' : body.content_mode === 'creator' ? 'creator' : existingMode;

        const rawProducts = Array.isArray(body.products)
            ? body.products.slice(0, 6)
            : Array.isArray(existingKit.products)
              ? existingKit.products
              : [];
        const products = [];
        for (const p of rawProducts) {
            const name = typeof p?.name === 'string' ? p.name.trim().slice(0, 80) : '';
            if (!name) continue;
            const photo = typeof p?.photo_data_url === 'string' ? p.photo_data_url.trim() : '';
            products.push({
                id: String(p?.id || `bk_product_${products.length + 1}`).slice(0, 64),
                name,
                price: typeof p?.price === 'string' ? p.price.trim().slice(0, 40) : '',
                description: typeof p?.description === 'string' ? p.description.trim().slice(0, 200) : '',
                photo_data_url: photo.startsWith('data:image/') && photo.length <= 600_000 ? photo : '',
            });
        }

        // Signature Series: sanitize the template id, keep the season start when the template is unchanged.
        const SERIES_TEMPLATE_IDS = new Set(['warm_editorial', 'clean_studio', 'bold_street']);
        const existingSeries = existingKit?.series && typeof existingKit.series === 'object' ? existingKit.series : null;
        let series = existingSeries;
        if (body.series === null) {
            series = null;
        } else if (body.series && typeof body.series === 'object') {
            const template = SERIES_TEMPLATE_IDS.has(body.series.template) ? body.series.template : '';
            if (!template) {
                series = null;
            } else {
                series = {
                    enabled: body.series.enabled === true,
                    name: typeof body.series.name === 'string' ? body.series.name.trim().slice(0, 40) : '',
                    template,
                    started_at:
                        existingSeries?.template === template && existingSeries?.started_at
                            ? existingSeries.started_at
                            : new Date(),
                    updated_at: new Date(),
                };
            }
        }

        const safeColors = {
            primary: typeof body?.colors?.primary === 'string' ? body.colors.primary.slice(0, 20) : '',
            secondary: typeof body?.colors?.secondary === 'string' ? body.colors.secondary.slice(0, 20) : '',
            accent: typeof body?.colors?.accent === 'string' ? body.colors.accent.slice(0, 20) : '',
            background: typeof body?.colors?.background === 'string' ? body.colors.background.slice(0, 20) : '',
        };

        const vibe_tags = Array.isArray(body.vibe_tags)
            ? Array.from(
                  new Set(
                      body.vibe_tags
                          .filter((t) => typeof t === 'string' && t.trim())
                          .map((t) => t.trim().slice(0, 40))
                  )
              ).slice(0, 4)
            : Array.isArray(existingKit?.vibe_tags)
              ? existingKit.vibe_tags
              : [];

        const brand_kit = {
            channel_name: typeof body.channel_name === 'string' ? body.channel_name.trim().slice(0, 60) : '',
            niche_bio: typeof body.niche_bio === 'string' ? body.niche_bio.trim().slice(0, 300) : '',
            location: typeof body.location === 'string' ? body.location.trim().slice(0, 80) : existingKit?.location || '',
            vibe_tags,
            characters,
            face_images,
            products,
            logo_data_url,
            logo_position: typeof body.logo_position === 'string' ? body.logo_position.slice(0, 24) : 'top-right',
            colors: safeColors,
            preferred_style: typeof body.preferred_style === 'string' ? body.preferred_style.slice(0, 60) : '',
            content_mode,
            series,
            retouch_defaults: existingKit?.retouch_defaults || null,
            updated_at: new Date(),
        };

        await User.findByIdAndUpdate(req.user.id, { $set: { brand_kit } });
        return res.json({ brandKit: brand_kit });
    } catch (err) {
        return res.status(500).json({ error: err?.message || 'Failed to save Brand Kit' });
    }
});

app.patch('/api/user/brand-kit/niche', requireAuth, async (req, res) => {
    try {
        const cleanNiche = typeof req.body?.niche_bio === 'string' ? req.body.niche_bio.trim().slice(0, 300) : '';
        await User.findByIdAndUpdate(req.user.id, {
            $set: {
                'brand_kit.niche_bio': cleanNiche,
                'brand_kit.updated_at': new Date(),
            },
        });
        return res.json({ ok: true, niche_bio: cleanNiche });
    } catch (err) {
        return res.status(500).json({ error: err?.message || 'Failed to save niche' });
    }
});

app.patch('/api/user/brand-kit/mode', requireAuth, async (req, res) => {
    try {
        const mode = req.body?.content_mode === 'business' ? 'business' : 'creator';
        await User.findByIdAndUpdate(req.user.id, {
            $set: {
                'brand_kit.content_mode': mode,
                'brand_kit.updated_at': new Date(),
            },
        });
        return res.json({ ok: true, content_mode: mode });
    } catch (err) {
        return res.status(500).json({ error: err?.message || 'Failed to save content mode' });
    }
});

app.patch('/api/user/brand-kit/retouch-defaults', requireAuth, async (req, res) => {
    try {
        const presetId = typeof req.body?.preset_id === 'string' ? req.body.preset_id.trim().slice(0, 40) : '';
        const retouch_defaults = presetId
            ? {
                  preset_id: presetId,
                  intensity: ['natural', 'balanced', 'bold'].includes(req.body?.intensity) ? req.body.intensity : 'balanced',
                  touches: Array.isArray(req.body?.touches)
                      ? Array.from(
                            new Set(
                                req.body.touches
                                    .filter((t) => typeof t === 'string' && t.trim())
                                    .map((t) => t.trim().slice(0, 40))
                            )
                        ).slice(0, 12)
                      : [],
                  updated_at: new Date(),
              }
            : null;
        await User.findByIdAndUpdate(req.user.id, {
            $set: { 'brand_kit.retouch_defaults': retouch_defaults, 'brand_kit.updated_at': new Date() },
        });
        return res.json({ ok: true, retouch_defaults });
    } catch (err) {
        return res.status(500).json({ error: err?.message || 'Failed to save retouch defaults' });
    }
});

app.delete('/api/user/brand-kit', requireAuth, async (req, res) => {
    try {
        await User.findByIdAndUpdate(req.user.id, {
            $set: {
                brand_kit: {
                    channel_name: '',
                    niche_bio: '',
                    location: '',
                    vibe_tags: [],
                    characters: [],
                    face_images: [],
                    logo_data_url: '',
                    logo_position: 'top-right',
                    colors: { primary: '', secondary: '', accent: '', background: '' },
                    preferred_style: '',
                    series: null,
                    retouch_defaults: null,
                    updated_at: null,
                },
            },
        });
        return res.json({ ok: true });
    } catch (err) {
        return res.status(500).json({ error: err?.message || 'Failed to clear Brand Kit' });
    }
});

// ==================== Automated 3-Email Onboarding Drip ====================
async function runOnboardingEmailDrip() {
    try {
        const now = Date.now();
        const fourteenDaysAgo = new Date(now - 14 * 24 * 60 * 60 * 1000);
        const twoDaysAgo = new Date(now - 48 * 60 * 60 * 1000);
        const fiveDaysAgo = new Date(now - 120 * 60 * 60 * 1000);

        // Day 2 email: free users signed up 48h–14d ago who haven't received Day 2 yet
        const day2Candidates = await User.find({
            subscription_tier: 'free',
            created_at: { $lte: twoDaysAgo, $gte: fourteenDaysAgo },
            'onboarding_emails.day2_sent_at': null,
        })
            .select('_id email credits brand_kit')
            .limit(20)
            .lean();

        for (const u of day2Candidates) {
            if (!u?.email) continue;
            await User.updateOne(
                { _id: u._id, 'onboarding_emails.day2_sent_at': null },
                { $set: { 'onboarding_emails.day2_sent_at': new Date() } }
            );
            await sendOnboardingDay2Email(u.email, Number(u.credits || 0)).catch(() => {});
        }

        // Day 5 email: free users signed up 5d–14d ago who haven't received Day 5 yet
        const day5Candidates = await User.find({
            subscription_tier: 'free',
            created_at: { $lte: fiveDaysAgo, $gte: fourteenDaysAgo },
            'onboarding_emails.day5_sent_at': null,
        })
            .select('_id email credits')
            .limit(20)
            .lean();

        for (const u of day5Candidates) {
            if (!u?.email) continue;
            await User.updateOne(
                { _id: u._id, 'onboarding_emails.day5_sent_at': null },
                { $set: { 'onboarding_emails.day5_sent_at': new Date() } }
            );
            await sendOnboardingDay5Email(u.email, Number(u.credits || 0)).catch(() => {});
        }
    } catch (err) {
        console.warn('Onboarding email drip tick failed:', err?.message || err);
    }
}

setTimeout(() => {
    runOnboardingEmailDrip().catch(() => {});
    setInterval(() => {
        runOnboardingEmailDrip().catch(() => {});
    }, 60 * 60 * 1000);
}, 2 * 60 * 1000);

start();

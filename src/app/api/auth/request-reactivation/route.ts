import { randomBytes } from 'node:crypto';
import nodemailer from 'nodemailer';
import { adminAuth, adminDb } from '@/lib/firebase-admin';
import { requireSelfServiceRecovery } from '@/lib/server/accountAccess';
import { errorResponse, HttpError } from '@/lib/server/auth';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!email.includes('@')) {
      throw new HttpError(400, 'Silakan masukkan alamat email yang valid.');
    }

    let user;
    try {
      user = await adminAuth.getUserByEmail(email);
    } catch (error) {
      if ((error as { code?: string }).code === 'auth/user-not-found') {
        throw new HttpError(404, 'Email ini tidak terdaftar dalam sistem autentikasi kami.');
      }
      throw error;
    }

    const profile = await adminDb.collection('users').doc(user.uid).get();
    requireSelfServiceRecovery(profile);
    if (!user.disabled) {
      throw new HttpError(400, 'Akun Anda sudah aktif. Silakan masuk.');
    }

    const smtpUser = process.env.SMTP_USER || process.env.GMAIL_USER;
    const smtpPass = process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD;
    const appUrl = process.env.NEXT_PUBLIC_APP_URL;
    if (!smtpUser || !smtpPass || !appUrl) {
      throw new HttpError(503, 'Pengiriman email reaktivasi sedang tidak tersedia.');
    }

    const token = randomBytes(32).toString('hex');
    const now = Date.now();
    const link = new URL('/reactivate', appUrl);
    link.searchParams.set('token', token);

    await adminDb.collection('reactivation_tokens').doc(token).create({
      uid: user.uid,
      email,
      displayName: user.displayName || profile.get('displayName') || '',
      delivery: 'email',
      used: false,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 24 * 60 * 60 * 1000).toISOString(),
    });

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: smtpUser, pass: smtpPass },
    });
    try {
      await transporter.sendMail({
        from: `"Sistem BAK YAPETIDU" <${smtpUser}>`,
        to: email,
        subject: '[REAKTIVASI AKUN] Permintaan Aktifkan Kembali Akun BAK YAPETIDU',
        text: `Buka tautan berikut untuk mengatur kata sandi baru dan mengaktifkan akun BAK YAPETIDU Anda.\n\n${link.href}\n\nTautan berlaku selama 24 jam. Abaikan email ini jika Anda tidak meminta reaktivasi.`,
      });
    } catch {
      throw new HttpError(503, 'Email reaktivasi gagal dikirim. Silakan coba lagi.');
    }

    return Response.json({ success: true, message: 'Tautan reaktivasi dikirim ke email Anda.' }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof HttpError) return errorResponse(error);
    console.error('Could not issue a reactivation link.');
    return Response.json({ error: 'Permintaan reaktivasi gagal diproses.' }, { status: 500 });
  }
}

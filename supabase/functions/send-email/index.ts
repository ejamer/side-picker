import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY')!;
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const APP_URL = Deno.env.get('APP_URL') ?? 'https://your-app.github.io/side-picker';
const FROM_EMAIL = Deno.env.get('FROM_EMAIL') ?? 'Side Picker <noreply@yourdomain.com>';

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

function generateOtp(): string {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function sendEmail(to: string, subject: string, html: string) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM_EMAIL, to, subject, html }),
  });
  if (!res.ok) throw new Error(`Resend error: ${await res.text()}`);
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' } });
  }

  try {
    const body = await req.json();
    const { type } = body;

    // --- Send verified-mode invite emails ---
    if (type === 'invite') {
      const { session_id, players } = body;
      // players: [{ name, email, token }]
      for (const player of players) {
        const link = `${APP_URL}#pt=${player.token}&sid=${session_id}`;
        await sendEmail(
          player.email,
          'Your Side Picker Invite',
          `<p>Hi ${player.name},</p>
           <p>You've been invited to pick your faction. Click your personal link below:</p>
           <p><a href="${link}">${link}</a></p>
           <p>You'll need to verify your email with a one-time code when you open it.</p>`
        );
      }
      return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
    }

    // --- Send OTP for verified player ---
    if (type === 'otp') {
      const { token } = body;

      // Look up the player token to get email
      const { data: pt, error: ptError } = await sb
        .from('player_tokens')
        .select('email, player_name')
        .eq('token', token)
        .single();

      if (ptError || !pt) {
        return new Response(JSON.stringify({ error: 'Token not found' }), { status: 404, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
      }

      // Rate limit: max 3 OTPs per token in last 10 minutes
      const { count } = await sb
        .from('otps')
        .select('*', { count: 'exact', head: true })
        .eq('token', token)
        .gte('created_at', new Date(Date.now() - 10 * 60 * 1000).toISOString());

      if ((count ?? 0) >= 3) {
        return new Response(JSON.stringify({ error: 'Too many OTP requests. Wait 10 minutes.' }), { status: 429, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
      }

      const otp = generateOtp();
      const hash = await sha256(otp);
      const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

      await sb.from('otps').insert({ token, otp_hash: hash, expires_at: expiresAt });

      await sendEmail(
        pt.email,
        'Your Side Picker Verification Code',
        `<p>Hi ${pt.player_name},</p>
         <p>Your verification code is: <strong style="font-size:1.5em">${otp}</strong></p>
         <p>This code expires in 15 minutes.</p>`
      );

      return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
    }

    return new Response(JSON.stringify({ error: 'Unknown type' }), { status: 400, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });

  } catch (err) {
    console.error(err);
    return new Response(JSON.stringify({ error: String(err) }), { status: 500, headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' } });
  }
});

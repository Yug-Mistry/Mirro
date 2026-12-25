import nodemailer from 'nodemailer';
import { env } from './env.js';

export interface InviteEmailInput {
  to: string;
  inviterName: string;
  boardTitle: string;
  role: 'editor' | 'commenter' | 'viewer';
  inviteUrl: string;
}

export interface InviteEmailResult {
  sent: boolean;
  provider: 'smtp' | 'resend' | 'console';
  error?: string;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeHeader(raw: string): string {
  return raw.replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeHttpUrl(raw: string): string {
  const parsed = new URL(raw);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Invite URL must use http or https protocol');
  }
  return parsed.toString();
}

function buildHtml(input: InviteEmailInput, safeUrl: string): string {
  const boardTitle = escapeHtml(input.boardTitle);
  const inviterName = escapeHtml(input.inviterName);
  const role = escapeHtml(input.role);
  const url = escapeHtml(safeUrl);
  return `
    <div style="font-family: Inter, system-ui, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px;">
      <h2 style="margin: 0 0 8px;">You're invited to ${boardTitle}</h2>
      <p style="color: #475569; margin: 0 0 20px;">
        <strong>${inviterName}</strong> invited you to collaborate on Mirro as <strong>${role}</strong>.
      </p>
      <a href="${url}"
         style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-weight: 600;">
        Open Board
      </a>
      <p style="color: #64748b; font-size: 12px; margin-top: 20px;">
        Or copy this link: <br/>
        <a href="${url}">${url}</a>
      </p>
    </div>
  `;
}

export async function sendInviteEmail(input: InviteEmailInput): Promise<InviteEmailResult> {
  const safeUrl = sanitizeHttpUrl(input.inviteUrl);
  const safeInviter = sanitizeHeader(input.inviterName);
  const safeBoardTitle = sanitizeHeader(input.boardTitle);
  const subject = `${safeInviter} invited you to "${safeBoardTitle}" on Mirro (${input.role})`;
  const html = buildHtml(input, safeUrl);
  const text = `${safeInviter} invited you to "${safeBoardTitle}" on Mirro as ${input.role}.\n\nOpen: ${safeUrl}`;

  // 1. SMTP (Gmail App Password, Brevo SMTP, Mailpit, etc.)
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS) {
    try {
      const transporter = nodemailer.createTransport({
        host: env.SMTP_HOST,
        port: env.SMTP_PORT,
        secure: env.SMTP_PORT === 465,
        auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
      });
      await transporter.sendMail({
        from: sanitizeHeader(env.EMAIL_FROM || env.SMTP_USER),
        to: input.to,
        subject,
        text,
        html,
      });
      return { sent: true, provider: 'smtp' };
    } catch (err) {
      return {
        sent: false,
        provider: 'smtp',
        error: err instanceof Error ? err.message : 'SMTP send failed',
      };
    }
  }

  // 2. Resend REST API
  if (env.RESEND_API_KEY) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${env.RESEND_API_KEY}`,
        },
        body: JSON.stringify({
          from: sanitizeHeader(env.EMAIL_FROM || 'Mirro <onboarding@resend.dev>'),
          to: [input.to],
          subject,
          html,
          text,
        }),
      });
      if (!res.ok) {
        return {
          sent: false,
          provider: 'resend',
          error: `Resend HTTP ${res.status}`,
        };
      }
      return { sent: true, provider: 'resend' };
    } catch (err) {
      return {
        sent: false,
        provider: 'resend',
        error: err instanceof Error ? err.message : 'Resend send failed',
      };
    }
  }

  // 3. Console fallback (prototype/local dev with zero email credentials)
  console.log(
    `[Mirro Invite Email - console fallback]\nTo: ${sanitizeHeader(input.to)}\nSubject: ${subject}\nURL: ${safeUrl}`,
  );
  return { sent: false, provider: 'console' };
}

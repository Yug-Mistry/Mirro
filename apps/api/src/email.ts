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

function buildHtml(input: InviteEmailInput): string {
  return `
    <div style="font-family: Inter, system-ui, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px;">
      <h2 style="margin: 0 0 8px;">You're invited to ${input.boardTitle}</h2>
      <p style="color: #475569; margin: 0 0 20px;">
        <strong>${input.inviterName}</strong> invited you to collaborate on Mirro as <strong>${input.role}</strong>.
      </p>
      <a href="${input.inviteUrl}"
         style="display: inline-block; background: #2563eb; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-weight: 600;">
        Open Board
      </a>
      <p style="color: #64748b; font-size: 12px; margin-top: 20px;">
        Or copy this link: <br/>
        <a href="${input.inviteUrl}">${input.inviteUrl}</a>
      </p>
    </div>
  `;
}

export async function sendInviteEmail(input: InviteEmailInput): Promise<InviteEmailResult> {
  const subject = `${input.inviterName} invited you to "${input.boardTitle}" on Mirro (${input.role})`;
  const html = buildHtml(input);
  const text = `${input.inviterName} invited you to "${input.boardTitle}" on Mirro as ${input.role}.\n\nOpen: ${input.inviteUrl}`;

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
        from: env.EMAIL_FROM || env.SMTP_USER,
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
          from: env.EMAIL_FROM || 'Mirro <onboarding@resend.dev>',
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
    `[Mirro Invite Email - console fallback]\nTo: ${input.to}\nSubject: ${subject}\nURL: ${input.inviteUrl}`,
  );
  return { sent: false, provider: 'console' };
}

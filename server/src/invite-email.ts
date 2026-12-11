import nodemailer from 'nodemailer';
import { HttpError } from './errors';

export type InviteEmailMessage = {
  to: string;
  workspaceName: string;
  invitedBy: string;
  role: string;
  inviteUrl: string;
  expiresAt: number;
};

export type InviteEmailSender = (message: InviteEmailMessage) => Promise<void>;

const requiredValue = (value: string | undefined, name: string) => {
  const trimmed = value?.trim();
  if (!trimmed) throw new HttpError(503, `Email invitations are unavailable: configure ${name}.`);
  return trimmed;
};

export function createInviteUrl(token: string): string {
  const configuredUrl = requiredValue(process.env.APP_BASE_URL, 'APP_BASE_URL');
  let baseUrl: URL;
  try {
    baseUrl = new URL(configuredUrl);
  } catch {
    throw new HttpError(503, 'Email invitations are unavailable: APP_BASE_URL must be a valid HTTP(S) URL.');
  }
  if (!['http:', 'https:'].includes(baseUrl.protocol) || baseUrl.username || baseUrl.password) {
    throw new HttpError(503, 'Email invitations are unavailable: APP_BASE_URL must be a valid HTTP(S) URL.');
  }
  if (process.env.NODE_ENV === 'production' && baseUrl.protocol !== 'https:') {
    throw new HttpError(503, 'Email invitations are unavailable: APP_BASE_URL must use HTTPS in production.');
  }
  const inviteUrl = new URL('/', baseUrl);
  inviteUrl.searchParams.set('invite', token);
  return inviteUrl.toString();
}

function smtpConfig() {
  const host = requiredValue(process.env.SMTP_HOST, 'SMTP_HOST');
  const from = requiredValue(process.env.SMTP_FROM, 'SMTP_FROM');
  const port = Number(process.env.SMTP_PORT ?? 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new HttpError(503, 'Email invitations are unavailable: SMTP_PORT must be a valid port number.');
  }

  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;
  if (Boolean(user) !== Boolean(pass)) {
    throw new HttpError(503, 'Email invitations are unavailable: configure both SMTP_USER and SMTP_PASS, or neither.');
  }

  const secureValue = process.env.SMTP_SECURE?.trim().toLowerCase();
  if (secureValue && !['true', 'false'].includes(secureValue)) {
    throw new HttpError(503, 'Email invitations are unavailable: SMTP_SECURE must be true or false.');
  }

  return {
    host,
    port,
    secure: secureValue ? secureValue === 'true' : port === 465,
    from,
    auth: user && pass ? { user, pass } : undefined,
  };
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]!);
}

export const sendInviteEmail: InviteEmailSender = async (message) => {
  const config = smtpConfig();
  const transporter = nodemailer.createTransport(config);
  const safeUrl = escapeHtml(message.inviteUrl);
  const safeWorkspace = escapeHtml(message.workspaceName);
  const safeInviter = escapeHtml(message.invitedBy);
  const expires = new Date(message.expiresAt).toUTCString();

  try {
    await transporter.sendMail({
      from: config.from,
      to: message.to,
      subject: "You're invited to a Workloom workspace",
      text: `${message.invitedBy} invited you to join ${message.workspaceName} on Workloom as a ${message.role}.\n\nAccept the invitation: ${message.inviteUrl}\n\nThis link expires ${expires}.`,
      html: `<p>${safeInviter} invited you to join <strong>${safeWorkspace}</strong> on Workloom as a ${escapeHtml(message.role)}.</p><p><a href="${safeUrl}">Accept the invitation</a></p><p>This link expires ${escapeHtml(expires)}.</p>`,
    });
  } catch (error) {
    console.error('Invite email delivery failed:', error);
    throw new HttpError(502, 'The invitation email could not be sent. Check the email provider settings and try again.');
  }
};

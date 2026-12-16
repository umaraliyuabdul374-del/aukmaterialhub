require('dotenv').config();
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { promisify } = require('util');
const cors = require('cors');
const nodemailer = require('nodemailer');
const { OAuth2Client } = require('google-auth-library');
const { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');

const app = express();
const PORT = process.env.PORT || 3000;
const scrypt = promisify(crypto.scrypt);

const publicDir = path.join(__dirname, 'aleeyus');
const uploadsDir = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
const usersFile = path.join(dataDir, 'users.json');
const materialsFile = path.join(dataDir, 'materials.json');
const repsFile = path.join(dataDir, 'reps.json');
const repInvitesFile = path.join(dataDir, 'rep-invites.json');
const repSessionsFile = path.join(dataDir, 'rep-sessions.json');
const studentSessionsFile = path.join(dataDir, 'student-sessions.json');
const adminSessionsFile = path.join(dataDir, 'admin-sessions.json');
const teacherAccountsFile = path.join(dataDir, 'teachers.json');
const teacherSessionsFile = path.join(dataDir, 'teacher-sessions.json');
const teacherInvitesFile = path.join(dataDir, 'teacher-invites.json');
const teacherPortalFile = path.join(dataDir, 'teacher-portal.json');
const teacherFilesDir = path.join(dataDir, 'teacher-files');
const REP_INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const REP_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STUDENT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TEACHER_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MATERIAL_TYPES = new Set(['Lecture notes', 'Past questions', 'Assignments', 'Slides', 'Other']);
const r2Settings = {
  endpoint: process.env.AWS_ENDPOINT_URL,
  bucket: process.env.AWS_BUCKET_NAME,
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
};
const r2Configured = Object.values(r2Settings).every(Boolean);
const configuredR2Client = r2Configured
  ? new S3Client({
      endpoint: r2Settings.endpoint,
      region: 'auto',
      credentials: {
        accessKeyId: r2Settings.accessKeyId,
        secretAccessKey: r2Settings.secretAccessKey
      }
    })
  : null;

[publicDir, uploadsDir, dataDir, teacherFilesDir].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));

if (Object.values(r2Settings).some(Boolean) && !r2Configured) {
  console.error('Cloudflare R2 configuration is incomplete. PDF uploads will use local storage until all AWS_* R2 settings are configured.');
}

app.use(cors());
app.use(express.json());
app.use(express.static(publicDir));
app.use('/uploads', express.static(uploadsDir));

function readJson(filePath, fallback) {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, filePath);
}

function getR2Client() {
  return app.locals.r2Client || configuredR2Client;
}

function getR2BucketName() {
  return app.locals.r2BucketName || r2Settings.bucket;
}

async function hashStudentPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = await scrypt(String(password), salt, 64);
  return `scrypt:${salt}:${derivedKey.toString('hex')}`;
}

async function verifyStudentPassword(password, storedHash) {
  const value = String(storedHash || '');
  if (/^[a-f0-9]{64}$/.test(value)) {
    const expected = Buffer.from(value, 'hex');
    const actual = crypto.createHash('sha256').update(String(password)).digest();
    return { valid: crypto.timingSafeEqual(actual, expected), needsUpgrade: true };
  }

  const [scheme, salt, storedKey] = value.split(':');
  if (
    scheme !== 'scrypt' ||
    !/^[a-f0-9]{32}$/.test(salt || '') ||
    !/^[a-f0-9]{128}$/.test(storedKey || '')
  ) {
    return { valid: false, needsUpgrade: false };
  }

  const expected = Buffer.from(storedKey, 'hex');
  const actual = await scrypt(String(password), salt, expected.length);
  return { valid: crypto.timingSafeEqual(actual, expected), needsUpgrade: false };
}

function hashInviteToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

async function hashRepPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derivedKey = await scrypt(password, salt, 64);
  return `${salt}:${derivedKey.toString('hex')}`;
}

async function verifyRepPassword(password, storedHash) {
  const [salt, storedKey] = String(storedHash || '').split(':');
  if (!salt || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{128}$/.test(storedKey || '')) {
    return false;
  }

  const expected = Buffer.from(storedKey, 'hex');
  const actual = await scrypt(password, salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

function publicRep(rep) {
  return {
    id: rep.id,
    email: rep.email,
    regNumber: rep.regNumber,
    name: rep.name,
    department: rep.department,
    level: rep.level
  };
}

function sendRepSessionCookie(res, token) {
  const attributes = [
    `rep_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(REP_SESSION_TTL_MS / 1000)}`
  ];
  if (process.env.NODE_ENV === 'production' || process.env.APP_BASE_URL?.startsWith('https://')) {
    attributes.push('Secure');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

function clearRepSessionCookie(res) {
  const attributes = ['rep_session=', 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (process.env.NODE_ENV === 'production' || process.env.APP_BASE_URL?.startsWith('https://')) {
    attributes.push('Secure');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

function sendStudentSessionCookie(res, token) {
  const attributes = [
    `student_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(STUDENT_SESSION_TTL_MS / 1000)}`
  ];
  if (process.env.NODE_ENV === 'production' || process.env.APP_BASE_URL?.startsWith('https://')) {
    attributes.push('Secure');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

function clearStudentSessionCookie(res) {
  const attributes = ['student_session=', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
  if (process.env.NODE_ENV === 'production' || process.env.APP_BASE_URL?.startsWith('https://')) {
    attributes.push('Secure');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

function sendTeacherSessionCookie(res, token) {
  const attributes = [
    `teacher_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(TEACHER_SESSION_TTL_MS / 1000)}`
  ];
  if (process.env.NODE_ENV === 'production' || process.env.APP_BASE_URL?.startsWith('https://')) {
    attributes.push('Secure');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

function clearTeacherSessionCookie(res) {
  const attributes = ['teacher_session=', 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (process.env.NODE_ENV === 'production' || process.env.APP_BASE_URL?.startsWith('https://')) {
    attributes.push('Secure');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

function getRepSessionToken(req) {
  const cookie = (req.headers.cookie || '').split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('rep_session='));
  if (!cookie) return '';
  return cookie.slice('rep_session='.length);
}

function getStudentSessionToken(req) {
  const cookie = (req.headers.cookie || '').split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('student_session='));
  if (!cookie) return '';
  return cookie.slice('student_session='.length);
}

function getTeacherSessionToken(req) {
  const cookie = (req.headers.cookie || '').split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('teacher_session='));
  if (!cookie) return '';
  return cookie.slice('teacher_session='.length);
}

function sendAdminSessionCookie(res, token) {
  const attributes = [
    `admin_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Max-Age=${Math.floor(ADMIN_SESSION_TTL_MS / 1000)}`
  ];
  if (process.env.NODE_ENV === 'production' || process.env.APP_BASE_URL?.startsWith('https://')) {
    attributes.push('Secure');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

function clearAdminSessionCookie(res) {
  const attributes = ['admin_session=', 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (process.env.NODE_ENV === 'production' || process.env.APP_BASE_URL?.startsWith('https://')) {
    attributes.push('Secure');
  }
  res.setHeader('Set-Cookie', attributes.join('; '));
}

function getAdminSessionToken(req) {
  const cookie = (req.headers.cookie || '').split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith('admin_session='));
  if (!cookie) return '';
  return cookie.slice('admin_session='.length);
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function requireRepSession(req, res, next) {
  const token = getRepSessionToken(req);
  const tokenHash = token ? hashInviteToken(token) : '';
  const sessions = readJson(repSessionsFile, []);
  const session = sessions.find(
    (item) => item.tokenHash === tokenHash && Date.parse(item.expiresAt) > Date.now()
  );
  const reps = readJson(repsFile, []);
  const rep = session && reps.find((item) => item.id === session.repId);

  if (!rep) {
    return res.status(401).json({ error: 'Please log in with your invited class-rep account.' });
  }

  req.rep = rep;
  req.repSessionHash = tokenHash;
  next();
}

function requireStudentSession(req, res, next) {
  const token = getStudentSessionToken(req);
  const tokenHash = token ? hashInviteToken(token) : '';
  const sessions = readJson(studentSessionsFile, []);
  const session = sessions.find(
    (item) => item.tokenHash === tokenHash && Date.parse(item.expiresAt) > Date.now()
  );
  const users = readJson(usersFile, []);
  const user = session && users.find((item) => item.id === session.userId);

  if (!user) {
    return res.status(401).json({ error: 'Please sign in to continue.' });
  }

  req.student = user;
  req.studentSessionHash = tokenHash;
  next();
}

function requireTeacherSession(req, res, next) {
  const token = getTeacherSessionToken(req);
  const tokenHash = token ? hashInviteToken(token) : '';
  const sessions = readJson(teacherSessionsFile, []);
  const session = sessions.find(
    (item) => item.tokenHash === tokenHash && Date.parse(item.expiresAt) > Date.now()
  );
  const teachers = readJson(teacherAccountsFile, []);
  const teacher = session && teachers.find((item) => item.id === session.teacherId && item.approved === true);

  if (!teacher) {
    return res.status(401).json({ error: 'Please sign in with an approved teacher account.' });
  }

  req.teacher = teacher;
  req.teacherSessionHash = tokenHash;
  next();
}

function requireAdminSession(req, res, next) {
  const token = getAdminSessionToken(req);
  const tokenHash = token ? hashInviteToken(token) : '';
  const sessions = readJson(adminSessionsFile, []);
  const session = sessions.find(
    (item) => item.tokenHash === tokenHash && Date.parse(item.expiresAt) > Date.now()
  );
  if (!session) {
    return res.status(401).json({ error: 'Please sign in to manage class-rep invitations.' });
  }

  req.admin = { email: session.email };
  req.adminSessionHash = tokenHash;
  next();
}

function createAdminSession(email, res) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString();
  const sessions = readJson(adminSessionsFile, []).filter(
    (session) => Date.parse(session.expiresAt) > Date.now()
  );
  sessions.push({ tokenHash: hashInviteToken(token), email, expiresAt });
  writeJson(adminSessionsFile, sessions);
  sendAdminSessionCookie(res, token);
}

function createTeacherSession(teacherId, res) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + TEACHER_SESSION_TTL_MS).toISOString();
  const sessions = readJson(teacherSessionsFile, []).filter(
    (session) => Date.parse(session.expiresAt) > Date.now()
  );
  sessions.push({ tokenHash: hashInviteToken(token), teacherId, expiresAt });
  writeJson(teacherSessionsFile, sessions);
  sendTeacherSessionCookie(res, token);
}

app.post('/api/admin/login', asyncRoute(async (req, res) => {
  const expectedEmail = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const passwordHash = process.env.ADMIN_PASSWORD_HASH || '';
  const [salt, digest] = passwordHash.split(':');
  if (
    !expectedEmail ||
    !/^[a-f0-9]{32}$/.test(salt || '') ||
    !/^[a-f0-9]{128}$/.test(digest || '')
  ) {
    return res.status(503).json({ error: 'Admin login is not configured. Set ADMIN_EMAIL and ADMIN_PASSWORD_HASH in .env.' });
  }

  const { email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || typeof password !== 'string') {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  const providedEmail = Buffer.from(cleanEmail);
  const configuredEmail = Buffer.from(expectedEmail);
  const emailMatches = providedEmail.length === configuredEmail.length &&
    crypto.timingSafeEqual(providedEmail, configuredEmail);
  const passwordMatches = await verifyRepPassword(password, passwordHash);
  if (!emailMatches || !passwordMatches) {
    return res.status(401).json({ error: 'Invalid admin email or password.' });
  }

  createAdminSession(expectedEmail, res);
  res.json({ admin: { email: expectedEmail } });
}));

app.get('/api/admin/session', requireAdminSession, (req, res) => {
  res.json({ admin: req.admin });
});

app.get('/api/admin/overview', requireAdminSession, (req, res) => {
  const pendingInvitations = readJson(repInvitesFile, []).filter(
    (invite) => Date.parse(invite.expiresAt) > Date.now()
  );
  const reps = readJson(repsFile, []);
  const students = readJson(usersFile, []);
  const materials = readJson(materialsFile, []);
  const activity = [];

  function addActivity(type, title, detail, timestamp) {
    const time = Date.parse(timestamp || '');
    if (!Number.isFinite(time)) return;
    activity.push({ type, title, detail, at: new Date(time).toISOString() });
  }

  for (const invite of pendingInvitations) {
    addActivity(
      'invitation',
      `Invitation sent to ${invite.name}`,
      `${invite.department} · ${invite.level}`,
      invite.sentAt
    );
  }
  for (const rep of reps) {
    addActivity(
      'representative',
      `${rep.name} activated as a class rep`,
      `${rep.department} · ${rep.level}`,
      rep.createdAt
    );
  }
  for (const student of students) {
    addActivity(
      'student',
      `${student.fullName} created a student account`,
      student.department,
      student.createdAt
    );
  }
  for (const material of materials) {
    addActivity(
      'material',
      `${material.title} uploaded`,
      `${material.courseCode} · ${material.department}`,
      material.uploadedAt
    );
  }

  activity.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  res.json({
    stats: {
      pendingInvitations: pendingInvitations.length,
      activeRepresentatives: reps.length,
      studentAccounts: students.length,
      uploadedMaterials: materials.length
    },
    activity: activity.slice(0, 8)
  });
});

app.post('/api/admin/logout', requireAdminSession, (req, res) => {
  const sessions = readJson(adminSessionsFile, []);
  writeJson(
    adminSessionsFile,
    sessions.filter((session) => session.tokenHash !== req.adminSessionHash)
  );
  clearAdminSessionCookie(res);
  res.status(204).end();
});

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]);
}

function getInviteMailTransport() {
  if (app.locals.repInviteMailTransport) return app.locals.repInviteMailTransport;
  const user = process.env.GMAIL_USER;
  const password = process.env.GMAIL_APP_PASSWORD;
  if (!user || !password) return null;

  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass: password.replace(/\s/g, '') }
  });
}

function getInviteBaseUrl() {
  let baseUrl;
  try {
    baseUrl = new URL(process.env.APP_BASE_URL || '');
  } catch {
    return null;
  }

  const localHosts = ['localhost', '127.0.0.1', '[::1]'];
  if (
    !['http:', 'https:'].includes(baseUrl.protocol) ||
    (baseUrl.protocol !== 'https:' && !localHosts.includes(baseUrl.hostname)) ||
    baseUrl.username ||
    baseUrl.password
  ) {
    return null;
  }

  return baseUrl;
}

function getRepInviteEmailConfiguration() {
  const baseUrl = getInviteBaseUrl();
  const provider = String(process.env.EMAIL_PROVIDER || 'gmail').trim().toLowerCase();
  if (provider === 'resend') {
    const apiKey = process.env.RESEND_API_KEY;
    const from = process.env.EMAIL_FROM;
    return baseUrl && apiKey && from
      ? { baseUrl, provider, apiKey, from }
      : null;
  }
  if (provider !== 'gmail') return null;

  const transport = getInviteMailTransport();
  const from = process.env.GMAIL_USER;
  return baseUrl && transport && from
    ? { baseUrl, provider, transport, from }
    : null;
}

function getInviteEmailConfigurationError() {
  if (String(process.env.EMAIL_PROVIDER || '').trim().toLowerCase() === 'resend') {
    return 'Resend is not configured. Set APP_BASE_URL, RESEND_API_KEY, and EMAIL_FROM, and verify your sending domain in Resend.';
  }
  return 'Email invitations are not configured. Set APP_BASE_URL, GMAIL_USER, and GMAIL_APP_PASSWORD.';
}

function getInviteEmailDeliveryError(action) {
  if (String(process.env.EMAIL_PROVIDER || '').trim().toLowerCase() === 'resend') {
    return `Could not ${action} the email. Check the Resend API key and verified sender domain.`;
  }
  return `Could not ${action} the email. Check the Gmail SMTP settings.`;
}

async function deliverInviteEmail(configuration, message) {
  if (configuration.provider === 'resend') {
    const send = app.locals.resendEmailFetch || fetch;
    const response = await send('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${configuration.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      throw new Error(`Resend returned HTTP ${response.status}.`);
    }
    return;
  }

  await configuration.transport.sendMail(message);
}

function getTeacherInviteSmsConfiguration() {
  const baseUrl = getInviteBaseUrl();
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  return baseUrl && accountSid && authToken && from
    ? { baseUrl, accountSid, authToken, from }
    : null;
}

async function sendRepInviteEmail(invite, token, configuration) {
  const { baseUrl, from } = configuration;
  const inviteUrl = new URL('/rep-invite.html', baseUrl);
  inviteUrl.hash = `token=${token}`;
  const personalMessage = String(invite.message || '').trim();
  const textMessage = personalMessage ? `${personalMessage}\n\n` : '';
  const htmlMessage = personalMessage
    ? `<p>${escapeHtml(personalMessage).replace(/\r?\n/g, '<br>')}</p>`
    : '';
  await deliverInviteEmail(configuration, {
    from,
    to: invite.email,
    subject: 'Your Al-Qalam class-rep invitation',
    text: `Hello ${invite.name},\n\n${textMessage}You have been invited to upload course materials as the class rep for ${invite.department}, ${invite.level}.\n\nAccept your invitation and set your password within 24 hours:\n${inviteUrl.href}\n\nIf you were not expecting this invitation, you can ignore this email.`,
    html: `<p>Hello ${escapeHtml(invite.name)},</p>${htmlMessage}<p>You have been invited to upload course materials as the class rep for ${escapeHtml(invite.department)}, ${escapeHtml(invite.level)}.</p><p><a href="${inviteUrl.href}">Accept your class-rep invitation</a>. This link expires in 24 hours.</p><p>If you were not expecting this invitation, you can ignore this email.</p>`
  });
}

async function sendTeacherInviteEmail(invite, token, configuration) {
  const { baseUrl, from } = configuration;
  const inviteUrl = new URL('/teacher.html', baseUrl);
  inviteUrl.hash = `token=${token}`;
  const personalMessage = String(invite.message || '').trim();
  const textMessage = personalMessage ? `${personalMessage}\n\n` : '';
  const htmlMessage = personalMessage
    ? `<p>${escapeHtml(personalMessage).replace(/\r?\n/g, '<br>')}</p>`
    : '';
  await deliverInviteEmail(configuration, {
    from,
    to: invite.email,
    subject: 'Invitation alert: You are invited to the Al-Qalam Teacher Portal',
    text: `TEACHER INVITATION ALERT\n\nHello ${invite.name},\n\n${textMessage}You have been invited to join the Al-Qalam Teacher / Lecturer Portal.\n\nAccept your invitation and set your password within 24 hours:\n${inviteUrl.href}\n\nIf you were not expecting this invitation, you can ignore this email.`,
    html: `<div style="max-width:560px;margin:0 auto;padding:24px;font-family:Arial,sans-serif;color:#1f2937"><p style="margin:0 0 12px;color:#0f766e;font-size:13px;font-weight:bold;letter-spacing:1px">TEACHER INVITATION ALERT</p><h1 style="margin:0 0 16px;font-size:24px">You have been invited</h1><p>Hello ${escapeHtml(invite.name)},</p>${htmlMessage}<p>You have been invited to join the Al-Qalam Teacher / Lecturer Portal.</p><p style="margin:24px 0"><a href="${escapeHtml(inviteUrl.href)}" style="display:inline-block;padding:14px 20px;border-radius:6px;background:#0f766e;color:#ffffff;font-weight:bold;text-decoration:none">Accept invitation</a></p><p>This secure link expires in 24 hours. If the button does not work, open this link:<br><a href="${escapeHtml(inviteUrl.href)}">${escapeHtml(inviteUrl.href)}</a></p><p style="color:#6b7280;font-size:13px">If you were not expecting this invitation, you can ignore this email.</p></div>`
  });
}

async function sendTeacherInviteSms(invite, token, { baseUrl, accountSid, authToken, from }) {
  const injectedSender = app.locals.teacherInviteSmsSender;
  if (injectedSender) {
    await injectedSender(invite, token);
    return;
  }

  const inviteUrl = new URL('/teacher.html', baseUrl);
  inviteUrl.hash = `token=${token}`;
  const body = new URLSearchParams({
    To: invite.phone,
    From: from,
    Body: `Al-Qalam teacher invitation: accept within 24 hours and set your password: ${inviteUrl.href}`
  });
  const response = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(accountSid)}/Messages.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body
    }
  );
  if (!response.ok) {
    throw new Error(`Twilio returned HTTP ${response.status}.`);
  }
}

async function sendTeacherInviteNotifications(invite, token, emailConfiguration, smsConfiguration) {
  const smsRequested = Boolean(invite.phone);
  const smsConfigured = smsRequested && Boolean(smsConfiguration);
  const [emailResult, smsResult] = await Promise.allSettled([
    sendTeacherInviteEmail(invite, token, emailConfiguration),
    smsConfigured
      ? sendTeacherInviteSms(invite, token, smsConfiguration)
      : Promise.resolve()
  ]);
  const delivery = {
    email: emailResult.status === 'fulfilled',
    smsRequested,
    sms: smsConfigured ? smsResult.status === 'fulfilled' : null
  };
  const results = [['email', emailResult]];
  if (smsConfigured) results.push(['SMS', smsResult]);
  for (const [channel, result] of results) {
    if (result.status === 'rejected') {
      console.error(`Teacher invitation ${channel} failed:`, result.reason.message);
    }
  }
  return delivery;
}

function createRepSession(repId, res) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + REP_SESSION_TTL_MS).toISOString();
  const sessions = readJson(repSessionsFile, []).filter(
    (session) => Date.parse(session.expiresAt) > Date.now()
  );
  sessions.push({ tokenHash: hashInviteToken(token), repId, expiresAt });
  writeJson(repSessionsFile, sessions);
  sendRepSessionCookie(res, token);
}

function createStudentSession(userId, res) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + STUDENT_SESSION_TTL_MS).toISOString();
  const sessions = readJson(studentSessionsFile, []).filter(
    (session) => Date.parse(session.expiresAt) > Date.now()
  );
  sessions.push({ tokenHash: hashInviteToken(token), userId, expiresAt });
  writeJson(studentSessionsFile, sessions);
  sendStudentSessionCookie(res, token);
}

app.post('/api/admin/rep-invites', requireAdminSession, asyncRoute(async (req, res) => {
  const { email, regNumber, name, department, level, message } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanRegNumber = String(regNumber || '').trim().toUpperCase();
  const cleanName = String(name || '').trim();
  const cleanDepartment = String(department || '').trim();
  const cleanLevel = String(level || '').trim();
  if (message !== undefined && typeof message !== 'string') {
    return res.status(400).json({ error: 'The personal message must be plain text.' });
  }
  const cleanMessage = typeof message === 'string' ? message.trim() : '';

  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
    !cleanRegNumber ||
    !cleanName ||
    !cleanDepartment ||
    !cleanLevel
  ) {
    return res.status(400).json({ error: 'Enter a valid email and all class-rep details.' });
  }
  if (cleanMessage.length > 2000) {
    return res.status(400).json({ error: 'The personal message must be 2,000 characters or fewer.' });
  }

  const emailConfiguration = getRepInviteEmailConfiguration();
  if (!emailConfiguration) {
    return res.status(503).json({
      error: getInviteEmailConfigurationError()
    });
  }

  const reps = readJson(repsFile, []);
  if (reps.some((rep) => rep.email === cleanEmail || rep.regNumber === cleanRegNumber)) {
    return res.status(409).json({ error: 'An active class-rep account already uses that email or registration number.' });
  }

  const now = Date.now();
  const invites = readJson(repInvitesFile, []).filter(
    (invite) => Date.parse(invite.expiresAt) > now
  );
  if (invites.some((invite) => invite.email === cleanEmail || invite.regNumber === cleanRegNumber)) {
    return res.status(409).json({ error: 'An unexpired invitation already uses that email or registration number.' });
  }

  const token = crypto.randomBytes(32).toString('base64url');
  const invite = {
    id: crypto.randomUUID(),
    email: cleanEmail,
    regNumber: cleanRegNumber,
    name: cleanName,
    department: cleanDepartment,
    level: cleanLevel,
    message: cleanMessage,
    tokenHash: hashInviteToken(token),
    sentAt: new Date(now).toISOString(),
    expiresAt: new Date(now + REP_INVITE_TTL_MS).toISOString()
  };
  invites.push(invite);
  writeJson(repInvitesFile, invites);

  try {
    await sendRepInviteEmail(invite, token, emailConfiguration);
  } catch (error) {
    writeJson(repInvitesFile, invites.filter((item) => item.id !== invite.id));
    console.error('Class-rep invitation email failed:', error.message);
    return res.status(502).json({ error: getInviteEmailDeliveryError('send') });
  }

  res.status(201).json({ sent: true, expiresAt: invite.expiresAt });
}));

app.get('/api/admin/rep-invites', requireAdminSession, (req, res) => {
  const now = Date.now();
  const invitations = readJson(repInvitesFile, [])
    .filter((invite) => Date.parse(invite.expiresAt) > now)
    .map((invite) => ({
      id: invite.id,
      email: invite.email,
      regNumber: invite.regNumber,
      name: invite.name,
      department: invite.department,
      level: invite.level,
      sentAt: invite.sentAt || null,
      expiresAt: invite.expiresAt
    }))
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));

  res.json({ invitations });
});

app.post('/api/admin/rep-invites/:inviteId/resend', requireAdminSession, asyncRoute(async (req, res) => {
  const emailConfiguration = getRepInviteEmailConfiguration();
  if (!emailConfiguration) {
    return res.status(503).json({
      error: getInviteEmailConfigurationError()
    });
  }

  const invites = readJson(repInvitesFile, []);
  const index = invites.findIndex((invite) => invite.id === req.params.inviteId);
  if (index < 0 || Date.parse(invites[index].expiresAt) <= Date.now()) {
    return res.status(404).json({ error: 'Pending invitation not found.' });
  }

  const previousInvite = invites[index];
  const token = crypto.randomBytes(32).toString('base64url');
  const resentInvite = {
    ...previousInvite,
    tokenHash: hashInviteToken(token),
    sentAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + REP_INVITE_TTL_MS).toISOString()
  };
  invites[index] = resentInvite;
  writeJson(repInvitesFile, invites);

  try {
    await sendRepInviteEmail(resentInvite, token, emailConfiguration);
  } catch (error) {
    const currentInvites = readJson(repInvitesFile, []);
    const currentIndex = currentInvites.findIndex(
      (invite) => invite.id === resentInvite.id && invite.tokenHash === resentInvite.tokenHash
    );
    if (currentIndex >= 0) {
      currentInvites[currentIndex] = previousInvite;
      writeJson(repInvitesFile, currentInvites);
    }
    console.error('Class-rep invitation email failed:', error.message);
    return res.status(502).json({ error: getInviteEmailDeliveryError('resend') });
  }

  res.json({ sent: true, expiresAt: resentInvite.expiresAt });
}));

app.delete('/api/admin/rep-invites/:inviteId', requireAdminSession, (req, res) => {
  const invites = readJson(repInvitesFile, []);
  if (!invites.some((invite) => invite.id === req.params.inviteId)) {
    return res.status(404).json({ error: 'Invitation not found.' });
  }

  writeJson(
    repInvitesFile,
    invites.filter((invite) => invite.id !== req.params.inviteId)
  );
  res.status(204).end();
});

app.post('/api/admin/teacher-invites', requireAdminSession, asyncRoute(async (req, res) => {
  const { email, name, phone, message } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(name || '').trim();
  const cleanPhone = String(phone || '').replace(/[()\s.-]/g, '');
  if (message !== undefined && typeof message !== 'string') {
    return res.status(400).json({ error: 'The personal message must be plain text.' });
  }
  const cleanMessage = typeof message === 'string' ? message.trim() : '';
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) ||
    !cleanName ||
    (cleanPhone && !/^\+[1-9]\d{7,14}$/.test(cleanPhone))
  ) {
    return res.status(400).json({ error: 'Enter a valid email address and teacher name. Any phone number must use international format.' });
  }
  if (cleanName.length > 120 || cleanMessage.length > 2000) {
    return res.status(400).json({ error: 'The teacher name or personal message is too long.' });
  }

  const emailConfiguration = getRepInviteEmailConfiguration();
  const smsConfiguration = getTeacherInviteSmsConfiguration();
  if (!emailConfiguration) {
    return res.status(503).json({
      error: getInviteEmailConfigurationError()
    });
  }

  const teachers = readJson(teacherAccountsFile, []);
  if (teachers.some((teacher) => teacher.email === cleanEmail)) {
    return res.status(409).json({ error: 'An active teacher account already uses that email.' });
  }
  const now = Date.now();
  const invites = readJson(teacherInvitesFile, []).filter(
    (invite) => Date.parse(invite.expiresAt) > now
  );
  if (invites.some((invite) => invite.email === cleanEmail)) {
    return res.status(409).json({ error: 'An unexpired teacher invitation already uses that email.' });
  }

  const token = crypto.randomBytes(32).toString('base64url');
  const invite = {
    id: crypto.randomUUID(),
    email: cleanEmail,
    name: cleanName,
    ...(cleanPhone ? { phone: cleanPhone } : {}),
    message: cleanMessage,
    tokenHash: hashInviteToken(token),
    sentAt: new Date(now).toISOString(),
    expiresAt: new Date(now + REP_INVITE_TTL_MS).toISOString()
  };
  invites.push(invite);
  writeJson(teacherInvitesFile, invites);

  const delivery = await sendTeacherInviteNotifications(invite, token, emailConfiguration, smsConfiguration);
  if (!delivery.email && !delivery.sms) {
    writeJson(teacherInvitesFile, invites.filter((item) => item.id !== invite.id));
    return res.status(502).json({ error: 'Could not send the teacher invitation by email or SMS. Check the configured email provider and Twilio settings.' });
  }

  res.status(201).json({ sent: true, delivery, expiresAt: invite.expiresAt });
}));

app.get('/api/admin/teacher-invites', requireAdminSession, (req, res) => {
  const invitations = readJson(teacherInvitesFile, [])
    .filter((invite) => Date.parse(invite.expiresAt) > Date.now())
    .map(({ id, email, name, sentAt, expiresAt }) => ({
      id,
      email,
      name,
      sentAt: sentAt || null,
      expiresAt
    }))
    .sort((a, b) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt));
  res.json({ invitations });
});

app.post('/api/admin/teacher-invites/:inviteId/resend', requireAdminSession, asyncRoute(async (req, res) => {
  const emailConfiguration = getRepInviteEmailConfiguration();
  const smsConfiguration = getTeacherInviteSmsConfiguration();
  if (!emailConfiguration) {
    return res.status(503).json({
      error: getInviteEmailConfigurationError()
    });
  }

  const invites = readJson(teacherInvitesFile, []);
  const index = invites.findIndex((invite) => invite.id === req.params.inviteId);
  if (index < 0 || Date.parse(invites[index].expiresAt) <= Date.now()) {
    return res.status(404).json({ error: 'Pending teacher invitation not found.' });
  }

  const previousInvite = invites[index];
  const token = crypto.randomBytes(32).toString('base64url');
  const resentInvite = {
    ...previousInvite,
    tokenHash: hashInviteToken(token),
    sentAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + REP_INVITE_TTL_MS).toISOString()
  };
  invites[index] = resentInvite;
  writeJson(teacherInvitesFile, invites);

  const delivery = await sendTeacherInviteNotifications(resentInvite, token, emailConfiguration, smsConfiguration);
  if (!delivery.email && !delivery.sms) {
    const currentInvites = readJson(teacherInvitesFile, []);
    const currentIndex = currentInvites.findIndex(
      (invite) => invite.id === resentInvite.id && invite.tokenHash === resentInvite.tokenHash
    );
    if (currentIndex >= 0) {
      currentInvites[currentIndex] = previousInvite;
      writeJson(teacherInvitesFile, currentInvites);
    }
    return res.status(502).json({ error: 'Could not resend the teacher invitation by email or SMS. Check the configured email provider and Twilio settings.' });
  }

  res.json({ sent: true, delivery, expiresAt: resentInvite.expiresAt });
}));

app.delete('/api/admin/teacher-invites/:inviteId', requireAdminSession, (req, res) => {
  const invites = readJson(teacherInvitesFile, []);
  if (!invites.some((invite) => invite.id === req.params.inviteId)) {
    return res.status(404).json({ error: 'Teacher invitation not found.' });
  }
  writeJson(
    teacherInvitesFile,
    invites.filter((invite) => invite.id !== req.params.inviteId)
  );
  res.status(204).end();
});

app.post('/api/rep/invites/accept', asyncRoute(async (req, res) => {
  const { token, password } = req.body || {};
  if (typeof token !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Invitation link and password are required.' });
  }
  if (password.length < 12) {
    return res.status(400).json({ error: 'Choose a password with at least 12 characters.' });
  }

  const tokenHash = hashInviteToken(token);
  const invites = readJson(repInvitesFile, []);
  const invite = invites.find((item) => item.tokenHash === tokenHash);
  if (!invite || Date.parse(invite.expiresAt) <= Date.now()) {
    return res.status(400).json({ error: 'This invitation is invalid, expired, or already used.' });
  }

  const reps = readJson(repsFile, []);
  if (reps.some((rep) => rep.email === invite.email || rep.regNumber === invite.regNumber)) {
    return res.status(409).json({ error: 'This invitation has already been used.' });
  }

  const rep = {
    id: crypto.randomUUID(),
    email: invite.email,
    regNumber: invite.regNumber,
    name: invite.name,
    department: invite.department,
    level: invite.level,
    passwordHash: await hashRepPassword(password),
    createdAt: new Date().toISOString()
  };
  reps.push(rep);
  writeJson(repsFile, reps);
  writeJson(repInvitesFile, invites.filter((item) => item.id !== invite.id));
  createRepSession(rep.id, res);
  res.status(201).json({ rep: publicRep(rep) });
}));

app.post('/api/rep/login', asyncRoute(async (req, res) => {
  const { email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || typeof password !== 'string') {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  const reps = readJson(repsFile, []);
  const rep = reps.find((item) => item.email === cleanEmail);
  if (!rep || !(await verifyRepPassword(password, rep.passwordHash))) {
    return res.status(401).json({
      error: 'Invalid class-rep email or password. Class-rep accounts must be activated from an invitation; admin login details do not work here.'
    });
  }

  createRepSession(rep.id, res);
  res.json({ rep: publicRep(rep) });
}));

app.get('/api/rep/session', requireRepSession, (req, res) => {
  res.json({ rep: publicRep(req.rep) });
});

app.post('/api/rep/logout', requireRepSession, (req, res) => {
  const sessions = readJson(repSessionsFile, []);
  writeJson(
    repSessionsFile,
    sessions.filter((session) => session.tokenHash !== req.repSessionHash)
  );
  clearRepSessionCookie(res);
  res.status(204).end();
});

// ---------- Student Auth Routes ----------
function publicStudent(user) {
  return {
    regNumber: user.regNumber,
    fullName: user.fullName,
    email: user.email || '',
    department: user.department
  };
}

app.post('/api/auth/register', asyncRoute(async (req, res) => {
  const { regNumber, fullName, email, department, password } = req.body || {};
  if (!regNumber || !fullName || !department || !password) {
    return res.status(400).json({ error: 'Registration number, full name, department, and password are required.' });
  }

  const users = readJson(usersFile, []);
  const cleanReg = String(regNumber).trim().toUpperCase();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }

  if (users.some((u) => u.regNumber === cleanReg)) {
    return res.status(409).json({ error: 'An account with this registration number already exists.' });
  }
  if (cleanEmail && users.some((u) => String(u.email || '').toLowerCase() === cleanEmail)) {
    return res.status(409).json({ error: 'An account with this email address already exists.' });
  }

  const newUser = {
    id: crypto.randomUUID(),
    regNumber: cleanReg,
    fullName: String(fullName).trim(),
    ...(cleanEmail ? { email: cleanEmail } : {}),
    department: String(department).trim(),
    passwordHash: await hashStudentPassword(password),
    createdAt: new Date().toISOString()
  };

  users.push(newUser);
  writeJson(usersFile, users);
  createStudentSession(newUser.id, res);

  res.status(201).json({
    user: publicStudent(newUser)
  });
}));

app.get('/api/auth/config', (req, res) => {
  res.json({ googleClientId: process.env.GOOGLE_CLIENT_ID || '' });
});

app.post('/api/auth/google', asyncRoute(async (req, res) => {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const credential = String(req.body?.credential || '');
  if (!clientId) {
    return res.status(503).json({ error: 'Google sign-in is not configured. Please use email sign-in.' });
  }
  if (!credential || credential.length > 10000) {
    return res.status(400).json({ error: 'A Google sign-in credential is required.' });
  }

  let payload;
  try {
    const client = app.locals.googleAuthClient || new OAuth2Client(clientId);
    const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
    payload = ticket.getPayload();
  } catch {
    return res.status(401).json({ error: 'Google could not verify your sign-in. Please try again.' });
  }

  const googleSub = String(payload?.sub || '');
  const email = String(payload?.email || '').trim().toLowerCase();
  if (
    !googleSub ||
    payload.email_verified !== true ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return res.status(401).json({ error: 'Use a Google account with a verified email address.' });
  }

  const users = readJson(usersFile, []);
  const user = users.find((item) => item.googleSub === googleSub)
    || users.find((item) => String(item.email || '').toLowerCase() === email);
  if (!user) {
    const regNumber = String(req.body?.regNumber || '').trim().toUpperCase();
    const department = String(req.body?.department || '').trim();
    if (!regNumber || !department) {
      return res.json({ profileRequired: true });
    }
    if (users.some((item) => item.regNumber === regNumber)) {
      const existingUser = users.find((item) => item.regNumber === regNumber);
      const existingPassword = String(req.body?.existingPassword || '');
      if (!existingPassword) {
        return res.status(409).json({
          linkRequired: true,
          error: 'An account already uses this registration number. Enter its password to securely link Google.'
        });
      }
      const passwordCheck = await verifyStudentPassword(existingPassword, existingUser.passwordHash);
      if (!passwordCheck.valid) {
        return res.status(401).json({ error: 'The existing student account password is incorrect.' });
      }
      if (existingUser.googleSub && existingUser.googleSub !== googleSub) {
        return res.status(409).json({ error: 'This student account is linked to a different Google account.' });
      }
      if (!existingUser.googleSub) existingUser.googleSub = googleSub;
      if (!existingUser.email) existingUser.email = email;
      if (passwordCheck.needsUpgrade) {
        existingUser.passwordHash = await hashStudentPassword(existingPassword);
      }
      writeJson(usersFile, users);
      createStudentSession(existingUser.id, res);
      return res.json({ user: publicStudent(existingUser) });
    }
    const newUser = {
      id: crypto.randomUUID(),
      regNumber,
      fullName: String(payload.name || email.split('@')[0]).trim(),
      email,
      department,
      googleSub,
      passwordHash: await hashStudentPassword(crypto.randomBytes(32).toString('base64url')),
      createdAt: new Date().toISOString()
    };
    users.push(newUser);
    writeJson(usersFile, users);
    createStudentSession(newUser.id, res);
    return res.status(201).json({ user: publicStudent(newUser) });
  }
  if (user.googleSub && user.googleSub !== googleSub) {
    return res.status(409).json({ error: 'This student account is linked to a different Google account.' });
  }
  if (!user.googleSub) {
    user.googleSub = googleSub;
    writeJson(usersFile, users);
  }

  createStudentSession(user.id, res);
  res.json({ user: publicStudent(user) });
}));

app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const { regNumber, email, password } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const users = readJson(usersFile, []);
  const cleanReg = String(regNumber || '').trim().toUpperCase();
  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }
  if (!password || (!cleanEmail && !cleanReg)) {
    return res.status(400).json({ error: 'Enter your email or registration number and password.' });
  }
  const user = users.find((item) =>
    cleanEmail
      ? String(item.email || '').toLowerCase() === cleanEmail
      : item.regNumber === cleanReg
  );

  const passwordCheck = user
    ? await verifyStudentPassword(password, user.passwordHash)
    : { valid: false, needsUpgrade: false };
  if (!user || !passwordCheck.valid) {
    return res.status(401).json({
      error: cleanEmail ? 'Invalid email or password.' : 'Invalid registration number or password.'
    });
  }

  if (passwordCheck.needsUpgrade) {
    user.passwordHash = await hashStudentPassword(password);
    writeJson(usersFile, users);
  }

  createStudentSession(user.id, res);
  res.json({ user: publicStudent(user) });
}));

app.get('/api/auth/session', requireStudentSession, (req, res) => {
  res.json({ user: publicStudent(req.student) });
});

app.post('/api/auth/logout', (req, res) => {
  const token = getStudentSessionToken(req);
  if (token) {
    const tokenHash = hashInviteToken(token);
    const sessions = readJson(studentSessionsFile, []);
    writeJson(
      studentSessionsFile,
      sessions.filter((session) => session.tokenHash !== tokenHash)
    );
  }
  clearStudentSessionCookie(res);
  res.status(204).end();
});

// ---------- Teacher Authentication ----------
function publicTeacher(teacher) {
  return {
    id: teacher.id,
    email: teacher.email,
    fullName: teacher.fullName,
    role: 'teacher'
  };
}

app.post('/api/teacher/invites/accept', asyncRoute(async (req, res) => {
  const { token, password } = req.body || {};
  if (typeof token !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Invitation link and password are required.' });
  }
  if (password.length < 12) {
    return res.status(400).json({ error: 'Choose a password with at least 12 characters.' });
  }

  const invitations = readJson(teacherInvitesFile, []);
  const invitation = invitations.find((item) => item.tokenHash === hashInviteToken(token));
  if (!invitation || Date.parse(invitation.expiresAt) <= Date.now()) {
    return res.status(400).json({ error: 'This teacher invitation is invalid, expired, or already used.' });
  }

  const teachers = readJson(teacherAccountsFile, []);
  if (teachers.some((teacher) => teacher.email === invitation.email)) {
    return res.status(409).json({ error: 'A teacher account already uses this email.' });
  }

  const teacher = {
    id: crypto.randomUUID(),
    email: invitation.email,
    fullName: invitation.name,
    passwordHash: await hashStudentPassword(password),
    approved: true,
    createdAt: new Date().toISOString(),
    invitedBy: 'admin'
  };
  teachers.push(teacher);
  writeJson(teacherAccountsFile, teachers);
  writeJson(teacherInvitesFile, invitations.filter((item) => item.id !== invitation.id));
  createTeacherSession(teacher.id, res);
  res.status(201).json({ teacher: publicTeacher(teacher) });
}));

app.post('/api/teacher/register', asyncRoute(async (req, res) => {
  const expectedCode = String(process.env.TEACHER_INVITE_CODE || '');
  if (!expectedCode) {
    return res.status(503).json({ error: 'Teacher registration is not configured. Ask the administrator to set TEACHER_INVITE_CODE.' });
  }

  const { email, fullName, password, inviteCode } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanName = String(fullName || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || !cleanName || typeof password !== 'string') {
    return res.status(400).json({ error: 'A valid email, full name, and password are required.' });
  }
  if (password.length < 12) {
    return res.status(400).json({ error: 'Teacher passwords must be at least 12 characters long.' });
  }

  const providedCode = Buffer.from(String(inviteCode || ''));
  const configuredCode = Buffer.from(expectedCode);
  if (providedCode.length !== configuredCode.length || !crypto.timingSafeEqual(providedCode, configuredCode)) {
    return res.status(403).json({ error: 'The teacher invitation code is invalid.' });
  }

  const teachers = readJson(teacherAccountsFile, []);
  if (teachers.some((item) => item.email === cleanEmail)) {
    return res.status(409).json({ error: 'A teacher account with this email already exists.' });
  }

  const teacher = {
    id: crypto.randomUUID(),
    email: cleanEmail,
    fullName: cleanName,
    passwordHash: await hashStudentPassword(password),
    approved: true,
    createdAt: new Date().toISOString()
  };
  teachers.push(teacher);
  writeJson(teacherAccountsFile, teachers);
  createTeacherSession(teacher.id, res);
  res.status(201).json({ teacher: publicTeacher(teacher) });
}));

app.post('/api/teacher/login', asyncRoute(async (req, res) => {
  const email = String((req.body || {}).email || '').trim().toLowerCase();
  const password = (req.body || {}).password;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || typeof password !== 'string') {
    return res.status(400).json({ error: 'A valid email and password are required.' });
  }

  const teachers = readJson(teacherAccountsFile, []);
  const teacher = teachers.find((item) => item.email === email && item.approved === true);
  const passwordCheck = teacher
    ? await verifyStudentPassword(password, teacher.passwordHash)
    : { valid: false, needsUpgrade: false };
  if (!teacher || !passwordCheck.valid) {
    return res.status(401).json({ error: 'Invalid teacher email or password, or this account is not approved.' });
  }

  if (passwordCheck.needsUpgrade) {
    teacher.passwordHash = await hashStudentPassword(password);
    writeJson(teacherAccountsFile, teachers);
  }
  createTeacherSession(teacher.id, res);
  res.json({ teacher: publicTeacher(teacher) });
}));

app.get('/api/teacher/session', requireTeacherSession, (req, res) => {
  res.json({ teacher: publicTeacher(req.teacher) });
});

app.post('/api/teacher/logout', (req, res) => {
  const token = getTeacherSessionToken(req);
  if (token) {
    const tokenHash = hashInviteToken(token);
    const sessions = readJson(teacherSessionsFile, []);
    writeJson(
      teacherSessionsFile,
      sessions.filter((session) => session.tokenHash !== tokenHash)
    );
  }
  clearTeacherSessionCookie(res);
  res.status(204).end();
});

// ---------- Class Rep PDF Upload ----------
function safeUploadName(filename) {
  return path
    .basename(String(filename).replace(/\\/g, '/'))
    .replace(/[^A-Za-z0-9._-]/g, '_');
}

const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, uploadsDir),
  filename: (_, file, cb) => {
    const safeName = safeUploadName(file.originalname);
    cb(null, `${Date.now()}-${safeName}`);
  }
});

const upload = multer({
  storage: r2Configured ? multer.memoryStorage() : storage,
  fileFilter: (_, file, cb) => {
    const isPdf = file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname);
    cb(isPdf ? null : new Error('Only PDF files are allowed.'), isPdf);
  },
  limits: { fileSize: 20 * 1024 * 1024 } // 20MB max
});

const teacherPdfStorage = r2Configured
  ? multer.memoryStorage()
  : multer.diskStorage({
      destination: (_, __, cb) => cb(null, teacherFilesDir),
      filename: (_, file, cb) => {
        cb(null, `${Date.now()}-${crypto.randomUUID()}-${safeUploadName(file.originalname)}`);
      }
    });
const teacherPdfUpload = multer({
  storage: teacherPdfStorage,
  fileFilter: (_, file, cb) => {
    const isPdf = file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname);
    cb(isPdf ? null : new Error('Only PDF files are allowed.'), isPdf);
  },
  limits: { fileSize: 20 * 1024 * 1024 }
});

function receiveTeacherPdf(req, res, next) {
  teacherPdfUpload.single('pdfFile')(req, res, (error) => {
    if (!error) return next();
    const status = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({ error: error.message || 'Could not receive the PDF file.' });
  });
}

function readTeacherPortal() {
  return readJson(teacherPortalFile, {
    materials: [],
    assignments: [],
    tests: [],
    attempts: [],
    submissions: []
  });
}

function writeTeacherPortal(data) {
  writeJson(teacherPortalFile, data);
}

function removeTeacherTempFile(file) {
  if (!file || !file.path) return;
  fs.unlink(file.path, (error) => {
    if (error && error.code !== 'ENOENT') {
      console.error('Could not remove temporary teacher PDF:', error.message);
    }
  });
}

async function storeTeacherPdf(file, recordId) {
  const r2Client = getR2Client();
  if (!r2Client) {
    return { fileName: file.filename, storageProvider: 'local' };
  }

  const fileName = `teacher-files/${recordId}/${safeUploadName(file.originalname)}`;
  try {
    await r2Client.send(new PutObjectCommand({
      Bucket: getR2BucketName(),
      Key: fileName,
      Body: file.buffer,
      ContentLength: file.size,
      ContentType: 'application/pdf'
    }));
  } catch (error) {
    console.error('Cloudflare R2 teacher PDF upload failed:', error.message);
    removeTeacherTempFile(file);
    return null;
  }

  return { fileName, storageProvider: 'r2' };
}

function publicTeacherMaterial(material, role = 'student') {
  return {
    id: material.id,
    title: material.title,
    courseCode: material.courseCode,
    sizeBytes: material.sizeBytes,
    uploadedAt: material.uploadedAt,
    fileUrl: role === 'teacher'
      ? `/api/teacher/course-materials/${material.id}/file`
      : `/api/student/course-materials/${material.id}/file`
  };
}

function publicAssignment(assignment) {
  return {
    id: assignment.id,
    title: assignment.title,
    courseCode: assignment.courseCode,
    instructions: assignment.instructions,
    deadline: assignment.deadline,
    maxMarks: assignment.maxMarks,
    createdAt: assignment.createdAt
  };
}

function publicTest(test) {
  return {
    id: test.id,
    title: test.title,
    courseCode: test.courseCode,
    durationMinutes: test.durationMinutes,
    questionCount: test.questions.length,
    createdAt: test.createdAt
  };
}

function publicTestQuestions(test) {
  return {
    ...publicTest(test),
    questions: test.questions.map(({ prompt, options }) => ({ prompt, options }))
  };
}

function publicSubmission(submission, assignment, student) {
  return {
    id: submission.id,
    assignmentId: assignment.id,
    assignmentTitle: assignment.title,
    courseCode: assignment.courseCode,
    maxMarks: assignment.maxMarks,
    studentFullName: student.fullName,
    studentRegNumber: student.regNumber,
    submittedAt: submission.submittedAt,
    late: submission.late,
    grade: submission.grade,
    feedback: submission.feedback,
    gradedAt: submission.gradedAt,
    fileUrl: `/api/teacher/submissions/${submission.id}/file`
  };
}

async function streamTeacherPdf(fileRecord, res) {
  const downloadName = safeUploadName(path.basename(fileRecord.fileName));
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${downloadName}"`,
    'X-Content-Type-Options': 'nosniff'
  });

  if (fileRecord.storageProvider === 'local') {
    const filePath = path.join(teacherFilesDir, path.basename(fileRecord.fileName));
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'PDF file is no longer available.' });
    }
    return fs.createReadStream(filePath)
      .on('error', (error) => {
        console.error('Teacher PDF stream failed:', error.message);
        if (!res.headersSent) res.status(500).json({ error: 'Could not read the PDF file.' });
        else res.destroy(error);
      })
      .pipe(res);
  }

  const r2Client = getR2Client();
  if (!r2Client) {
    return res.status(503).json({ error: 'Cloudflare R2 is not configured on this server.' });
  }

  let object;
  try {
    object = await r2Client.send(new GetObjectCommand({
      Bucket: getR2BucketName(),
      Key: fileRecord.fileName
    }));
  } catch (error) {
    console.error('Cloudflare R2 teacher PDF retrieval failed:', error.message);
    return res.status(502).json({ error: 'Could not retrieve the PDF from Cloudflare R2.' });
  }
  if (!object.Body || typeof object.Body.pipe !== 'function') {
    return res.status(502).json({ error: 'Cloudflare R2 returned an unreadable PDF stream.' });
  }
  if (Number.isFinite(object.ContentLength)) {
    res.set('Content-Length', String(object.ContentLength));
  }
  object.Body.on('error', (error) => {
    console.error('Cloudflare R2 teacher PDF stream failed:', error.message);
    if (!res.headersSent) res.status(502).json({ error: 'Could not stream the PDF from Cloudflare R2.' });
    else res.destroy(error);
  });
  return object.Body.pipe(res);
}

app.post('/api/rep/upload', requireRepSession, upload.single('pdfFile'), asyncRoute(async (req, res) => {
  const { courseCode, title } = req.body || {};
  const materialType = String((req.body || {}).materialType || 'Other').trim();

  if (!req.file) {
    return res.status(400).json({ error: 'Please attach a PDF file.' });
  }

  if (!courseCode) {
    if (req.file.path) fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: 'Course is required.' });
  }

  if (!MATERIAL_TYPES.has(materialType)) {
    if (req.file.path) fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: 'Please select a valid material type.' });
  }

  const recordId = crypto.randomUUID();
  const r2Client = getR2Client();
  const fileName = r2Client
    ? `materials/${recordId}/${safeUploadName(req.file.originalname)}`
    : req.file.filename;
  if (r2Client) {
    try {
      await r2Client.send(new PutObjectCommand({
        Bucket: getR2BucketName(),
        Key: fileName,
        Body: req.file.buffer,
        ContentLength: req.file.size,
        ContentType: 'application/pdf'
      }));
    } catch (error) {
      console.error('Cloudflare R2 PDF upload failed:', error.message);
      return res.status(502).json({ error: 'Could not store the PDF in Cloudflare R2.' });
    }
  }

  const materials = readJson(materialsFile, []);
  const record = {
    id: recordId,
    title: String(title || req.file.originalname).trim(),
    fileName,
    fileUrl: r2Client ? `/api/materials/${recordId}/file` : `/uploads/${fileName}`,
    storageProvider: r2Client ? 'r2' : 'local',
    repRegNumber: req.rep.regNumber,
    uploadedBy: req.rep.name,
    department: req.rep.department,
    level: req.rep.level,
    courseCode: String(courseCode).trim(),
    materialType,
    sizeBytes: req.file.size,
    uploadedAt: new Date().toISOString()
  };

  materials.push(record);
  writeJson(materialsFile, materials);

  res.status(201).json({ success: true, material: record });
}));

app.head('/api/materials/:materialId/file', asyncRoute(async (req, res) => {
 const material = readJson(materialsFile, []).find(
   (item) => item.id === req.params.materialId && item.storageProvider === 'r2'
 );
 if (!material) {
   return res.status(404).end();
 }

 const r2Client = getR2Client();
 if (!r2Client) {
   return res.status(503).end();
 }

 let metadata;
 try {
   metadata = await r2Client.send(new HeadObjectCommand({
     Bucket: getR2BucketName(),
     Key: material.fileName
   }));
 } catch (error) {
   console.error('Cloudflare R2 PDF metadata retrieval failed:', error.message);
   return res.status(502).end();
 }

 if (!Number.isFinite(metadata.ContentLength)) {
   return res.status(502).end();
 }
 res.set({
   'Content-Type': 'application/pdf',
   'Content-Length': String(metadata.ContentLength),
   'X-Content-Type-Options': 'nosniff'
 });
 return res.status(200).end();
}));

app.get('/api/materials/:materialId/file', asyncRoute(async (req, res) => {
  const material = readJson(materialsFile, []).find(
    (item) => item.id === req.params.materialId && item.storageProvider === 'r2'
  );
  if (!material) {
    return res.status(404).json({ error: 'PDF not found.' });
  }

  const r2Client = getR2Client();
  if (!r2Client) {
    return res.status(503).json({ error: 'Cloudflare R2 is not configured on this server.' });
  }

  let object;
  try {
    object = await r2Client.send(new GetObjectCommand({
      Bucket: getR2BucketName(),
      Key: material.fileName
    }));
  } catch (error) {
    console.error('Cloudflare R2 PDF retrieval failed:', error.message);
    return res.status(502).json({ error: 'Could not retrieve the PDF from Cloudflare R2.' });
  }

  if (!object.Body || typeof object.Body.pipe !== 'function') {
    return res.status(502).json({ error: 'Cloudflare R2 returned an unreadable PDF stream.' });
  }

  const downloadName = safeUploadName(path.basename(material.fileName));
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${req.query.download === '1' ? 'attachment' : 'inline'}; filename="${downloadName}"`,
    ...(Number.isFinite(object.ContentLength) ? { 'Content-Length': String(object.ContentLength) } : {}),
    'X-Content-Type-Options': 'nosniff'
  });
  object.Body.on('error', (error) => {
    console.error('Cloudflare R2 PDF stream failed:', error.message);
    if (!res.headersSent) {
      res.status(502).json({ error: 'Could not stream the PDF from Cloudflare R2.' });
    } else {
      res.destroy(error);
    }
  });
  object.Body.pipe(res);
}));

app.get('/api/materials', (req, res) => {
  const { department, level, course } = req.query;
  const materials = readJson(materialsFile, []);

  const filtered = materials.filter((m) => {
    if (department && m.department.toLowerCase() !== String(department).toLowerCase()) return false;
    if (level && !String(m.level).includes(String(level).replace(/\D/g, ''))) return false;
    if (course && !m.courseCode.toLowerCase().includes(String(course).toLowerCase())) return false;
    return true;
  });

  res.json({ materials: filtered });
});

app.post('/api/teacher/materials', requireTeacherSession, receiveTeacherPdf, asyncRoute(async (req, res) => {
  const title = String((req.body || {}).title || '').trim();
  const courseCode = String((req.body || {}).courseCode || '').trim();
  if (!req.file || !title || !courseCode) {
    removeTeacherTempFile(req.file);
    return res.status(400).json({ error: 'Course, title, and a PDF file are required.' });
  }
  if (title.length > 160 || courseCode.length > 80) {
    removeTeacherTempFile(req.file);
    return res.status(400).json({ error: 'Course and title are too long.' });
  }

  const id = crypto.randomUUID();
  const storedFile = await storeTeacherPdf(req.file, id);
  if (!storedFile) {
    return res.status(502).json({ error: 'Could not store the course PDF in Cloudflare R2.' });
  }
  const portal = readTeacherPortal();
  const material = {
    id,
    teacherId: req.teacher.id,
    title,
    courseCode,
    ...storedFile,
    sizeBytes: req.file.size,
    uploadedAt: new Date().toISOString()
  };
  portal.materials.push(material);
  writeTeacherPortal(portal);
  res.status(201).json({ material: publicTeacherMaterial(material, 'teacher') });
}));

app.post('/api/teacher/assignments', requireTeacherSession, (req, res) => {
  const { title, courseCode, instructions, deadline, maxMarks } = req.body || {};
  const cleanTitle = String(title || '').trim();
  const cleanCourseCode = String(courseCode || '').trim();
  const deadlineTime = Date.parse(deadline);
  const marks = maxMarks === undefined || maxMarks === '' ? 100 : Number(maxMarks);
  if (!cleanTitle || !cleanCourseCode || !Number.isFinite(deadlineTime)) {
    return res.status(400).json({ error: 'Assignment title, course, and a valid deadline are required.' });
  }
  if (!Number.isFinite(marks) || marks <= 0 || marks > 10000) {
    return res.status(400).json({ error: 'Maximum marks must be greater than 0 and no more than 10000.' });
  }
  if (cleanTitle.length > 160 || cleanCourseCode.length > 80 || String(instructions || '').length > 5000) {
    return res.status(400).json({ error: 'Assignment details exceed the allowed length.' });
  }

  const portal = readTeacherPortal();
  const assignment = {
    id: crypto.randomUUID(),
    teacherId: req.teacher.id,
    title: cleanTitle,
    courseCode: cleanCourseCode,
    instructions: String(instructions || '').trim(),
    deadline: new Date(deadlineTime).toISOString(),
    maxMarks: marks,
    createdAt: new Date().toISOString()
  };
  portal.assignments.push(assignment);
  writeTeacherPortal(portal);
  res.status(201).json({ assignment: publicAssignment(assignment) });
});

app.post('/api/teacher/tests', requireTeacherSession, (req, res) => {
  const { title, courseCode, durationMinutes, questions } = req.body || {};
  const cleanTitle = String(title || '').trim();
  const cleanCourseCode = String(courseCode || '').trim();
  const duration = Number(durationMinutes);
  if (!cleanTitle || !cleanCourseCode || !Number.isInteger(duration) || duration < 1 || duration > 240) {
    return res.status(400).json({ error: 'Test title, course, and a duration between 1 and 240 minutes are required.' });
  }
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 100) {
    return res.status(400).json({ error: 'Add between 1 and 100 multiple-choice questions.' });
  }

  const normalizedQuestions = [];
  for (const [index, question] of questions.entries()) {
    const prompt = String(question && question.prompt || '').trim();
    const options = Array.isArray(question && question.options)
      ? question.options.map((option) => String(option || '').trim())
      : [];
    const correctIndex = Number(question && question.correctIndex);
    if (
      !prompt ||
      prompt.length > 1000 ||
      options.length !== 4 ||
      options.some((option) => !option || option.length > 500) ||
      !Number.isInteger(correctIndex) ||
      correctIndex < 0 ||
      correctIndex > 3
    ) {
      return res.status(400).json({ error: `Question ${index + 1} needs a prompt, four answer choices, and one correct answer.` });
    }
    normalizedQuestions.push({ prompt, options, correctIndex });
  }
  if (cleanTitle.length > 160 || cleanCourseCode.length > 80) {
    return res.status(400).json({ error: 'Test title or course code is too long.' });
  }

  const portal = readTeacherPortal();
  const test = {
    id: crypto.randomUUID(),
    teacherId: req.teacher.id,
    title: cleanTitle,
    courseCode: cleanCourseCode,
    durationMinutes: duration,
    questions: normalizedQuestions,
    createdAt: new Date().toISOString()
  };
  portal.tests.push(test);
  writeTeacherPortal(portal);
  res.status(201).json({ test: publicTest(test) });
});

app.get('/api/teacher/dashboard', requireTeacherSession, (req, res) => {
  const portal = readTeacherPortal();
  const assignments = portal.assignments.filter((item) => item.teacherId === req.teacher.id);
  const tests = portal.tests.filter((item) => item.teacherId === req.teacher.id);
  const students = readJson(usersFile, []);
  const submissions = portal.submissions
    .map((submission) => {
      const assignment = assignments.find((item) => item.id === submission.assignmentId);
      const student = students.find((item) => item.id === submission.studentId);
      return assignment && student ? publicSubmission(submission, assignment, student) : null;
    })
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt));
  const testIds = new Set(tests.map((item) => item.id));
  const testAttempts = portal.attempts
    .filter((attempt) => testIds.has(attempt.testId))
    .map((attempt) => {
      const test = tests.find((item) => item.id === attempt.testId);
      const student = students.find((item) => item.id === attempt.studentId);
      if (!test || !student) return null;
      return {
        id: attempt.id,
        testId: test.id,
        testTitle: test.title,
        courseCode: test.courseCode,
        studentFullName: student.fullName,
        studentRegNumber: student.regNumber,
        status: attempt.status,
        score: attempt.score ?? null,
        questionCount: attempt.questionCount ?? test.questions.length,
        startedAt: attempt.startedAt,
        submittedAt: attempt.submittedAt || null
      };
    })
    .filter(Boolean)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));

  res.json({
    materials: portal.materials
      .filter((item) => item.teacherId === req.teacher.id)
      .map((item) => publicTeacherMaterial(item, 'teacher')),
    assignments: assignments.map((assignment) => ({
      ...publicAssignment(assignment),
      submissionCount: submissions.filter((submission) => submission.assignmentId === assignment.id).length
    })),
    tests: tests.map(publicTest),
    submissions,
    testAttempts
  });
});

app.get('/api/student/work', requireStudentSession, (req, res) => {
  const portal = readTeacherPortal();
  const attempts = portal.attempts
    .filter((attempt) => attempt.studentId === req.student.id)
    .map(({ id, testId, status, score, questionCount, startedAt, expiresAt, submittedAt }) => ({
      id,
      testId,
      status,
      score,
      questionCount,
      startedAt,
      expiresAt,
      submittedAt
    }));
  const submissions = portal.submissions
    .filter((submission) => submission.studentId === req.student.id)
    .map((submission) => ({
      id: submission.id,
      assignmentId: submission.assignmentId,
      submittedAt: submission.submittedAt,
      late: submission.late,
      grade: submission.grade,
      feedback: submission.feedback,
      gradedAt: submission.gradedAt
    }));
  res.json({
    materials: portal.materials.map((item) => publicTeacherMaterial(item, 'student')),
    assignments: portal.assignments.map(publicAssignment),
    tests: portal.tests.map(publicTest),
    attempts,
    submissions
  });
});

app.post('/api/student/assignments/:assignmentId/submissions', requireStudentSession, receiveTeacherPdf, asyncRoute(async (req, res) => {
  const portal = readTeacherPortal();
  const assignment = portal.assignments.find((item) => item.id === req.params.assignmentId);
  if (!assignment) {
    removeTeacherTempFile(req.file);
    return res.status(404).json({ error: 'Assignment not found.' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Attach a PDF file to submit this assignment.' });
  }
  if (portal.submissions.some((item) => item.assignmentId === assignment.id && item.studentId === req.student.id)) {
    removeTeacherTempFile(req.file);
    return res.status(409).json({ error: 'You have already submitted this assignment.' });
  }

  const id = crypto.randomUUID();
  const storedFile = await storeTeacherPdf(req.file, id);
  if (!storedFile) {
    return res.status(502).json({ error: 'Could not store your submission in Cloudflare R2.' });
  }
  const submittedAt = new Date();
  const submission = {
    id,
    assignmentId: assignment.id,
    studentId: req.student.id,
    ...storedFile,
    originalName: safeUploadName(req.file.originalname),
    sizeBytes: req.file.size,
    submittedAt: submittedAt.toISOString(),
    late: submittedAt.getTime() > Date.parse(assignment.deadline),
    grade: null,
    feedback: '',
    gradedAt: null
  };
  portal.submissions.push(submission);
  writeTeacherPortal(portal);
  res.status(201).json({
    submission: {
      id: submission.id,
      assignmentId: submission.assignmentId,
      submittedAt: submission.submittedAt,
      late: submission.late,
      grade: submission.grade,
      feedback: submission.feedback,
      gradedAt: submission.gradedAt
    }
  });
}));

app.post('/api/student/tests/:testId/start', requireStudentSession, (req, res) => {
  const portal = readTeacherPortal();
  const test = portal.tests.find((item) => item.id === req.params.testId);
  if (!test) return res.status(404).json({ error: 'Test not found.' });

  let attempt = portal.attempts.find(
    (item) => item.testId === test.id && item.studentId === req.student.id
  );
  if (attempt) {
    if (attempt.status !== 'in-progress') {
      return res.status(409).json({ error: 'You have already completed this test.' });
    }
    if (Date.parse(attempt.expiresAt) <= Date.now()) {
      attempt.status = 'timed-out';
      attempt.score = 0;
      attempt.questionCount = test.questions.length;
      attempt.submittedAt = new Date().toISOString();
      writeTeacherPortal(portal);
      return res.status(410).json({ error: 'Your test time has expired.' });
    }
  } else {
    const startedAt = new Date();
    attempt = {
      id: crypto.randomUUID(),
      testId: test.id,
      studentId: req.student.id,
      status: 'in-progress',
      startedAt: startedAt.toISOString(),
      expiresAt: new Date(startedAt.getTime() + test.durationMinutes * 60 * 1000).toISOString()
    };
    portal.attempts.push(attempt);
    writeTeacherPortal(portal);
  }

  res.json({
    attempt: {
      id: attempt.id,
      startedAt: attempt.startedAt,
      expiresAt: attempt.expiresAt
    },
    test: publicTestQuestions(test)
  });
});

app.post('/api/student/tests/:testId/submit', requireStudentSession, (req, res) => {
  const portal = readTeacherPortal();
  const test = portal.tests.find((item) => item.id === req.params.testId);
  const attempt = portal.attempts.find(
    (item) => item.testId === req.params.testId && item.studentId === req.student.id
  );
  if (!test || !attempt) return res.status(404).json({ error: 'Test attempt not found.' });
  if (attempt.status !== 'in-progress') {
    return res.status(409).json({ error: 'This test attempt has already ended.' });
  }
  if (Date.parse(attempt.expiresAt) <= Date.now()) {
    attempt.status = 'timed-out';
    attempt.score = 0;
    attempt.questionCount = test.questions.length;
    attempt.submittedAt = new Date().toISOString();
    writeTeacherPortal(portal);
    return res.status(410).json({ error: 'Your test time has expired. No answers were accepted.' });
  }

  const answers = (req.body || {}).answers;
  if (
    !Array.isArray(answers) ||
    answers.length !== test.questions.length ||
    answers.some((answer, index) =>
      answer !== null &&
      (!Number.isInteger(answer) || answer < 0 || answer >= test.questions[index].options.length)
    )
  ) {
    return res.status(400).json({ error: 'Submit one valid answer or a blank answer for each question.' });
  }
  const score = test.questions.reduce(
    (total, question, index) => total + (answers[index] === question.correctIndex ? 1 : 0),
    0
  );
  attempt.answers = answers;
  attempt.score = score;
  attempt.questionCount = test.questions.length;
  attempt.status = 'submitted';
  attempt.submittedAt = new Date().toISOString();
  writeTeacherPortal(portal);
  res.json({
    attempt: {
      id: attempt.id,
      status: attempt.status,
      score,
      questionCount: test.questions.length,
      submittedAt: attempt.submittedAt
    }
  });
});

app.post('/api/teacher/submissions/:submissionId/grade', requireTeacherSession, (req, res) => {
  const portal = readTeacherPortal();
  const submission = portal.submissions.find((item) => item.id === req.params.submissionId);
  const assignment = submission && portal.assignments.find(
    (item) => item.id === submission.assignmentId && item.teacherId === req.teacher.id
  );
  if (!submission || !assignment) return res.status(404).json({ error: 'Submission not found.' });

  const grade = Number((req.body || {}).grade);
  const feedback = String((req.body || {}).feedback || '').trim();
  if (!Number.isFinite(grade) || grade < 0 || grade > assignment.maxMarks) {
    return res.status(400).json({ error: `Enter a mark from 0 to ${assignment.maxMarks}.` });
  }
  if (feedback.length > 5000) {
    return res.status(400).json({ error: 'Feedback must be 5000 characters or fewer.' });
  }
  submission.grade = grade;
  submission.feedback = feedback;
  submission.gradedAt = new Date().toISOString();
  writeTeacherPortal(portal);
  res.json({ success: true, submissionId: submission.id, grade, feedback, gradedAt: submission.gradedAt });
});

function csvCell(value) {
  let text = String(value ?? '');
  if (/^\s*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

app.get('/api/teacher/assignments/:assignmentId/grades.csv', requireTeacherSession, (req, res) => {
  const portal = readTeacherPortal();
  const assignment = portal.assignments.find(
    (item) => item.id === req.params.assignmentId && item.teacherId === req.teacher.id
  );
  if (!assignment) return res.status(404).json({ error: 'Assignment not found.' });
  const students = readJson(usersFile, []);
  const rows = [
    ['Student', 'Registration Number', 'Course', 'Assignment', 'Submitted At', 'Late', 'Mark', 'Maximum Mark', 'Feedback']
  ];
  for (const submission of portal.submissions.filter((item) => item.assignmentId === assignment.id)) {
    const student = students.find((item) => item.id === submission.studentId);
    if (!student) continue;
    rows.push([
      student.fullName,
      student.regNumber,
      assignment.courseCode,
      assignment.title,
      submission.submittedAt,
      submission.late ? 'Yes' : 'No',
      submission.grade ?? '',
      assignment.maxMarks,
      submission.feedback
    ]);
  }
  const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="grades-${assignment.id}.csv"`,
    'X-Content-Type-Options': 'nosniff'
  });
  res.send(csv);
});

app.get('/api/student/course-materials/:materialId/file', requireStudentSession, asyncRoute(async (req, res) => {
  const material = readTeacherPortal().materials.find((item) => item.id === req.params.materialId);
  if (!material) return res.status(404).json({ error: 'Course PDF not found.' });
  return streamTeacherPdf(material, res);
}));

app.get('/api/teacher/course-materials/:materialId/file', requireTeacherSession, asyncRoute(async (req, res) => {
  const material = readTeacherPortal().materials.find(
    (item) => item.id === req.params.materialId && item.teacherId === req.teacher.id
  );
  if (!material) return res.status(404).json({ error: 'Course PDF not found.' });
  return streamTeacherPdf(material, res);
}));

app.get('/api/student/submissions/:submissionId/file', requireStudentSession, asyncRoute(async (req, res) => {
  const submission = readTeacherPortal().submissions.find(
    (item) => item.id === req.params.submissionId && item.studentId === req.student.id
  );
  if (!submission) return res.status(404).json({ error: 'Submission PDF not found.' });
  return streamTeacherPdf(submission, res);
}));

app.get('/api/teacher/submissions/:submissionId/file', requireTeacherSession, asyncRoute(async (req, res) => {
  const portal = readTeacherPortal();
  const submission = portal.submissions.find((item) => item.id === req.params.submissionId);
  const assignment = submission && portal.assignments.find(
    (item) => item.id === submission.assignmentId && item.teacherId === req.teacher.id
  );
  if (!submission || !assignment) return res.status(404).json({ error: 'Submission PDF not found.' });
  return streamTeacherPdf(submission, res);
}));

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Al-Qalam Material Hub v2 running at http://localhost:${PORT}`);
  });
}

module.exports = app;const API_BASE = "http://127.0.0.1:8000";

async function createAccount({ name, email, password, role = "student", courseOrLevel = "" }) {
  const res = await fetch(`${API_BASE}/api/auth/register`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      name,
      email,
      password,
      role,
      course_or_level: courseOrLevel,
    }),
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.detail || "Could not create account");
  }
  return data;
}
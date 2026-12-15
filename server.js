require('dotenv').config();
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { promisify } = require('util');
const cors = require('cors');
const nodemailer = require('nodemailer');
const { GetObjectCommand, PutObjectCommand, S3Client } = require('@aws-sdk/client-s3');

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
const REP_INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const REP_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STUDENT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;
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

[publicDir, uploadsDir, dataDir].forEach((dir) => fs.mkdirSync(dir, { recursive: true }));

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
  const transport = getInviteMailTransport();
  const from = process.env.GMAIL_USER;
  return baseUrl && transport && from ? { baseUrl, transport, from } : null;
}

async function sendRepInviteEmail(invite, token, { baseUrl, transport, from }) {
  const inviteUrl = new URL('/rep-invite.html', baseUrl);
  inviteUrl.hash = `token=${token}`;
  const personalMessage = String(invite.message || '').trim();
  const textMessage = personalMessage ? `${personalMessage}\n\n` : '';
  const htmlMessage = personalMessage
    ? `<p>${escapeHtml(personalMessage).replace(/\r?\n/g, '<br>')}</p>`
    : '';
  await transport.sendMail({
    from,
    to: invite.email,
    subject: 'Your Al-Qalam class-rep invitation',
    text: `Hello ${invite.name},\n\n${textMessage}You have been invited to upload course materials as the class rep for ${invite.department}, ${invite.level}.\n\nAccept your invitation and set your password within 24 hours:\n${inviteUrl.href}\n\nIf you were not expecting this invitation, you can ignore this email.`,
    html: `<p>Hello ${escapeHtml(invite.name)},</p>${htmlMessage}<p>You have been invited to upload course materials as the class rep for ${escapeHtml(invite.department)}, ${escapeHtml(invite.level)}.</p><p><a href="${inviteUrl.href}">Accept your class-rep invitation</a>. This link expires in 24 hours.</p><p>If you were not expecting this invitation, you can ignore this email.</p>`
  });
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
      error: 'Email invitations are not configured. Set APP_BASE_URL, GMAIL_USER, and GMAIL_APP_PASSWORD in .env.'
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
    return res.status(502).json({ error: 'Could not send the invitation email. Check the Gmail SMTP settings.' });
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
      error: 'Email invitations are not configured. Set APP_BASE_URL, GMAIL_USER, and GMAIL_APP_PASSWORD in .env.'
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
    return res.status(502).json({ error: 'Could not resend the invitation email. Check the Gmail SMTP settings.' });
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

app.post('/api/rep/upload', requireRepSession, upload.single('pdfFile'), asyncRoute(async (req, res) => {
  const { courseCode, title } = req.body || {};

  if (!req.file) {
    return res.status(400).json({ error: 'Please attach a PDF file.' });
  }

  if (!courseCode) {
    if (req.file.path) fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: 'Course is required.' });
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
    uploadedAt: new Date().toISOString()
  };

  materials.push(record);
  writeJson(materialsFile, materials);

  res.status(201).json({ success: true, material: record });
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
    'Content-Disposition': `inline; filename="${downloadName}"`,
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
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('admins can email, resend, revoke, and activate teacher invitations', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aukmaterialhub-teacher-invites-'));
  const environmentKeys = [
    'DATA_DIR',
    'ADMIN_EMAIL',
    'ADMIN_PASSWORD_HASH',
    'APP_BASE_URL',
    'GMAIL_USER',
    'GMAIL_APP_PASSWORD',
    'EMAIL_PROVIDER',
    'RESEND_API_KEY',
    'EMAIL_FROM',
    'TWILIO_ACCOUNT_SID',
    'TWILIO_AUTH_TOKEN',
    'TWILIO_FROM_NUMBER'
  ];
  const originalEnvironment = Object.fromEntries(
    environmentKeys.map((key) => [key, process.env[key]])
  );
  const adminPassword = 'test-admin-password';
  const adminSalt = 'b'.repeat(32);
  process.env.DATA_DIR = dataDir;
  process.env.ADMIN_EMAIL = 'admin@example.com';
  process.env.ADMIN_PASSWORD_HASH =
    `${adminSalt}:${crypto.scryptSync(adminPassword, adminSalt, 64).toString('hex')}`;
  process.env.APP_BASE_URL = 'https://hub.example.com';
  process.env.GMAIL_USER = 'admin@example.com';
  process.env.GMAIL_APP_PASSWORD = 'test-app-password';
  process.env.EMAIL_PROVIDER = 'gmail';
  process.env.TWILIO_ACCOUNT_SID = 'test-account-sid';
  process.env.TWILIO_AUTH_TOKEN = 'test-auth-token';
  process.env.TWILIO_FROM_NUMBER = '+12345678901';

  const app = require('../server');
  const sentMessages = [];
  const sentSms = [];
  const resendRequests = [];
  let failSms = false;
  app.locals.repInviteMailTransport = {
    sendMail: async (message) => {
      sentMessages.push(message);
      return { messageId: `test-message-${sentMessages.length}` };
    }
  };
  app.locals.teacherInviteSmsSender = async (invite, token) => {
    sentSms.push({ invite, token });
    if (failSms) throw new Error('Simulated SMS failure.');
  };
  const originalResendEmailFetch = app.locals.resendEmailFetch;
  app.locals.resendEmailFetch = async (url, options) => {
    resendRequests.push({ url, options });
    return { ok: true, status: 200 };
  };
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const adminPage = await fetch(`${origin}/admin.html`);
    assert.equal(adminPage.status, 200);
    const adminHtml = await adminPage.text();
    assert.match(adminHtml, /Teacher invitations/);
    assert.doesNotMatch(adminHtml, /teacherInvitePhone|Mobile number/);
    const adminScript = await fetch(`${origin}/admin.js`);
    assert.match(await adminScript.text(), /api\/admin\/teacher-invites/);
    const teacherPage = await fetch(`${origin}/teacher.html`);
    assert.match(await teacherPage.text(), /Accept teacher invitation/);
    const teacherScript = await fetch(`${origin}/teacher.js`);
    assert.match(await teacherScript.text(), /api\/teacher\/invites\/accept/);

    const unauthenticatedInvite = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'lecturer@example.com', name: 'Test Lecturer' })
    });
    assert.equal(unauthenticatedInvite.status, 401);

    const adminLogin = await fetch(`${origin}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: adminPassword })
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const invalidPhone = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        email: 'lecturer@example.com',
        name: 'Test Lecturer',
        phone: '08012345678'
      })
    });
    assert.equal(invalidPhone.status, 400);

    const message = 'Welcome to teach with us.\nPlease contact the office.';
    const invitationResponse = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        email: 'Lecturer@Example.com',
        name: 'Test Lecturer',
        phone: '+234 801-234-5678',
        message
      })
    });
    assert.equal(invitationResponse.status, 201);
    assert.deepEqual((await invitationResponse.json()).delivery, {
      email: true,
      smsRequested: true,
      sms: true
    });
    assert.equal(sentMessages[0].to, 'lecturer@example.com');
    assert.match(sentMessages[0].subject, /invitation alert/i);
    assert.match(sentMessages[0].text, /TEACHER INVITATION ALERT/);
    assert.equal(sentSms[0].invite.phone, '+2348012345678');
    assert.ok(sentMessages[0].text.includes(message));
    assert.match(sentMessages[0].text, /https:\/\/hub\.example\.com\/teacher\.html#token=/);
    assert.ok(sentMessages[0].html.includes('Welcome to teach with us.<br>Please contact the office.'));
    assert.ok(sentMessages[0].html.includes('You have been invited'));
    assert.ok(sentMessages[0].html.includes('>Accept invitation</a>'));
    assert.equal(sentMessages[0].html.includes('<script>'), false);
    assert.equal(sentSms[0].invite.email, 'lecturer@example.com');

    const initialToken = sentMessages[0].text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(initialToken);
    assert.equal(sentSms[0].token, initialToken);
    const listResponse = await fetch(`${origin}/api/admin/teacher-invites`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(listResponse.status, 200);
    const invitations = (await listResponse.json()).invitations;
    assert.equal(invitations.length, 1);
    assert.equal(invitations[0].email, 'lecturer@example.com');
    assert.equal('phone' in invitations[0], false);
    assert.equal('tokenHash' in invitations[0], false);

    const resend = await fetch(`${origin}/api/admin/teacher-invites/${invitations[0].id}/resend`, {
      method: 'POST',
      headers: { cookie: adminCookie }
    });
    assert.equal(resend.status, 200);
    assert.deepEqual((await resend.json()).delivery, {
      email: true,
      smsRequested: true,
      sms: true
    });
    const freshToken = sentMessages[1].text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(freshToken);
    assert.equal(sentSms[1].token, freshToken);
    assert.notEqual(freshToken, initialToken);

    const invalidatedToken = await fetch(`${origin}/api/teacher/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: initialToken, password: 'a-strong-teacher-password' })
    });
    assert.equal(invalidatedToken.status, 400);

    const weakPassword = await fetch(`${origin}/api/teacher/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: freshToken, password: 'short' })
    });
    assert.equal(weakPassword.status, 400);

    const accepted = await fetch(`${origin}/api/teacher/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: freshToken, password: 'a-strong-teacher-password' })
    });
    assert.equal(accepted.status, 201);
    const acceptedBody = await accepted.json();
    assert.equal(acceptedBody.teacher.email, 'lecturer@example.com');
    assert.equal(acceptedBody.teacher.role, 'teacher');
    assert.equal('passwordHash' in acceptedBody.teacher, false);
    const teacherCookie = accepted.headers.get('set-cookie').split(';')[0];

    const teacherSession = await fetch(`${origin}/api/teacher/session`, {
      headers: { cookie: teacherCookie }
    });
    assert.equal(teacherSession.status, 200);
    assert.equal((await teacherSession.json()).teacher.fullName, 'Test Lecturer');

    const reusedToken = await fetch(`${origin}/api/teacher/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: freshToken, password: 'a-strong-teacher-password' })
    });
    assert.equal(reusedToken.status, 400);

    const emptyList = await fetch(`${origin}/api/admin/teacher-invites`, {
      headers: { cookie: adminCookie }
    });
    assert.equal((await emptyList.json()).invitations.length, 0);

    const secondInvitation = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        email: 'second@example.com',
        name: 'Second Teacher'
      })
    });
    assert.equal(secondInvitation.status, 201);
    assert.deepEqual((await secondInvitation.json()).delivery, {
      email: true,
      smsRequested: false,
      sms: null
    });
    const secondInviteId = (await (await fetch(`${origin}/api/admin/teacher-invites`, {
      headers: { cookie: adminCookie }
    })).json()).invitations[0].id;
    const revoke = await fetch(`${origin}/api/admin/teacher-invites/${secondInviteId}`, {
      method: 'DELETE',
      headers: { cookie: adminCookie }
    });
    assert.equal(revoke.status, 204);

    failSms = true;
    const emailOnlyInvitation = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        email: 'email-only@example.com',
        name: 'Email Only Delivery',
        phone: '+2348012345680'
      })
    });
    assert.equal(emailOnlyInvitation.status, 201);
    assert.deepEqual((await emailOnlyInvitation.json()).delivery, {
      email: true,
      smsRequested: true,
      sms: false
    });

    delete process.env.TWILIO_ACCOUNT_SID;
    const emailWithoutSmsConfiguration = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        email: 'email-no-sms-config@example.com',
        name: 'Email Without SMS Setup',
        phone: '+2348012345681'
      })
    });
    assert.equal(emailWithoutSmsConfiguration.status, 201);
    assert.deepEqual((await emailWithoutSmsConfiguration.json()).delivery, {
      email: true,
      smsRequested: true,
      sms: null
    });

    const emailWithoutPhone = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        email: 'email-no-phone@example.com',
        name: 'Email Without Phone'
      })
    });
    assert.equal(emailWithoutPhone.status, 201);
    assert.deepEqual((await emailWithoutPhone.json()).delivery, {
      email: true,
      smsRequested: false,
      sms: null
    });

    process.env.EMAIL_PROVIDER = 'resend';
    process.env.RESEND_API_KEY = 're_test_api_key';
    process.env.EMAIL_FROM = 'Al-Qalam <invites@mail.example.com>';
    const resendInvitation = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        email: 'resend@example.com',
        name: 'Resend Teacher'
      })
    });
    assert.equal(resendInvitation.status, 201);
    assert.deepEqual((await resendInvitation.json()).delivery, {
      email: true,
      smsRequested: false,
      sms: null
    });
    assert.equal(resendRequests[0].url, 'https://api.resend.com/emails');
    assert.equal(resendRequests[0].options.headers.Authorization, 'Bearer re_test_api_key');
    const resendMessage = JSON.parse(resendRequests[0].options.body);
    assert.equal(resendMessage.from, 'Al-Qalam <invites@mail.example.com>');
    assert.equal(resendMessage.to, 'resend@example.com');
    assert.match(resendMessage.subject, /invitation alert/i);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    if (originalResendEmailFetch === undefined) delete app.locals.resendEmailFetch;
    else app.locals.resendEmailFetch = originalResendEmailFetch;
  }
});

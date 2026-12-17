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
    'UPLOAD_DIR',
    'AWS_ENDPOINT_URL',
    'AWS_BUCKET_NAME',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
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
  process.env.UPLOAD_DIR = path.join(dataDir, 'uploads');
  process.env.AWS_ENDPOINT_URL = 'https://test-account.r2.cloudflarestorage.com';
  process.env.AWS_BUCKET_NAME = 'test-material-bucket';
  process.env.AWS_ACCESS_KEY_ID = 'test-access-key';
  process.env.AWS_SECRET_ACCESS_KEY = 'test-secret-key';

  const app = require('../server');
  app.locals.r2BucketName = 'test-material-bucket';
  app.locals.r2Client = {
    send: async () => ({})
  };
  const sentMessages = [];
  let failEmail = false;
  app.locals.repInviteMailTransport = {
    sendMail: async (message) => {
      if (failEmail) {
        throw Object.assign(new Error('SMTP authentication failed.'), {
          code: 'EAUTH',
          responseCode: 535
        });
      }
      sentMessages.push(message);
      return { messageId: `test-message-${sentMessages.length}` };
    }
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

    const invalidRepAdminLogin = await fetch(`${origin}/api/rep/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: 'wrong-password' })
    });
    assert.equal(invalidRepAdminLogin.status, 401);

    const repAdminLogin = await fetch(`${origin}/api/rep/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: adminPassword })
    });
    assert.equal(repAdminLogin.status, 200);
    const repAdminCookie = repAdminLogin.headers.get('set-cookie').split(';')[0];
    const adminRep = (await repAdminLogin.json()).rep;
    assert.equal(adminRep.isAdmin, true);
    assert.equal(adminRep.regNumber, 'ADMIN');
    const repAdminSession = await fetch(`${origin}/api/rep/session`, {
      headers: { cookie: repAdminCookie }
    });
    assert.equal(repAdminSession.status, 200);
    assert.equal((await repAdminSession.json()).rep.isAdmin, true);

    const invalidTeacherAdminLogin = await fetch(`${origin}/api/teacher/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: 'wrong-password' })
    });
    assert.equal(invalidTeacherAdminLogin.status, 401);

    const teacherAdminLogin = await fetch(`${origin}/api/teacher/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: adminPassword })
    });
    assert.equal(teacherAdminLogin.status, 200);
    const teacherAdminCookie = teacherAdminLogin.headers.get('set-cookie').split(';')[0];
    const adminTeacher = (await teacherAdminLogin.json()).teacher;
    assert.equal(adminTeacher.isAdmin, true);
    assert.equal(adminTeacher.fullName, 'Administrator');
    const teacherAdminSession = await fetch(`${origin}/api/teacher/session`, {
      headers: { cookie: teacherAdminCookie }
    });
    assert.equal(teacherAdminSession.status, 200);
    assert.equal((await teacherAdminSession.json()).teacher.isAdmin, true);
    const adminDashboard = await fetch(`${origin}/api/teacher/dashboard`, {
      headers: { cookie: teacherAdminCookie }
    });
    assert.equal(adminDashboard.status, 200);

    const wrongPortalSession = await fetch(`${origin}/api/teacher/session`, {
      headers: { cookie: repAdminCookie }
    });
    assert.equal(wrongPortalSession.status, 401);
    const wrongRepPortalSession = await fetch(`${origin}/api/rep/session`, {
      headers: { cookie: teacherAdminCookie }
    });
    assert.equal(wrongRepPortalSession.status, 401);

    const adminUploadForm = new FormData();
    adminUploadForm.set('courseCode', 'ADMIN101');
    adminUploadForm.set('title', 'Admin test material');
    adminUploadForm.set('materialType', 'Lecture notes');
    adminUploadForm.set('department', 'Admin Test Department');
    adminUploadForm.set('level', '200 Level');
    adminUploadForm.set(
      'pdfFile',
      new Blob(['%PDF-1.7 test file'], { type: 'application/pdf' }),
      'admin-test.pdf'
    );
    const adminUpload = await fetch(`${origin}/api/rep/upload`, {
      method: 'POST',
      headers: { cookie: repAdminCookie },
      body: adminUploadForm
    });
    assert.equal(adminUpload.status, 201);
    const adminMaterial = (await adminUpload.json()).material;
    assert.equal(adminMaterial.department, 'Admin Test Department');
    assert.equal(adminMaterial.level, '200 Level');

    const repAdminLogout = await fetch(`${origin}/api/rep/logout`, {
      method: 'POST',
      headers: { cookie: repAdminCookie }
    });
    assert.equal(repAdminLogout.status, 204);
    const teacherSessionAfterRepLogout = await fetch(`${origin}/api/teacher/session`, {
      headers: { cookie: teacherAdminCookie }
    });
    assert.equal(teacherSessionAfterRepLogout.status, 200);
    const teacherAdminLogout = await fetch(`${origin}/api/teacher/logout`, {
      method: 'POST',
      headers: { cookie: teacherAdminCookie }
    });
    assert.equal(teacherAdminLogout.status, 204);

    const message = 'Welcome to teach with us.\nPlease contact the office.';
    const invitationResponse = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        email: 'Lecturer@Example.com',
        name: 'Test Lecturer',
        message
      })
    });
    assert.equal(invitationResponse.status, 201);
    assert.deepEqual((await invitationResponse.json()).delivery, { email: true });
    assert.equal(sentMessages[0].to, 'lecturer@example.com');
    assert.match(sentMessages[0].subject, /invitation alert/i);
    assert.match(sentMessages[0].text, /TEACHER INVITATION ALERT/);
    assert.ok(sentMessages[0].text.includes(message));
    assert.match(sentMessages[0].text, /https:\/\/hub\.example\.com\/teacher\.html#token=/);
    assert.ok(sentMessages[0].html.includes('Welcome to teach with us.<br>Please contact the office.'));
    assert.ok(sentMessages[0].html.includes('You have been invited'));
    assert.ok(sentMessages[0].html.includes('>Accept invitation</a>'));
    assert.equal(sentMessages[0].html.includes('<script>'), false);

    const initialToken = sentMessages[0].text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(initialToken);
    const listResponse = await fetch(`${origin}/api/admin/teacher-invites`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(listResponse.status, 200);
    const invitations = (await listResponse.json()).invitations;
    assert.equal(invitations.length, 1);
    assert.equal(invitations[0].email, 'lecturer@example.com');
    assert.equal('tokenHash' in invitations[0], false);

    const resend = await fetch(`${origin}/api/admin/teacher-invites/${invitations[0].id}/resend`, {
      method: 'POST',
      headers: { cookie: adminCookie }
    });
    assert.equal(resend.status, 200);
    assert.deepEqual((await resend.json()).delivery, { email: true });
    const freshToken = sentMessages[1].text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(freshToken);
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
    assert.deepEqual((await secondInvitation.json()).delivery, { email: true });
    const secondInviteId = (await (await fetch(`${origin}/api/admin/teacher-invites`, {
      headers: { cookie: adminCookie }
    })).json()).invitations[0].id;
    const revoke = await fetch(`${origin}/api/admin/teacher-invites/${secondInviteId}`, {
      method: 'DELETE',
      headers: { cookie: adminCookie }
    });
    assert.equal(revoke.status, 204);

    failEmail = true;
    const failedEmailInvitation = await fetch(`${origin}/api/admin/teacher-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: adminCookie },
      body: JSON.stringify({
        email: 'gmail-auth-failure@example.com',
        name: 'Gmail Auth Failure'
      })
    });
    assert.equal(failedEmailInvitation.status, 502);
    const emailFailure = await failedEmailInvitation.json();
    assert.match(emailFailure.error, /Gmail rejected the login/i);
    assert.match(emailFailure.error, /GMAIL_APP_PASSWORD/);
    assert.doesNotMatch(emailFailure.error, /SMS|Twilio/i);
    failEmail = false;
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(originalEnvironment)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');

test('only an invited rep can create a session or upload', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aukmaterialhub-reps-'));
  process.env.DATA_DIR = dataDir;
  process.env.ADMIN_EMAIL = 'admin@example.com';
  const adminPassword = 'test-admin-password';
  const adminSalt = 'a'.repeat(32);
  process.env.ADMIN_PASSWORD_HASH =
    `${adminSalt}:${crypto.scryptSync(adminPassword, adminSalt, 64).toString('hex')}`;
  process.env.GMAIL_USER = 'admin@example.com';
  process.env.GMAIL_APP_PASSWORD = 'test-app-password';
  process.env.APP_BASE_URL = 'http://localhost:3000';
  process.env.AWS_ENDPOINT_URL = 'https://test-account.r2.cloudflarestorage.com';
  process.env.AWS_BUCKET_NAME = 'test-material-bucket';
  process.env.AWS_ACCESS_KEY_ID = 'test-access-key';
  process.env.AWS_SECRET_ACCESS_KEY = 'test-secret-key';

  const app = require('../server');
  let sentMessage;
  const uploadedObjects = [];
  app.locals.repInviteMailTransport = {
    sendMail: async (message) => {
      sentMessage = message;
      return { messageId: 'test-message' };
    }
  };
  app.locals.r2Client = {
    send: async (command) => {
      if (command.constructor.name === 'PutObjectCommand') {
        uploadedObjects.push(command.input);
        return {};
      }
      if (command.constructor.name === 'GetObjectCommand') {
        return { Body: Readable.from([Buffer.from('%PDF-1.7 test file')]) };
      }
      throw new Error(`Unexpected R2 command: ${command.constructor.name}`);
    }
  };

  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const deniedList = await fetch(`${origin}/api/admin/rep-invites`);
    assert.equal(deniedList.status, 401);

    const deniedOverview = await fetch(`${origin}/api/admin/overview`);
    assert.equal(deniedOverview.status, 401);

    const publicAdminSignup = await fetch(`${origin}/api/admin/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'new-admin@example.com', password: 'some-password' })
    });
    assert.equal(publicAdminSignup.status, 404);

    const wrongAdminLogin = await fetch(`${origin}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: 'wrong-password' })
    });
    assert.equal(wrongAdminLogin.status, 401);

    const adminLogin = await fetch(`${origin}/api/admin/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: adminPassword })
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];

    const adminCredentialsOnRepLogin = await fetch(`${origin}/api/rep/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@example.com', password: adminPassword })
    });
    assert.equal(adminCredentialsOnRepLogin.status, 200);
    const adminRepCookie = adminCredentialsOnRepLogin.headers.get('set-cookie').split(';')[0];
    assert.equal((await adminCredentialsOnRepLogin.json()).rep.isAdmin, true);
    const adminRepSession = await fetch(`${origin}/api/rep/session`, {
      headers: { cookie: adminRepCookie }
    });
    assert.equal(adminRepSession.status, 200);
    assert.equal((await adminRepSession.json()).rep.email, 'admin@example.com');

    const adminSession = await fetch(`${origin}/api/admin/session`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(adminSession.status, 200);
    assert.equal((await adminSession.json()).admin.email, 'admin@example.com');

    const emptyOverviewResponse = await fetch(`${origin}/api/admin/overview`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(emptyOverviewResponse.status, 200);
    assert.deepEqual((await emptyOverviewResponse.json()).stats, {
      pendingInvitations: 0,
      activeRepresentatives: 0,
      studentAccounts: 0,
      uploadedMaterials: 0
    });

    const anonymousUpload = await fetch(`${origin}/api/rep/upload`, { method: 'POST' });
    assert.equal(anonymousUpload.status, 401);

    const deniedAdminPageRequest = await fetch(`${origin}/api/admin/rep-invites`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    });
    assert.equal(deniedAdminPageRequest.status, 401);
    assert.equal(sentMessage, undefined);

    const invitationMessage = 'Welcome to the class rep team.\nPlease review <script>alert("x")</script> before uploading.';
    const inviteResponse = await fetch(`${origin}/api/admin/rep-invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: adminCookie
      },
      body: JSON.stringify({
        email: 'rep@example.com',
        regNumber: 'CIS 23 1075',
        name: 'Test Rep',
        department: 'Computer Science',
        level: '300 Level',
        message: invitationMessage
      })
    });
    assert.equal(inviteResponse.status, 201);
    assert.equal(sentMessage.to, 'rep@example.com');
    assert.ok(sentMessage.text.includes(invitationMessage));
    assert.ok(sentMessage.html.includes('Welcome to the class rep team.<br>Please review &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; before uploading.'));
    assert.equal(sentMessage.html.includes('<script>'), false);

    const pendingOverviewResponse = await fetch(`${origin}/api/admin/overview`, {
      headers: { cookie: adminCookie }
    });
    const pendingOverview = await pendingOverviewResponse.json();
    assert.equal(pendingOverview.stats.pendingInvitations, 1);
    assert.match(pendingOverview.activity[0].title, /Test Rep/);

    const inviteToken = sentMessage.text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(inviteToken);

    const pendingResponse = await fetch(`${origin}/api/admin/rep-invites`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(pendingResponse.status, 200);
    const pendingBody = await pendingResponse.json();
    assert.equal(pendingBody.invitations.length, 1);
    assert.equal(pendingBody.invitations[0].email, 'rep@example.com');
    assert.equal('tokenHash' in pendingBody.invitations[0], false);

    const resendResponse = await fetch(
      `${origin}/api/admin/rep-invites/${pendingBody.invitations[0].id}/resend`,
      {
        method: 'POST',
        headers: { cookie: adminCookie }
      }
    );
    assert.equal(resendResponse.status, 200);
    assert.ok(sentMessage.text.includes(invitationMessage));
    const resentInviteToken = sentMessage.text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(resentInviteToken);
    assert.notEqual(resentInviteToken, inviteToken);

    const oldTokenResponse = await fetch(`${origin}/api/rep/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inviteToken, password: 'a-long-test-password' })
    });
    assert.equal(oldTokenResponse.status, 400);

    const weakPasswordResponse = await fetch(`${origin}/api/rep/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resentInviteToken, password: 'short' })
    });
    assert.equal(weakPasswordResponse.status, 400);

    const acceptResponse = await fetch(`${origin}/api/rep/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resentInviteToken, password: 'a-long-test-password' })
    });
    assert.equal(acceptResponse.status, 201);
    const repCookie = acceptResponse.headers.get('set-cookie').split(';')[0];

    const sessionResponse = await fetch(`${origin}/api/rep/session`, {
      headers: { cookie: repCookie }
    });
    assert.equal(sessionResponse.status, 200);
    const sessionBody = await sessionResponse.json();
    assert.equal(sessionBody.rep.email, 'rep@example.com');
    assert.equal('passwordHash' in sessionBody.rep, false);

    const activeOverviewResponse = await fetch(`${origin}/api/admin/overview`, {
      headers: { cookie: adminCookie }
    });
    const activeOverview = await activeOverviewResponse.json();
    assert.equal(activeOverview.stats.pendingInvitations, 0);
    assert.equal(activeOverview.stats.activeRepresentatives, 1);

    const authenticatedUpload = await fetch(`${origin}/api/rep/upload`, {
      method: 'POST',
      headers: { cookie: repCookie }
    });
    assert.equal(authenticatedUpload.status, 400);

    const pdfForm = new FormData();
    pdfForm.set('courseCode', 'CIS 301');
    pdfForm.set('title', 'Architecture notes');
    pdfForm.set('pdfFile', new Blob(['%PDF-1.7 test file'], { type: 'application/pdf' }), 'notes.pdf');
    const r2UploadResponse = await fetch(`${origin}/api/rep/upload`, {
      method: 'POST',
      headers: { cookie: repCookie },
      body: pdfForm
    });
    assert.equal(r2UploadResponse.status, 201);
    const uploadedMaterial = (await r2UploadResponse.json()).material;
    assert.equal(uploadedObjects.length, 1);
    assert.equal(uploadedObjects[0].Bucket, 'test-material-bucket');
    assert.match(uploadedObjects[0].Key, /^materials\/.+\/notes\.pdf$/);
    assert.match(uploadedMaterial.fileUrl, /^\/api\/materials\/.+\/file$/);

    const r2FileResponse = await fetch(`${origin}${uploadedMaterial.fileUrl}`);
    assert.equal(r2FileResponse.status, 200);
    assert.equal(r2FileResponse.headers.get('content-type'), 'application/pdf');
    assert.equal(await r2FileResponse.text(), '%PDF-1.7 test file');

    const replayResponse = await fetch(`${origin}/api/rep/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: inviteToken, password: 'another-long-password' })
    });
    assert.equal(replayResponse.status, 400);

    const logoutResponse = await fetch(`${origin}/api/rep/logout`, {
      method: 'POST',
      headers: { cookie: repCookie }
    });
    assert.equal(logoutResponse.status, 204);

    const revokedUpload = await fetch(`${origin}/api/rep/upload`, {
      method: 'POST',
      headers: { cookie: repCookie }
    });
    assert.equal(revokedUpload.status, 401);

    const secondInviteResponse = await fetch(`${origin}/api/admin/rep-invites`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        cookie: adminCookie
      },
      body: JSON.stringify({
        email: 'another-rep@example.com',
        regNumber: 'CIS 23 1076',
        name: 'Another Rep',
        department: 'Computer Science',
        level: '300 Level'
      })
    });
    assert.equal(secondInviteResponse.status, 201);

    const secondPendingResponse = await fetch(`${origin}/api/admin/rep-invites`, {
      headers: { cookie: adminCookie }
    });
    const secondPendingBody = await secondPendingResponse.json();
    assert.equal(secondPendingBody.invitations.length, 1);
    const secondInvite = secondPendingBody.invitations[0];
    const secondInviteToken = sentMessage.text.match(/#token=([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(secondInviteToken);

    const cancelResponse = await fetch(`${origin}/api/admin/rep-invites/${secondInvite.id}`, {
      method: 'DELETE',
      headers: { cookie: adminCookie }
    });
    assert.equal(cancelResponse.status, 204);

    const canceledTokenResponse = await fetch(`${origin}/api/rep/invites/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: secondInviteToken, password: 'a-long-test-password' })
    });
    assert.equal(canceledTokenResponse.status, 400);

    const adminLogout = await fetch(`${origin}/api/admin/logout`, {
      method: 'POST',
      headers: { cookie: adminCookie }
    });
    assert.equal(adminLogout.status, 204);

    const loggedOutList = await fetch(`${origin}/api/admin/rep-invites`, {
      headers: { cookie: adminCookie }
    });
    assert.equal(loggedOutList.status, 401);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

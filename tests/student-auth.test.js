const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('student email sign-in creates a persistent, revocable session', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aukmaterialhub-students-'));
  const originalDataDir = process.env.DATA_DIR;
  const originalGoogleClientId = process.env.GOOGLE_CLIENT_ID;
  process.env.DATA_DIR = dataDir;
  process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';

  const app = require('../server');
  const originalGoogleAuthClient = app.locals.googleAuthClient;
  const googleCredentials = new Map([
    ['valid-google-token', {
      sub: 'google-sub-123',
      email: 'student@example.com',
      name: 'Test Student',
      email_verified: true
    }],
    ['unverified-google-token', {
      sub: 'google-sub-unverified',
      email: 'unverified@example.com',
      name: 'Unverified Student',
      email_verified: false
    }],
    ['unknown-google-token', {
      sub: 'google-sub-unknown',
      email: 'unknown@example.com',
      name: 'Google Student',
      email_verified: true
    }],
    ['different-google-account-token', {
      sub: 'google-sub-different',
      email: 'student@example.com',
      name: 'Test Student',
      email_verified: true
    }],
    ['duplicate-reg-google-token', {
      sub: 'google-sub-duplicate-reg',
      email: 'duplicate-reg@example.com',
      name: 'Duplicate Student',
      email_verified: true
    }],
    ['legacy-google-token', {
      sub: 'google-sub-legacy',
      email: 'legacy-google@example.com',
      name: 'Existing Student',
      email_verified: true
    }]
  ]);
  app.locals.googleAuthClient = {
    verifyIdToken: async ({ idToken, audience }) => {
      assert.equal(audience, process.env.GOOGLE_CLIENT_ID);
      const payload = googleCredentials.get(idToken);
      if (!payload) throw new Error('Invalid test credential.');
      return { getPayload: () => payload };
    }
  };
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const googleConfig = await fetch(`${origin}/api/auth/config`);
    assert.deepEqual(await googleConfig.json(), {
      googleClientId: 'test-google-client-id.apps.googleusercontent.com'
    });

    const anonymousSession = await fetch(`${origin}/api/auth/session`);
    assert.equal(anonymousSession.status, 401);

    const registration = await fetch(`${origin}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        regNumber: 'CIS 23 1075',
        fullName: 'Test Student',
        email: 'Student@Example.com',
        department: 'Computer Science',
        password: 'student-password'
      })
    });
    assert.equal(registration.status, 201);
    const registrationBody = await registration.json();
    assert.equal(registrationBody.user.email, 'student@example.com');
    assert.equal('passwordHash' in registrationBody.user, false);
    const registrationCookieHeader = registration.headers.get('set-cookie');
    assert.match(registrationCookieHeader, /HttpOnly/i);
    assert.match(registrationCookieHeader, /SameSite=Lax/i);
    assert.match(registrationCookieHeader, /Max-Age=2592000/);
    const registrationCookie = registrationCookieHeader.split(';')[0];

    const restoredSession = await fetch(`${origin}/api/auth/session`, {
      headers: { cookie: registrationCookie }
    });
    assert.equal(restoredSession.status, 200);
    assert.equal((await restoredSession.json()).user.regNumber, 'CIS 23 1075');

    const emailLogin = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'STUDENT@example.com', password: 'student-password' })
    });
    assert.equal(emailLogin.status, 200);
    const emailCookie = emailLogin.headers.get('set-cookie').split(';')[0];

    const googleLogin = await fetch(`${origin}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'valid-google-token' })
    });
    assert.equal(googleLogin.status, 200);
    assert.equal((await googleLogin.json()).user.email, 'student@example.com');
    const googleCookie = googleLogin.headers.get('set-cookie').split(';')[0];
    const linkedUser = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8'))
      .find((user) => user.email === 'student@example.com');
    assert.equal(linkedUser.googleSub, 'google-sub-123');
    const googleSession = await fetch(`${origin}/api/auth/session`, {
      headers: { cookie: googleCookie }
    });
    assert.equal(googleSession.status, 200);

    const unverifiedGoogleLogin = await fetch(`${origin}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'unverified-google-token' })
    });
    assert.equal(unverifiedGoogleLogin.status, 401);

    const unknownGoogleLogin = await fetch(`${origin}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'unknown-google-token' })
    });
    assert.equal(unknownGoogleLogin.status, 200);
    assert.equal((await unknownGoogleLogin.json()).profileRequired, true);
    const googleRegistration = await fetch(`${origin}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        credential: 'unknown-google-token',
        regNumber: 'CIS 23 1077',
        department: 'Computer Science'
      })
    });
    assert.equal(googleRegistration.status, 201);
    assert.equal((await googleRegistration.json()).user.email, 'unknown@example.com');

    const duplicateRegRegistration = await fetch(`${origin}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        credential: 'duplicate-reg-google-token',
        regNumber: 'CIS 23 1075',
        department: 'Computer Science'
      })
    });
    assert.equal(duplicateRegRegistration.status, 409);

    const accountMismatch = await fetch(`${origin}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'different-google-account-token' })
    });
    assert.equal(accountMismatch.status, 409);

    const legacyUserRegistration = await fetch(`${origin}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        regNumber: 'CIS 23 1076',
        fullName: 'Existing Student',
        department: 'Computer Science',
        password: 'legacy-password'
      })
    });
    assert.equal(legacyUserRegistration.status, 201);
    const usersFile = path.join(dataDir, 'users.json');
    const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
    const legacyUser = users.find((user) => user.regNumber === 'CIS 23 1076');
    legacyUser.passwordHash = crypto.createHash('sha256').update('legacy-password').digest('hex');
    fs.writeFileSync(usersFile, JSON.stringify(users));

    const legacyLogin = await fetch(`${origin}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regNumber: 'cis 23 1076', password: 'legacy-password' })
    });
    assert.equal(legacyLogin.status, 200);
    const upgradedUsers = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
    assert.match(
      upgradedUsers.find((user) => user.regNumber === 'CIS 23 1076').passwordHash,
      /^scrypt:/
    );
    const legacyGoogleProfile = await fetch(`${origin}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'legacy-google-token' })
    });
    assert.equal((await legacyGoogleProfile.json()).profileRequired, true);
    const googleLinkPrompt = await fetch(`${origin}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        credential: 'legacy-google-token',
        regNumber: 'CIS 23 1076',
        department: 'Computer Science'
      })
    });
    assert.equal(googleLinkPrompt.status, 409);
    assert.equal((await googleLinkPrompt.json()).linkRequired, true);
    const linkedLegacyAccount = await fetch(`${origin}/api/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        credential: 'legacy-google-token',
        regNumber: 'CIS 23 1076',
        department: 'Computer Science',
        existingPassword: 'legacy-password'
      })
    });
    assert.equal(linkedLegacyAccount.status, 200);
    assert.equal((await linkedLegacyAccount.json()).user.email, 'legacy-google@example.com');

    const emailOnlyLogin = await fetch(`${origin}/api/auth/email-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'anyone@example.com' })
    });
    assert.equal(emailOnlyLogin.status, 404);

    const logout = await fetch(`${origin}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: emailCookie }
    });
    assert.equal(logout.status, 204);

    const revokedSession = await fetch(`${origin}/api/auth/session`, {
      headers: { cookie: emailCookie }
    });
    assert.equal(revokedSession.status, 401);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
    if (originalGoogleClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = originalGoogleClientId;
    if (originalGoogleAuthClient === undefined) delete app.locals.googleAuthClient;
    else app.locals.googleAuthClient = originalGoogleAuthClient;
  }
});

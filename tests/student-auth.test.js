const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('student email sign-in creates a persistent, revocable session', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aukmaterialhub-students-'));
  const originalDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;

  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;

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
  }
});

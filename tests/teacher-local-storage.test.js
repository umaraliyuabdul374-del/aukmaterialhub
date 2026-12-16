const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

test('teacher PDFs use private local storage when R2 is not configured', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aukmaterialhub-teacher-local-'));
  const environmentKeys = [
    'DATA_DIR',
    'TEACHER_INVITE_CODE',
    'AWS_ENDPOINT_URL',
    'AWS_BUCKET_NAME',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY'
  ];
  const originalEnvironment = Object.fromEntries(
    environmentKeys.map((key) => [key, process.env[key]])
  );
  process.env.DATA_DIR = dataDir;
  process.env.TEACHER_INVITE_CODE = 'test-local-teacher-code';
  for (const key of environmentKeys.filter((item) => item.startsWith('AWS_'))) {
    process.env[key] = '';
  }

  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const registration = await fetch(`${origin}/api/teacher/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'local-teacher@example.com',
        fullName: 'Local Teacher',
        password: 'a-strong-local-teacher-password',
        inviteCode: 'test-local-teacher-code'
      })
    });
    assert.equal(registration.status, 201);
    const teacherCookie = registration.headers.get('set-cookie').split(';')[0];

    const form = new FormData();
    form.set('courseCode', 'BIO 101');
    form.set('title', 'Local storage notes');
    form.set('pdfFile', new Blob(['%PDF-1.7 private local PDF'], { type: 'application/pdf' }), 'notes.pdf');
    const upload = await fetch(`${origin}/api/teacher/materials`, {
      method: 'POST',
      headers: { cookie: teacherCookie },
      body: form
    });
    assert.equal(upload.status, 201);
    const material = (await upload.json()).material;

    const storedFiles = fs.readdirSync(path.join(dataDir, 'teacher-files'));
    assert.equal(storedFiles.length, 1);
    assert.match(storedFiles[0], /notes\.pdf$/);

    const privatePdf = await fetch(`${origin}${material.fileUrl}`, {
      headers: { cookie: teacherCookie }
    });
    assert.equal(privatePdf.status, 200);
    assert.match(await privatePdf.text(), /private local PDF/);

    const publicUploadPath = await fetch(`${origin}/uploads/${encodeURIComponent(storedFiles[0])}`);
    assert.equal(publicUploadPath.status, 404);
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

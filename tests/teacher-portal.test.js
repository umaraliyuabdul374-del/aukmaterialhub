const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');

test('approved teachers manage course work, submissions, grading, and timed tests', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aukmaterialhub-teachers-'));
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
  process.env.TEACHER_INVITE_CODE = 'test-teacher-invitation-code';
  process.env.AWS_ENDPOINT_URL = 'https://test-account.r2.cloudflarestorage.com';
  process.env.AWS_BUCKET_NAME = 'test-material-bucket';
  process.env.AWS_ACCESS_KEY_ID = 'test-access-key';
  process.env.AWS_SECRET_ACCESS_KEY = 'test-secret-key';

  const app = require('../server');
  const uploadedObjects = [];
  app.locals.r2Client = {
    send: async (command) => {
      if (command.constructor.name === 'PutObjectCommand') {
        uploadedObjects.push(command.input);
        return {};
      }
      if (command.constructor.name === 'GetObjectCommand') {
        const pdf = Buffer.from('%PDF-1.7 teacher portal test');
        return { Body: Readable.from([pdf]), ContentLength: pdf.length };
      }
      throw new Error(`Unexpected R2 command: ${command.constructor.name}`);
    }
  };

  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;

    const teacherPage = await fetch(`${origin}/teacher.html`);
    assert.equal(teacherPage.status, 200);
    assert.match(await teacherPage.text(), /Teacher \/ Lecturer Portal/);
    const teacherScript = await fetch(`${origin}/teacher.js`);
    assert.equal(teacherScript.status, 200);
    assert.match(await teacherScript.text(), /api\/teacher\/dashboard/);

    const anonymousDashboard = await fetch(`${origin}/api/teacher/dashboard`);
    assert.equal(anonymousDashboard.status, 401);

    delete process.env.TEACHER_INVITE_CODE;
    const unconfiguredRegistration = await fetch(`${origin}/api/teacher/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'unconfigured@example.com',
        fullName: 'Unconfigured Teacher',
        password: 'a-strong-teacher-password',
        inviteCode: 'test-teacher-invitation-code'
      })
    });
    assert.equal(unconfiguredRegistration.status, 503);
    process.env.TEACHER_INVITE_CODE = 'test-teacher-invitation-code';

    const invalidInvite = await fetch(`${origin}/api/teacher/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'lecturer@example.com',
        fullName: 'Test Lecturer',
        password: 'a-strong-teacher-password',
        inviteCode: 'wrong-code'
      })
    });
    assert.equal(invalidInvite.status, 403);

    const registration = await fetch(`${origin}/api/teacher/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'Lecturer@Example.com',
        fullName: 'Test Lecturer',
        password: 'a-strong-teacher-password',
        inviteCode: 'test-teacher-invitation-code'
      })
    });
    assert.equal(registration.status, 201);
    const registrationBody = await registration.json();
    assert.equal(registrationBody.teacher.role, 'teacher');
    assert.equal('passwordHash' in registrationBody.teacher, false);
    const teacherCookie = registration.headers.get('set-cookie').split(';')[0];

    const invalidLogin = await fetch(`${origin}/api/teacher/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'lecturer@example.com', password: 'incorrect-password' })
    });
    assert.equal(invalidLogin.status, 401);

    const teacherLogin = await fetch(`${origin}/api/teacher/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'lecturer@example.com', password: 'a-strong-teacher-password' })
    });
    assert.equal(teacherLogin.status, 200);

    const weakTeacherPassword = await fetch(`${origin}/api/teacher/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'weak@example.com',
        fullName: 'Weak Password',
        password: 'short',
        inviteCode: 'test-teacher-invitation-code'
      })
    });
    assert.equal(weakTeacherPassword.status, 400);

    const materialForm = new FormData();
    materialForm.set('courseCode', 'SEN 410');
    materialForm.set('title', 'Architecture notes');
    materialForm.set('pdfFile', new Blob(['%PDF-1.7 notes'], { type: 'application/pdf' }), 'notes.pdf');
    const materialResponse = await fetch(`${origin}/api/teacher/materials`, {
      method: 'POST',
      headers: { cookie: teacherCookie },
      body: materialForm
    });
    assert.equal(materialResponse.status, 201);
    const material = (await materialResponse.json()).material;
    assert.match(material.fileUrl, /^\/api\/teacher\/course-materials\/.+\/file$/);
    assert.equal(uploadedObjects[0].Bucket, 'test-material-bucket');

    const assignmentResponse = await fetch(`${origin}/api/teacher/assignments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: teacherCookie },
      body: JSON.stringify({
        title: 'Architecture report',
        courseCode: 'SEN 410',
        instructions: 'Upload your PDF.',
        deadline: new Date(Date.now() - 60_000).toISOString(),
        maxMarks: 100
      })
    });
    assert.equal(assignmentResponse.status, 201);
    const assignment = (await assignmentResponse.json()).assignment;

    const testResponse = await fetch(`${origin}/api/teacher/tests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: teacherCookie },
      body: JSON.stringify({
        title: 'Architecture quiz',
        courseCode: 'SEN 410',
        durationMinutes: 10,
        questions: [
          { prompt: 'Question one?', options: ['A', 'B', 'C', 'D'], correctIndex: 1 },
          { prompt: 'Question two?', options: ['A', 'B', 'C', 'D'], correctIndex: 2 }
        ]
      })
    });
    assert.equal(testResponse.status, 201);
    const test = (await testResponse.json()).test;

    const studentRegistration = await fetch(`${origin}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        regNumber: 'CIS 23 1075',
        fullName: 'Test Student',
        email: 'student@example.com',
        department: 'Software Engr.',
        password: 'student-password'
      })
    });
    assert.equal(studentRegistration.status, 201);
    const studentCookie = studentRegistration.headers.get('set-cookie').split(';')[0];

    const studentWorkResponse = await fetch(`${origin}/api/student/work`, {
      headers: { cookie: studentCookie }
    });
    assert.equal(studentWorkResponse.status, 200);
    const studentWork = await studentWorkResponse.json();
    assert.equal(studentWork.materials[0].title, 'Architecture notes');
    assert.equal(studentWork.assignments[0].id, assignment.id);
    assert.equal(studentWork.tests[0].id, test.id);
    assert.equal('questions' in studentWork.tests[0], false);

    const materialPdfResponse = await fetch(`${origin}/api/student/course-materials/${material.id}/file`, {
      headers: { cookie: studentCookie }
    });
    assert.equal(materialPdfResponse.status, 200);
    assert.match(await materialPdfResponse.text(), /teacher portal test/);

    const testStart = await fetch(`${origin}/api/student/tests/${test.id}/start`, {
      method: 'POST',
      headers: { cookie: studentCookie }
    });
    assert.equal(testStart.status, 200);
    const startedTest = await testStart.json();
    assert.equal('correctIndex' in startedTest.test.questions[0], false);
    assert.deepEqual(startedTest.test.questions[0].options, ['A', 'B', 'C', 'D']);

    const testSubmit = await fetch(`${origin}/api/student/tests/${test.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: studentCookie },
      body: JSON.stringify({ answers: [1, 0] })
    });
    assert.equal(testSubmit.status, 200);
    const result = await testSubmit.json();
    assert.equal(result.attempt.score, 1);
    assert.equal(result.attempt.questionCount, 2);

    const repeatedTestSubmit = await fetch(`${origin}/api/student/tests/${test.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: studentCookie },
      body: JSON.stringify({ answers: [1, 2] })
    });
    assert.equal(repeatedTestSubmit.status, 409);

    const submissionForm = new FormData();
    submissionForm.set('pdfFile', new Blob(['%PDF-1.7 submitted work'], { type: 'application/pdf' }), 'assignment.pdf');
    const submissionResponse = await fetch(`${origin}/api/student/assignments/${assignment.id}/submissions`, {
      method: 'POST',
      headers: { cookie: studentCookie },
      body: submissionForm
    });
    assert.equal(submissionResponse.status, 201);
    const submission = (await submissionResponse.json()).submission;
    assert.equal(submission.late, true);

    const teacherSubmissionPdf = await fetch(`${origin}/api/teacher/submissions/${submission.id}/file`, {
      headers: { cookie: teacherCookie }
    });
    assert.equal(teacherSubmissionPdf.status, 200);
    assert.match(await teacherSubmissionPdf.text(), /teacher portal test/);

    const gradeResponse = await fetch(`${origin}/api/teacher/submissions/${submission.id}/grade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: teacherCookie },
      body: JSON.stringify({ grade: 82.5, feedback: '=1+1' })
    });
    assert.equal(gradeResponse.status, 200);

    const dashboardResponse = await fetch(`${origin}/api/teacher/dashboard`, {
      headers: { cookie: teacherCookie }
    });
    assert.equal(dashboardResponse.status, 200);
    const dashboard = await dashboardResponse.json();
    assert.equal(dashboard.submissions[0].maxMarks, 100);
    assert.equal(dashboard.submissions[0].grade, 82.5);
    assert.equal(dashboard.testAttempts[0].score, 1);
    assert.equal(dashboard.testAttempts[0].studentFullName, 'Test Student');

    const gradeSheet = await fetch(`${origin}/api/teacher/assignments/${assignment.id}/grades.csv`, {
      headers: { cookie: teacherCookie }
    });
    assert.equal(gradeSheet.status, 200);
    assert.match(gradeSheet.headers.get('content-type'), /text\/csv/);
    const csv = await gradeSheet.text();
    assert.match(csv, /Test Student/);
    assert.match(csv, /"'=1\+1"/);

    const anonymousSubmissionPdf = await fetch(`${origin}/api/teacher/submissions/${submission.id}/file`);
    assert.equal(anonymousSubmissionPdf.status, 401);

    const secondTeacherRegistration = await fetch(`${origin}/api/teacher/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'another-lecturer@example.com',
        fullName: 'Another Lecturer',
        password: 'another-strong-teacher-password',
        inviteCode: 'test-teacher-invitation-code'
      })
    });
    assert.equal(secondTeacherRegistration.status, 201);
    const secondTeacherCookie = secondTeacherRegistration.headers.get('set-cookie').split(';')[0];

    const deniedGrade = await fetch(`${origin}/api/teacher/submissions/${submission.id}/grade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', cookie: secondTeacherCookie },
      body: JSON.stringify({ grade: 100, feedback: 'Not your submission' })
    });
    assert.equal(deniedGrade.status, 404);
    const deniedGradeSheet = await fetch(`${origin}/api/teacher/assignments/${assignment.id}/grades.csv`, {
      headers: { cookie: secondTeacherCookie }
    });
    assert.equal(deniedGradeSheet.status, 404);
    const deniedSubmissionPdf = await fetch(`${origin}/api/teacher/submissions/${submission.id}/file`, {
      headers: { cookie: secondTeacherCookie }
    });
    assert.equal(deniedSubmissionPdf.status, 404);

    const secondStudentRegistration = await fetch(`${origin}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        regNumber: 'CIS 23 1076',
        fullName: 'Another Student',
        email: 'another-student@example.com',
        department: 'Software Engr.',
        password: 'student-password'
      })
    });
    assert.equal(secondStudentRegistration.status, 201);
    const secondStudentCookie = secondStudentRegistration.headers.get('set-cookie').split(';')[0];
    const deniedStudentPdf = await fetch(`${origin}/api/student/submissions/${submission.id}/file`, {
      headers: { cookie: secondStudentCookie }
    });
    assert.equal(deniedStudentPdf.status, 404);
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

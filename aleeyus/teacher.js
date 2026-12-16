const authPanel = document.getElementById('authPanel');
const dashboardPanel = document.getElementById('dashboardPanel');
const activationPanel = document.getElementById('activationPanel');
const authStatus = document.getElementById('authStatus');
const dashboardStatus = document.getElementById('dashboardStatus');
const activationStatus = document.getElementById('activationStatus');
let currentTeacher = null;
let questionNumber = 0;

async function teacherApi(url, options = {}) {
  const response = await fetch(url, options);
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await response.json()
    : null;
  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (HTTP ${response.status}).`);
    error.status = response.status;
    throw error;
  }
  if (!data) throw new Error('The server returned an unexpected response.');
  return data;
}

function setTeacherStatus(element, message, type = '') {
  element.textContent = message;
  element.className = `status${type ? ` ${type}` : ''}`;
}

function setTeacherView(teacher) {
  currentTeacher = teacher;
  authPanel.classList.toggle('hidden', Boolean(teacher));
  dashboardPanel.classList.toggle('hidden', !teacher);
  activationPanel.classList.add('hidden');
  if (teacher) {
    document.getElementById('teacherWelcome').textContent = `Welcome, ${teacher.fullName}`;
    setTeacherStatus(authStatus, '');
  }
}

function makeElement(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function makeEmpty(message) {
  return makeElement('p', 'empty', message);
}

function addQuestion() {
  questionNumber += 1;
  const block = makeElement('fieldset', 'question-form');
  const heading = makeElement('div', 'question-heading');
  heading.append(makeElement('h3', '', `Question ${questionNumber}`));
  const remove = makeElement('button', 'remove-question', 'Remove');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    block.remove();
    renumberQuestions();
  });
  heading.append(remove);
  block.append(heading);

  const promptGroup = makeElement('div', 'form-group');
  const promptLabel = makeElement('label', '', 'Question');
  const prompt = document.createElement('textarea');
  prompt.className = 'question-prompt';
  prompt.maxLength = 1000;
  prompt.required = true;
  promptLabel.append(prompt);
  promptGroup.append(promptLabel);
  block.append(promptGroup);

  const answer = document.createElement('select');
  answer.className = 'question-answer';
  answer.required = true;
  ['A', 'B', 'C', 'D'].forEach((letter, index) => {
    const option = document.createElement('option');
    option.value = String(index);
    option.textContent = `Correct answer: ${letter}`;
    answer.append(option);
  });

  ['A', 'B', 'C', 'D'].forEach((letter) => {
    const group = makeElement('div', 'form-group');
    const label = makeElement('label', '', `Choice ${letter}`);
    const input = document.createElement('input');
    input.className = 'question-option';
    input.maxLength = 500;
    input.required = true;
    label.append(input);
    group.append(label);
    block.append(group);
  });

  const answerGroup = makeElement('div', 'form-group');
  const answerLabel = makeElement('label', '', 'Answer key');
  answerLabel.append(answer);
  answerGroup.append(answerLabel);
  block.append(answerGroup);
  document.getElementById('questionList').append(block);
}

function renumberQuestions() {
  [...document.querySelectorAll('.question-form h3')].forEach((heading, index) => {
    heading.textContent = `Question ${index + 1}`;
  });
  questionNumber = document.querySelectorAll('.question-form').length;
}

function renderMaterials(materials) {
  const list = document.getElementById('materialList');
  list.replaceChildren();
  if (!materials.length) {
    list.append(makeEmpty('No course PDFs uploaded yet.'));
    return;
  }
  for (const material of materials) {
    const item = makeElement('article', 'record');
    item.append(makeElement('h3', '', material.title));
    item.append(makeElement('p', 'muted', material.courseCode));
    const link = makeElement('a', 'button-link secondary', 'Preview PDF');
    link.href = material.fileUrl;
    link.target = '_blank';
    link.rel = 'noopener';
    item.append(link);
    list.append(item);
  }
}

function renderAssignments(assignments) {
  const list = document.getElementById('assignmentList');
  list.replaceChildren();
  if (!assignments.length) {
    list.append(makeEmpty('No assignments published yet.'));
    return;
  }
  for (const assignment of assignments) {
    const item = makeElement('article', 'record');
    item.append(makeElement('h3', '', assignment.title));
    item.append(makeElement('p', 'muted', `${assignment.courseCode} · Due ${new Date(assignment.deadline).toLocaleString()}`));
    item.append(makeElement('p', '', `${assignment.submissionCount} submission${assignment.submissionCount === 1 ? '' : 's'} · ${assignment.maxMarks} marks`));
    const exportLink = makeElement('a', 'button-link secondary', 'Export grade CSV');
    exportLink.href = `/api/teacher/assignments/${encodeURIComponent(assignment.id)}/grades.csv`;
    item.append(exportLink);
    list.append(item);
  }
}

function renderTests(tests, attempts) {
  const list = document.getElementById('testList');
  list.replaceChildren();
  if (!tests.length) {
    list.append(makeEmpty('No tests published yet.'));
    return;
  }
  for (const test of tests) {
    const item = makeElement('article', 'record');
    item.append(makeElement('h3', '', test.title));
    item.append(makeElement('p', 'muted', `${test.courseCode} · ${test.questionCount} questions · ${test.durationMinutes} minutes`));
    const testAttempts = attempts.filter((attempt) => attempt.testId === test.id);
    item.append(makeElement('p', '', `${testAttempts.length} student attempt${testAttempts.length === 1 ? '' : 's'}`));
    for (const attempt of testAttempts) {
      const score = attempt.status === 'submitted'
        ? `${attempt.score} / ${attempt.questionCount} correct`
        : attempt.status === 'timed-out' ? 'Timed out' : 'In progress';
      item.append(makeElement('p', 'muted', `${attempt.studentFullName} (${attempt.studentRegNumber}) · ${score}`));
    }
    list.append(item);
  }
}

function renderSubmissions(submissions) {
  const list = document.getElementById('submissionList');
  list.replaceChildren();
  if (!submissions.length) {
    list.append(makeEmpty('No student submissions to grade yet.'));
    return;
  }
  for (const submission of submissions) {
    const item = makeElement('article', 'record');
    item.append(makeElement('h3', '', submission.assignmentTitle));
    item.append(makeElement('p', 'muted', `${submission.studentFullName} (${submission.studentRegNumber}) · ${submission.courseCode}`));
    item.append(makeElement('p', '', `Submitted ${new Date(submission.submittedAt).toLocaleString()}${submission.late ? ' · Late' : ''}`));
    const preview = document.createElement('iframe');
    preview.className = 'submission-preview';
    preview.loading = 'lazy';
    preview.title = `PDF submission by ${submission.studentFullName}`;
    preview.src = submission.fileUrl;
    item.append(preview);

    const form = document.createElement('form');
    const gradeGroup = makeElement('div', 'form-group');
    const gradeLabel = makeElement('label', '', `Mark (maximum ${submission.maxMarks})`);
    const grade = document.createElement('input');
    grade.type = 'number';
    grade.min = '0';
    grade.max = String(submission.maxMarks);
    grade.step = 'any';
    grade.required = true;
    if (submission.grade !== null && submission.grade !== undefined) grade.value = String(submission.grade);
    gradeLabel.append(grade);
    gradeGroup.append(gradeLabel);
    form.append(gradeGroup);

    const feedbackGroup = makeElement('div', 'form-group');
    const feedbackLabel = makeElement('label', '', 'Feedback');
    const feedback = document.createElement('textarea');
    feedback.maxLength = 5000;
    feedback.value = submission.feedback || '';
    feedbackLabel.append(feedback);
    feedbackGroup.append(feedbackLabel);
    form.append(feedbackGroup);

    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = 'Save mark and feedback';
    form.append(save);
    const status = makeElement('div', 'status');
    status.setAttribute('role', 'status');
    form.append(status);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      save.disabled = true;
      setTeacherStatus(status, 'Saving grade...');
      try {
        await teacherApi(`/api/teacher/submissions/${encodeURIComponent(submission.id)}/grade`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ grade: grade.value, feedback: feedback.value })
        });
        setTeacherStatus(status, 'Grade saved.', 'success');
      } catch (error) {
        setTeacherStatus(status, error.message, 'error');
      } finally {
        save.disabled = false;
      }
    });
    item.append(form);
    list.append(item);
  }
}

async function loadTeacherDashboard() {
  setTeacherStatus(dashboardStatus, 'Loading your dashboard...');
  try {
    const data = await teacherApi('/api/teacher/dashboard');
    renderMaterials(data.materials);
    renderAssignments(data.assignments);
    renderTests(data.tests, data.testAttempts);
    renderSubmissions(data.submissions);
    setTeacherStatus(dashboardStatus, '');
  } catch (error) {
    setTeacherStatus(dashboardStatus, error.message, 'error');
    if (error.status === 401) setTeacherView(null);
  }
}

document.getElementById('teacherLoginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setTeacherStatus(authStatus, 'Signing in...');
  try {
    const data = await teacherApi('/api/teacher/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: document.getElementById('loginEmail').value,
        password: document.getElementById('loginPassword').value
      })
    });
    document.getElementById('loginPassword').value = '';
    setTeacherView(data.teacher);
    await loadTeacherDashboard();
  } catch (error) {
    setTeacherStatus(authStatus, error.message, 'error');
  }
});

document.getElementById('teacherRegisterForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setTeacherStatus(authStatus, 'Creating your approved teacher account...');
  try {
    const data = await teacherApi('/api/teacher/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: document.getElementById('registerName').value,
        email: document.getElementById('registerEmail').value,
        password: document.getElementById('registerPassword').value,
        inviteCode: document.getElementById('registerInviteCode').value
      })
    });
    document.getElementById('registerPassword').value = '';
    document.getElementById('registerInviteCode').value = '';
    setTeacherView(data.teacher);
    await loadTeacherDashboard();
  } catch (error) {
    setTeacherStatus(authStatus, error.message, 'error');
  }
});

document.getElementById('teacherActivationForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = document.getElementById('activationPassword').value;
  const confirmation = document.getElementById('activationPasswordConfirm').value;
  const token = new URLSearchParams(location.hash.slice(1)).get('token');
  if (!token) {
    setTeacherStatus(activationStatus, 'This invitation link is missing its activation token.', 'error');
    return;
  }
  if (password !== confirmation) {
    setTeacherStatus(activationStatus, 'The passwords do not match.', 'error');
    return;
  }

  const button = document.getElementById('activateTeacherButton');
  button.disabled = true;
  setTeacherStatus(activationStatus, 'Activating your teacher account...');
  try {
    const data = await teacherApi('/api/teacher/invites/accept', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password })
    });
    document.getElementById('teacherActivationForm').reset();
    history.replaceState(null, '', location.pathname + location.search);
    setTeacherView(data.teacher);
    await loadTeacherDashboard();
  } catch (error) {
    setTeacherStatus(activationStatus, error.message, 'error');
  } finally {
    button.disabled = false;
  }
});

document.getElementById('teacherLogout').addEventListener('click', async () => {
  try {
    await teacherApi('/api/teacher/logout', { method: 'POST' });
    setTeacherView(null);
    setTeacherStatus(authStatus, 'You have signed out.');
  } catch (error) {
    setTeacherStatus(dashboardStatus, error.message, 'error');
  }
});

document.getElementById('materialForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData();
  data.set('courseCode', document.getElementById('materialCourse').value);
  data.set('title', document.getElementById('materialTitle').value);
  data.set('pdfFile', document.getElementById('materialPdf').files[0]);
  setTeacherStatus(dashboardStatus, 'Uploading course PDF...');
  try {
    await teacherApi('/api/teacher/materials', { method: 'POST', body: data });
    form.reset();
    setTeacherStatus(dashboardStatus, 'Course PDF uploaded.', 'success');
    await loadTeacherDashboard();
  } catch (error) {
    setTeacherStatus(dashboardStatus, error.message, 'error');
  }
});

document.getElementById('assignmentForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const deadlineInput = document.getElementById('assignmentDeadline').value;
  setTeacherStatus(dashboardStatus, 'Publishing assignment...');
  try {
    await teacherApi('/api/teacher/assignments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: document.getElementById('assignmentTitle').value,
        courseCode: document.getElementById('assignmentCourse').value,
        instructions: document.getElementById('assignmentInstructions').value,
        deadline: new Date(deadlineInput).toISOString(),
        maxMarks: document.getElementById('assignmentMaxMarks').value
      })
    });
    form.reset();
    document.getElementById('assignmentMaxMarks').value = '100';
    setTeacherStatus(dashboardStatus, 'Assignment published.', 'success');
    await loadTeacherDashboard();
  } catch (error) {
    setTeacherStatus(dashboardStatus, error.message, 'error');
  }
});

document.getElementById('addQuestion').addEventListener('click', addQuestion);

document.getElementById('testForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const questions = [...document.querySelectorAll('.question-form')].map((block) => ({
    prompt: block.querySelector('.question-prompt').value,
    options: [...block.querySelectorAll('.question-option')].map((option) => option.value),
    correctIndex: Number(block.querySelector('.question-answer').value)
  }));
  setTeacherStatus(dashboardStatus, 'Publishing test...');
  try {
    await teacherApi('/api/teacher/tests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: document.getElementById('testTitle').value,
        courseCode: document.getElementById('testCourse').value,
        durationMinutes: document.getElementById('testDuration').value,
        questions
      })
    });
    form.reset();
    document.getElementById('testDuration').value = '30';
    document.getElementById('questionList').replaceChildren();
    questionNumber = 0;
    addQuestion();
    setTeacherStatus(dashboardStatus, 'Test published.', 'success');
    await loadTeacherDashboard();
  } catch (error) {
    setTeacherStatus(dashboardStatus, error.message, 'error');
  }
});

async function restoreTeacherSession() {
  const invitationToken = new URLSearchParams(location.hash.slice(1)).get('token');
  if (invitationToken) {
    authPanel.classList.add('hidden');
    dashboardPanel.classList.add('hidden');
    activationPanel.classList.remove('hidden');
    return;
  }
  try {
    const data = await teacherApi('/api/teacher/session');
    setTeacherView(data.teacher);
    await loadTeacherDashboard();
  } catch (error) {
    if (error.status !== 401) setTeacherStatus(authStatus, error.message, 'error');
  }
}

addQuestion();
void restoreTeacherSession();

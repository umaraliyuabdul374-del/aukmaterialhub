const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');

const projectDir = path.join(__dirname, '..');
const envPath = path.join(projectDir, '.env');
const examplePath = path.join(projectDir, '.env.example');

function getEnvValue(contents, name) {
  const match = contents.match(new RegExp(`^${name}=(.*)$`, 'm'));
  return match ? match[1].trim() : '';
}

function setEnvValue(contents, name, value) {
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, 'm');
  return pattern.test(contents)
    ? contents.replace(pattern, line)
    : `${contents.trimEnd()}\n${line}\n`;
}

function readHidden(prompt) {
  const input = process.stdin;
  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(new Error('Run this setup command in an interactive terminal.'));
  }

  return new Promise((resolve, reject) => {
    let value = '';
    const previousRawMode = input.isRaw;
    process.stdout.write(prompt);
    input.setRawMode(true);
    input.resume();

    function finish(error) {
      input.removeListener('data', onData);
      input.setRawMode(previousRawMode);
      input.pause();
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    }

    function onData(buffer) {
      for (const character of buffer.toString('utf8')) {
        if (character === '\u0003') {
          finish(new Error('Password setup canceled.'));
          return;
        }
        if (character === '\r' || character === '\n') {
          finish();
          return;
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1);
        } else if (!/[\u0000-\u001f\u007f]/.test(character)) {
          value += character;
        }
      }
    }

    input.on('data', onData);
  });
}

async function main() {
  if (!fs.existsSync(envPath)) {
    fs.copyFileSync(examplePath, envPath);
  }

  let contents = fs.readFileSync(envPath, 'utf8');
  if (getEnvValue(contents, 'ADMIN_PASSWORD_HASH')) {
    throw new Error('An admin password is already configured. Clear ADMIN_PASSWORD_HASH in .env to set it again.');
  }

  const terminal = readline.createInterface({
    input: process.stdin,
    output: process.stdout
  });
  const currentEmail = getEnvValue(contents, 'ADMIN_EMAIL');
  const emailInput = await terminal.question(`Admin email${currentEmail ? ` [${currentEmail}]` : ''}: `);
  terminal.close();
  const email = (emailInput || currentEmail).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a valid admin email address.');
  }

  const password = await readHidden('New admin password (minimum 12 characters): ');
  const confirmation = await readHidden('Confirm admin password: ');
  if (password.length < 12) {
    throw new Error('Choose a password with at least 12 characters.');
  }
  if (password !== confirmation) {
    throw new Error('The passwords do not match.');
  }

  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto.scryptSync(password, salt, 64).toString('hex');
  contents = setEnvValue(contents, 'ADMIN_EMAIL', email);
  contents = setEnvValue(contents, 'ADMIN_PASSWORD_HASH', `${salt}:${digest}`);
  fs.writeFileSync(envPath, contents, { mode: 0o600 });
  console.log('Admin login configured. The password was saved as a salted scrypt hash.');
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

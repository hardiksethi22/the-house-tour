#!/usr/bin/env node
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import readline from 'node:readline';

const args = process.argv.slice(2);
const useScrypt = args.includes('--scrypt');
const positional = args.filter((a) => !a.startsWith('--'));

async function readPassword() {
  if (positional[0]) return positional[0];
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return await new Promise((resolve) => {
    rl.question('Password to hash: ', (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

const password = await readPassword();
if (!password) {
  console.error('Error: empty password');
  process.exit(1);
}

const hash = useScrypt
  ? (() => {
      const salt = crypto.randomBytes(16).toString('hex');
      const derived = crypto.scryptSync(password, salt, 64).toString('hex');
      return `$scrypt$${salt}$${derived}`;
    })()
  : bcrypt.hashSync(password, 10);

console.log(hash);

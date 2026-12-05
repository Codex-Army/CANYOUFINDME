'use strict';
const crypto = require('crypto');
const { Pool } = require('pg');
const config = require('../config');
const questions = require('../config/questions');

const TOTAL = questions.length;
const MAX_POINTS = questions.reduce((s, q) => s + q.points, 0);
const SESSION_TTL = 14 * 24 * 3600;
const now = () => Date.now();

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required. Add your Neon PostgreSQL connection string in Render Environment.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'disable' ? false : { rejectUnauthorized: false },
  max: Number(process.env.PGPOOL_MAX) || 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});
pool.on('error', (err) => console.error('Unexpected PostgreSQL pool error:', err));

async function init() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS students (
      id BIGSERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL UNIQUE,
      code_salt TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      started_at BIGINT NOT NULL,
      last_activity BIGINT NOT NULL,
      completed_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      expires_at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS attempts (
      id BIGSERIAL PRIMARY KEY,
      student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      question_id INTEGER NOT NULL,
      answer TEXT NOT NULL,
      correct INTEGER NOT NULL,
      at BIGINT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS solves (
      student_id BIGINT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
      question_id INTEGER NOT NULL,
      points INTEGER NOT NULL,
      at BIGINT NOT NULL,
      PRIMARY KEY (student_id, question_id)
    );
    CREATE INDEX IF NOT EXISTS idx_attempts_student ON attempts(student_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
  `);
}

function hashCode(code, salt) {
  return crypto.scryptSync(code, salt, 32).toString('hex');
}
function newResumeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = () => A[crypto.randomInt(A.length)];
  return Array.from({ length: 4 }, pick).join('') + '-' + Array.from({ length: 4 }, pick).join('');
}
function normCode(c) {
  return String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
async function findByName(username) {
  const r = await pool.query('SELECT * FROM students WHERE username_lower = $1', [username.toLowerCase()]);
  return r.rows[0] || null;
}
async function createStudent(username) {
  const code = newResumeCode();
  const salt = crypto.randomBytes(16).toString('hex');
  const t = now();
  const r = await pool.query(
    `INSERT INTO students (username, username_lower, code_salt, code_hash, started_at, last_activity)
     VALUES ($1,$2,$3,$4,$5,$5) RETURNING id`,
    [username, username.toLowerCase(), salt, hashCode(normCode(code), salt), t]
  );
  return { id: Number(r.rows[0].id), code };
}
function verifyCode(student, code) {
  const a = Buffer.from(hashCode(normCode(code), student.code_salt), 'hex');
  const b = Buffer.from(student.code_hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function createSession(studentId) {
  const token = crypto.randomBytes(32).toString('hex');
  const th = crypto.createHash('sha256').update(token).digest('hex');
  await pool.query('INSERT INTO sessions (token_hash, student_id, expires_at) VALUES ($1,$2,$3)',
    [th, studentId, now() + SESSION_TTL * 1000]);
  return { token, ttl: SESSION_TTL };
}
async function studentBySession(token) {
  if (!token) return null;
  const th = crypto.createHash('sha256').update(String(token)).digest('hex');
  const r = await pool.query(
    `SELECT s.* FROM sessions x JOIN students s ON s.id = x.student_id
     WHERE x.token_hash = $1 AND x.expires_at > $2`, [th, now()]);
  return r.rows[0] || null;
}
async function destroySession(token) {
  if (!token) return;
  const th = crypto.createHash('sha256').update(String(token)).digest('hex');
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [th]);
}
async function touch(id) {
  await pool.query('UPDATE students SET last_activity = $1 WHERE id = $2', [now(), id]);
}
function statusOf(solvedCount, attempted) {
  if (solvedCount >= TOTAL) return 'COMPLETED';
  return solvedCount > 0 || attempted > 0 ? 'IN PROGRESS' : 'NOT STARTED';
}
async function stateFor(student) {
  const [solvedResult, attemptedResult] = await Promise.all([
    pool.query('SELECT question_id, points FROM solves WHERE student_id = $1 ORDER BY question_id', [student.id]),
    pool.query('SELECT COUNT(DISTINCT question_id)::int AS n FROM attempts WHERE student_id = $1', [student.id])
  ]);
  const solved = solvedResult.rows;
  const attempted = Number(attemptedResult.rows[0].n);
  const points = solved.reduce((s, r) => s + Number(r.points), 0);
  return {
    username: student.username,
    solved: solved.map((r) => Number(r.question_id)),
    solvedCount: solved.length,
    total: TOTAL,
    points, maxPoints: MAX_POINTS,
    percent: Math.round((solved.length / TOTAL) * 100),
    status: statusOf(solved.length, attempted)
  };
}
async function submit(student, question, answer, correct) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock the participant row so simultaneous submissions cannot award duplicate points.
    await client.query('SELECT id FROM students WHERE id = $1 FOR UPDATE', [student.id]);
    const already = await client.query(
      'SELECT 1 FROM solves WHERE student_id = $1 AND question_id = $2', [student.id, question.id]);
    if (already.rowCount) {
      await client.query('COMMIT');
      return { alreadySolved: true };
    }
    const t = now();
    await client.query(
      'INSERT INTO attempts (student_id, question_id, answer, correct, at) VALUES ($1,$2,$3,$4,$5)',
      [student.id, question.id, answer.slice(0, 200), correct ? 1 : 0, t]);
    if (correct) {
      await client.query(
        'INSERT INTO solves (student_id, question_id, points, at) VALUES ($1,$2,$3,$4) ON CONFLICT (student_id, question_id) DO NOTHING',
        [student.id, question.id, question.points, t]);
      const n = await client.query('SELECT COUNT(*)::int AS n FROM solves WHERE student_id = $1', [student.id]);
      if (Number(n.rows[0].n) >= TOTAL) {
        await client.query('UPDATE students SET completed_at = COALESCE(completed_at, $1) WHERE id = $2', [t, student.id]);
      }
    }
    await client.query('UPDATE students SET last_activity = $1 WHERE id = $2', [t, student.id]);
    await client.query('COMMIT');
    return { alreadySolved: false };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
async function allStudents() {
  const r = await pool.query(`
    SELECT s.id, s.username, s.started_at, s.last_activity, s.completed_at,
      (SELECT COUNT(*)::int FROM solves v WHERE v.student_id = s.id) AS solved_count,
      (SELECT COALESCE(SUM(points),0)::int FROM solves v WHERE v.student_id = s.id) AS points,
      (SELECT COUNT(*)::int FROM attempts a WHERE a.student_id = s.id) AS attempts
    FROM students s ORDER BY s.id`);
  return r.rows.map((row) => {
    const solved = Number(row.solved_count);
    const attempts = Number(row.attempts);
    return {
      username: row.username,
      startedAt: Number(row.started_at),
      lastActivity: Number(row.last_activity),
      solved,
      points: Number(row.points),
      attempts,
      percent: Math.round((solved / TOTAL) * 100),
      status: statusOf(solved, attempts),
      completedAt: row.completed_at == null ? null : Number(row.completed_at)
    };
  });
}
const cleanupTimer = setInterval(() => {
  pool.query('DELETE FROM sessions WHERE expires_at < $1', [now()]).catch((e) => console.error('Session cleanup failed:', e.message));
}, 3600e3);
cleanupTimer.unref();

module.exports = { pool, init, TOTAL, MAX_POINTS, findByName, createStudent, verifyCode, createSession, studentBySession, destroySession, touch, stateFor, submit, allStudents };

'use strict';
const config = require('../config');
const questions = require('../config/questions');
const evidence = require('../config/evidence');
const store = require('../database/db');
const { isCorrect } = require('../lib/match');
const { json, readJson, parseCookies, setCookie, rateLimit, clientIp } = require('../lib/http');

const USERNAME_RE = /^[A-Za-z0-9_-]{3,24}$/;
const crypto = require('crypto');
const captchaChallenges = new Map();
function newCaptcha() {
  const a = crypto.randomInt(2, 10), b = crypto.randomInt(2, 10);
  const id = crypto.randomBytes(18).toString('hex');
  captchaChallenges.set(id, { answer: String(a + b), expires: Date.now() + 5 * 60e3 });
  return { captchaId: id, question: `${a} + ${b} = ?` };
}
function verifyCaptcha(id, answer) {
  const item = captchaChallenges.get(String(id || ''));
  captchaChallenges.delete(String(id || ''));
  return !!item && item.expires > Date.now() && String(answer || '').trim() === item.answer;
}
setInterval(() => { for (const [id, c] of captchaChallenges) if (c.expires < Date.now()) captchaChallenges.delete(id); }, 60e3).unref();
const publicQuestions = questions.map(({ id, title, description, format, points, hint }) => ({ id, title, description, format, points, hint }));

async function auth(req) {
  return store.studentBySession(parseCookies(req).sid);
}
async function stateWithFlag(student) {
  const s = await store.stateFor(student);
  if (s.solvedCount >= s.total) s.flag = config.flag;
  return s;
}

module.exports = async function studentRoutes(req, res, url) {
  const p = url.pathname;
  const ip = clientIp(req);

  if (req.method === 'GET' && p === '/api/captcha') return json(res, 200, newCaptcha()), true;
  if (req.method === 'GET' && p === '/api/questions') return json(res, 200, { questions: publicQuestions, evidence }), true;

  if (req.method === 'GET' && p === '/api/leaderboard') {
    const students = (await store.allStudents())
      .sort((a, b) => b.points - a.points || b.solved - a.solved || a.username.localeCompare(b.username))
      .map((s, i) => ({ rank: i + 1, username: s.username, points: s.points, solved: s.solved, percent: s.percent, status: s.status }));
    return json(res, 200, { leaderboard: students, updatedAt: Date.now() }), true;
  }

  if (req.method === 'GET' && p === '/api/session') {
    const st = await auth(req);
    return st ? json(res, 200, await stateWithFlag(st)) : json(res, 401, { error: 'NOT AUTHENTICATED' }), true;
  }

  if (req.method === 'POST' && p === '/api/login') {
    if (!rateLimit('login-ip:' + ip, 20, 10 * 60e3)) return json(res, 429, { error: 'TOO MANY ATTEMPTS — WAIT A FEW MINUTES.' }), true;
    const body = await readJson(req);
    if (!verifyCaptcha(body.captchaId, body.captchaAnswer)) return json(res, 400, { error: 'CAPTCHA INCORRECT OR EXPIRED. PLEASE TRY AGAIN.', captchaFailed: true }), true;
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const code = typeof body.code === 'string' ? body.code.slice(0, 32) : '';
    if (!USERNAME_RE.test(username)) return json(res, 400, { error: 'USERNAME MUST BE 3-24 CHARACTERS: LETTERS, NUMBERS, _ OR -.' }), true;

    const existing = await store.findByName(username);
    let studentId, resumeCode = null, created = false;
    if (!existing) {
      if (!rateLimit('register-ip:' + ip, 10, 3600e3)) return json(res, 429, { error: 'TOO MANY NEW REGISTRATIONS FROM THIS NETWORK.' }), true;
      try {
        const r = await store.createStudent(username);
        studentId = r.id; resumeCode = r.code; created = true;
      } catch (e) {
        if (e.code === '23505') return json(res, 409, { error: 'USERNAME ALREADY TAKEN.' }), true;
        throw e;
      }
    } else {
      if (!rateLimit('login-user:' + existing.id, 8, 15 * 60e3)) return json(res, 429, { error: 'TOO MANY ATTEMPTS FOR THIS USERNAME — WAIT 15 MINUTES.' }), true;
      if (!code) return json(res, 409, { error: 'USERNAME EXISTS. ENTER YOUR RESUME CODE TO CONTINUE, OR CHOOSE ANOTHER USERNAME.', needsCode: true }), true;
      if (!store.verifyCode(existing, code)) return json(res, 401, { error: 'INVALID RESUME CODE.', needsCode: true }), true;
      studentId = Number(existing.id);
      await store.touch(studentId);
    }
    const sess = await store.createSession(studentId);
    setCookie(res, req, 'sid', sess.token, sess.ttl);
    const st = await store.studentBySession(sess.token);
    return json(res, 200, { created, resumeCode, state: await stateWithFlag(st) }), true;
  }

  if (req.method === 'POST' && p === '/api/logout') {
    await store.destroySession(parseCookies(req).sid);
    setCookie(res, req, 'sid', '', 0);
    return json(res, 200, { ok: true }), true;
  }

  if (req.method === 'POST' && p === '/api/answer') {
    const st = await auth(req);
    if (!st) return json(res, 401, { error: 'NOT AUTHENTICATED' }), true;
    if (!rateLimit('answer:' + st.id, 30, 60e3) || !rateLimit('answer-ip:' + ip, 120, 60e3))
      return json(res, 429, { error: 'SLOW DOWN — TOO MANY SUBMISSIONS.' }), true;
    const body = await readJson(req);
    const qid = Number(body.id);
    const question = Number.isInteger(qid) ? questions.find((x) => x.id === qid) : null;
    if (!question) return json(res, 400, { error: 'UNKNOWN QUESTION.' }), true;
    if (typeof body.answer !== 'string' || !body.answer.trim() || body.answer.length > 200)
      return json(res, 400, { error: 'ENTER AN ANSWER (MAX 200 CHARACTERS).' }), true;
    const correct = isCorrect(question, body.answer);
    const result = await store.submit(st, question, body.answer.trim(), correct);
    if (result.alreadySolved) return json(res, 200, { correct: true, alreadySolved: true, message: 'ALREADY SOLVED — NO ADDITIONAL POINTS.', state: await stateWithFlag(st) }), true;
    const refreshed = await store.studentBySession(parseCookies(req).sid);
    return json(res, 200, {
      correct,
      message: correct ? question.success : 'INCORRECT — RECHECK YOUR EVIDENCE.',
      state: await stateWithFlag(refreshed || st)
    }), true;
  }
  return false;
};

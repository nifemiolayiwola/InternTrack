// Acceptance checks for the P2 requirements (FR-01..FR-10, QR-02, QR-03).
// Each oracle comes from the acceptance criterion of the named requirement in P2 §3.
// Run: start the server (npm start), then `npm test`. Uses the same .env as the server.
// shortcut: one scripted run against a live server, not a unit-test framework; move to node:test + supertest if the suite grows.
require('dotenv').config();
const pool = require('../src/db');
const B = process.env.TEST_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;
let pass = 0, fail = 0;
const check = (id, ok, info = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${info}`); };

function agent() {
    let cookie = '';
    return async (method, path, body) => {
        const r = await fetch(B + path, {
            method, headers: { 'content-type': 'application/json', cookie },
            body: body ? JSON.stringify(body) : undefined
        });
        const sc = r.headers.get('set-cookie');
        if (sc) cookie = sc.split(';')[0];
        let data; try { data = await r.json(); } catch { data = null; }
        return { s: r.status, d: data };
    };
}

(async () => {
    const a = agent(), b = agent();
    const ts = Date.now();
    // FR-01
    check('FR-01 7-char pw rejected', (await a('POST', '/api/auth/register', { email: `a${ts}@t.io`, password: '1234567' })).s === 400);
    check('FR-01 8-char pw accepted', (await a('POST', '/api/auth/register', { email: `a${ts}@t.io`, password: '12345678' })).s === 201);
    check('FR-01 duplicate email rejected', (await a('POST', '/api/auth/register', { email: `a${ts}@t.io`, password: '12345678' })).s === 409);
    check('FR-01 invalid email rejected', (await a('POST', '/api/auth/register', { email: 'not-an-email', password: '12345678' })).s === 400);
    check('FR-01 >72-byte pw rejected', (await a('POST', '/api/auth/register', { email: `long${ts}@t.io`, password: 'x'.repeat(73) })).s === 400);
    await b('POST', '/api/auth/register', { email: `b${ts}@t.io`, password: '12345678' });
    // FR-02
    check('FR-02 wrong pw denied', (await a('POST', '/api/auth/login', { email: `a${ts}@t.io`, password: 'wrongpass' })).s === 401);
    check('FR-02 right pw accepted', (await a('POST', '/api/auth/login', { email: `a${ts}@t.io`, password: '12345678' })).s === 200);
    await b('POST', '/api/auth/login', { email: `b${ts}@t.io`, password: '12345678' });
    // QR-03: stored value is a bcrypt hash, never the password
    const u = await pool.query('SELECT password_hash FROM users WHERE email = $1', [`a${ts}@t.io`]);
    check('QR-03 bcrypt hash stored', /^\$2[aby]\$\d{2}\$/.test(u.rows[0].password_hash) && u.rows[0].password_hash !== '12345678');
    // FR-03
    check('FR-03 blank company rejected', (await a('POST', '/api/applications', { company_name: ' ', position_title: 'SWE', date_applied: '2026-11-01' })).s === 400);
    check('FR-03 blank position rejected', (await a('POST', '/api/applications', { company_name: 'Acme', position_title: ' ', date_applied: '2026-11-01' })).s === 400);
    check('FR-03 invalid date rejected', (await a('POST', '/api/applications', { company_name: 'Acme', position_title: 'SWE', date_applied: '2026-02-30' })).s === 400);
    const c = await a('POST', '/api/applications', {
        company_name: 'Acme', position_title: 'SWE Intern', date_applied: '2026-11-01',
        deadline: '2026-12-20', interview_dates: ['2026-12-15T14:00:00.000Z', '2026-12-18T15:00:00.000Z']
    });
    check('FR-03 create', c.s === 201);
    check('UC-01 duplicate application rejected', (await a('POST', '/api/applications', { company_name: 'acme', position_title: 'swe intern', date_applied: '2026-11-01' })).s === 409);
    const id = c.d.application.id;
    // FR-06 default
    check('FR-06 default Applied', c.d.application.status === 'Applied');
    // FR-08
    const got = await a('GET', `/api/applications/${id}`);
    check('FR-08 deadline + 2 interviews persisted', got.d.deadline === '2026-12-20' && got.d.interviews.length === 2);
    const addInt = await a('POST', `/api/applications/${id}/interviews`, { interview_date: '2026-12-22T16:00:00.000Z' });
    const extraIntId = addInt.d && addInt.d.interview && addInt.d.interview.id;
    check('FR-08 add interview persists', addInt.s === 201 && (await a('GET', `/api/applications/${id}`)).d.interviews.length === 3);
    check('QR-02 cross-account delete interview denied', (await b('DELETE', `/api/applications/${id}/interviews/${extraIntId}`)).s === 404);
    check('FR-08 delete interview persists', (await a('DELETE', `/api/applications/${id}/interviews/${extraIntId}`)).s === 200 && (await a('GET', `/api/applications/${id}`)).d.interviews.length === 2);
    // FR-04
    check('FR-06 PUT cannot bypass status tracking', (await a('PUT', `/api/applications/${id}`, { company_name: 'Acme', position_title: 'Backend Intern', date_applied: '2026-11-01', status: 'Offered' })).s === 400);
    await a('PUT', `/api/applications/${id}`, { company_name: 'Acme', position_title: 'Backend Intern', date_applied: '2026-11-01', deadline: '2026-12-20' });
    check('FR-04 edit persists', (await a('GET', `/api/applications/${id}`)).d.position_title === 'Backend Intern');
    // FR-06 invalid status
    check('FR-06 invalid status rejected', (await a('PATCH', `/api/status/${id}`, { status: 'Ghosted' })).s === 400);
    check('FR-07 invalid status adds no history', (await a('GET', `/api/status/${id}/history`)).d.length === 0);
    // FR-07
    await a('PATCH', `/api/status/${id}`, { status: 'Interviewing' });
    await a('PATCH', `/api/status/${id}`, { status: 'Offered' });
    const h = await a('GET', `/api/status/${id}/history`);
    check('FR-07 two history entries', h.d.length === 2 && h.d.some(e => e.previous_status === 'Applied' && e.new_status === 'Interviewing'), JSON.stringify(h.d.map(e => e.new_status)));
    check('UC-02 A1 same status rejected without history', (await a('PATCH', `/api/status/${id}`, { status: 'Offered' })).s === 400 && (await a('GET', `/api/status/${id}/history`)).d.length === 2);
    check('P2 Q1 backward status move allowed', (await a('PATCH', `/api/status/${id}`, { status: 'Interviewing' })).s === 200 && (await a('GET', `/api/status/${id}/history`)).d.length === 3);
    await a('PATCH', `/api/status/${id}`, { status: 'Offered' });
    check('Invalid application IDs rejected', (await a('GET', '/api/applications/0')).s === 400 && (await a('GET', '/api/applications/abc')).s === 400);
    // FR-10
    for (const [p, st] of [['P2', 'Interviewing'], ['P3', 'Rejected'], ['P4', null]]) {
        const r = await a('POST', '/api/applications', { company_name: 'Co' + p, position_title: p, date_applied: '2026-11-02' });
        if (st) await a('PATCH', `/api/status/${r.d.application.id}`, { status: st });
    }
    const s = (await a('GET', '/api/dashboard/summary')).d;
    check('FR-10 one of each, total 4', s.total_applications === 4 && s.applied_count === 1 && s.interviewing_count === 1 && s.offered_count === 1 && s.rejected_count === 1, JSON.stringify(s));
    // QR-02: B tries to touch A's record
    const cross = [
        await b('GET', `/api/applications/${id}`),
        await b('PUT', `/api/applications/${id}`, { company_name: 'X', position_title: 'Y', date_applied: '2026-11-01' }),
        await b('PATCH', `/api/status/${id}`, { status: 'Rejected' }),
        await b('GET', `/api/status/${id}/history`),
        await b('POST', `/api/applications/${id}/interviews`, { interview_date: '2026-12-30T10:00:00Z' }),
        await b('DELETE', `/api/applications/${id}`)
    ];
    check('QR-02 6 cross-account requests denied', cross.every(r => r.s === 404), cross.map(r => r.s).join(','));
    check('QR-02 B dashboard isolated', (await b('GET', '/api/dashboard/summary')).d.total_applications === 0);
    // FR-05 (API half; the confirm prompt is client-side)
    check('FR-05 delete', (await a('DELETE', `/api/applications/${id}`)).s === 200 && (await a('GET', `/api/applications/${id}`)).s === 404);
    // FR-09: reminders for deadlines and interviews in the next 7 days.
    // Dates come from the database clock so the window matches the server.
    const rs = agent();
    await rs('POST', '/api/auth/register', { email: `r${ts}@t.io`, password: '12345678' });
    await rs('POST', '/api/auth/login', { email: `r${ts}@t.io`, password: '12345678' });
    const day = async (n) => (await pool.query(`SELECT to_char(CURRENT_DATE + $1::integer, 'YYYY-MM-DD') AS d`, [n])).rows[0].d;
    const at = async (interval) => (await pool.query(`SELECT to_char((NOW() + $1::interval) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS t`, [interval])).rows[0].t;
    for (const [name, offset] of [['D3', 3], ['D10', 10], ['D0', 0], ['D7', 7], ['D8', 8], ['Dpast', -1]]) {
        await rs('POST', '/api/applications', { company_name: name, position_title: 'Intern', date_applied: await day(-14), deadline: await day(offset) });
    }
    await rs('POST', '/api/applications', {
        company_name: 'Iv', position_title: 'Intern', date_applied: await day(-14),
        interview_dates: [await at('2 days'), await at('9 days'), await at('-1 hour')]
    });
    const rem = await rs('GET', '/api/reminders/upcoming');
    const deadlines = rem.d.reminders.filter(x => x.type === 'Deadline').map(x => x.company_name).sort();
    const interviews = rem.d.reminders.filter(x => x.type === 'Interview');
    check('FR-09 3-day deadline shown, 10-day hidden', deadlines.includes('D3') && !deadlines.includes('D10'));
    check('FR-09 window is today..today+7', JSON.stringify(deadlines) === JSON.stringify(['D0', 'D3', 'D7']), JSON.stringify(deadlines));
    check('FR-09 only the interview within 7 days shown', interviews.length === 1 && interviews[0].days_until === 2, JSON.stringify(interviews.map(x => x.days_until)));
    const days = rem.d.reminders.map(x => x.days_until);
    check('FR-09 sorted soonest first', days.every((d, i) => i === 0 || days[i - 1] <= d), JSON.stringify(days));
    check('FR-09 / QR-02 other student sees none', (await b('GET', '/api/reminders/upcoming')).d.reminders.length === 0);
    check('FR-09 unauth reminders 401', (await agent()('GET', '/api/reminders/upcoming')).s === 401);
    // Logout
    await a('POST', '/api/auth/logout');
    check('logout ends session', (await a('GET', '/api/auth/me')).s === 401);
    check('unauth dashboard 401', (await agent()('GET', '/api/dashboard/summary')).s === 401);
    console.log(`\n${pass} passed, ${fail} failed`);
    await pool.end();
    process.exit(fail ? 1 : 0);
})();

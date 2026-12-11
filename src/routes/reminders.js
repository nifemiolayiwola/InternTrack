const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/auth');

const router = express.Router();

// Reminders are shown inside InternTrack only (ADR-03, CON-03).
// They are worked out from the saved deadlines and interview dates
// each time they are requested, so they never go stale when an
// application is edited or deleted.
router.use(requireAuth);

const REMINDER_WINDOW_DAYS = 7;

// FR-09: List application deadlines and interviews in the next 7 days.
// The window runs from today through today + 7 (calendar days).
// Past deadlines and interviews that already happened are left out.
// Every query filters by user_id, so a student only sees their own
// reminders (QAS-02).
router.get('/upcoming', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT *
             FROM (
                SELECT
                    'Deadline' AS type,
                    a.id AS application_id,
                    a.company_name,
                    a.position_title,
                    a.status,
                    to_char(a.deadline, 'YYYY-MM-DD') AS due_date,
                    NULL::timestamptz AS interview_at,
                    (a.deadline - CURRENT_DATE) AS days_until,
                    a.deadline::timestamptz AS sort_time
                FROM applications a
                WHERE a.user_id = $1
                  AND a.deadline >= CURRENT_DATE
                  AND a.deadline <= CURRENT_DATE + $2::integer

                UNION ALL

                SELECT
                    'Interview' AS type,
                    a.id AS application_id,
                    a.company_name,
                    a.position_title,
                    a.status,
                    to_char(i.interview_date, 'YYYY-MM-DD') AS due_date,
                    i.interview_date AS interview_at,
                    (i.interview_date::date - CURRENT_DATE) AS days_until,
                    i.interview_date AS sort_time
                FROM interviews i
                JOIN applications a
                    ON a.id = i.application_id
                WHERE a.user_id = $1
                  AND i.interview_date >= NOW()
                  AND i.interview_date <
                      (CURRENT_DATE + $2::integer + 1)::timestamptz
             ) AS upcoming
             ORDER BY sort_time, type, company_name`,
            [req.session.userId, REMINDER_WINDOW_DAYS]
        );

        const reminders = result.rows.map(({ sort_time, ...row }) => row);

        res.json({
            window_days: REMINDER_WINDOW_DAYS,
            reminders
        });

    } catch (error) {
        console.error(error.message);

        res.status(500).json({
            message: 'Unable to load reminders.'
        });
    }
});

module.exports = router;

const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/auth');

const router = express.Router();

// Every route in this file needs a logged-in student.
// Every query also filters by user_id, so a student can never
// read or change another student's application (QAS-02).
router.use(requireAuth);

const MAX_TEXT_LENGTH = 255;
const MAX_INTERVIEWS_PER_REQUEST = 20;

// DATE columns are formatted in SQL so they come back as
// 'YYYY-MM-DD' strings instead of shifting with the time zone.
const APPLICATION_COLUMNS = `
    a.id,
    a.company_name,
    a.position_title,
    to_char(a.date_applied, 'YYYY-MM-DD') AS date_applied,
    to_char(a.deadline, 'YYYY-MM-DD') AS deadline,
    a.status,
    a.created_at
`;

// ---------- Validation helpers ----------

function parseId(value) {
    const id = Number(value);

    if (!Number.isSafeInteger(id) || id <= 0 || id > 2147483647) {
        return null;
    }

    return id;
}

function cleanText(value) {
    if (typeof value !== 'string') {
        return null;
    }

    const trimmed = value.trim();

    if (trimmed.length === 0 || trimmed.length > MAX_TEXT_LENGTH) {
        return null;
    }

    return trimmed;
}

// Accepts 'YYYY-MM-DD' and checks it is a real calendar date.
function isValidDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        return false;
    }

    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));

    return year >= 1900 && year <= 2100 &&
        date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day;
}

// Interview dates are full ISO date-times with a time zone,
// e.g. '2026-12-15T14:30:00.000Z' (the page sends toISOString()).
function isValidDateTime(value) {
    const pattern =
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

    return typeof value === 'string' &&
        pattern.test(value) &&
        !Number.isNaN(Date.parse(value));
}

// Checks the editable fields of an application.
// Returns { error } or { fields }.
function validateApplicationBody(body) {
    if (!body || typeof body !== 'object') {
        return { error: 'Request body is required.' };
    }

    // FR-06 / FR-07: status only changes through status tracking,
    // so every change gets a history entry.
    if (body.status !== undefined) {
        return {
            error: 'Status cannot be changed here. Use status tracking instead.'
        };
    }

    const companyName = cleanText(body.company_name);
    const positionTitle = cleanText(body.position_title);

    if (!companyName) {
        return { error: 'Company name is required (max 255 characters).' };
    }

    if (!positionTitle) {
        return { error: 'Position title is required (max 255 characters).' };
    }

    if (!isValidDate(body.date_applied)) {
        return { error: 'Date applied is required and must be a valid date.' };
    }

    let deadline = null;

    if (body.deadline !== undefined && body.deadline !== null &&
        body.deadline !== '') {

        if (!isValidDate(body.deadline)) {
            return { error: 'Deadline must be a valid date.' };
        }

        deadline = body.deadline;
    }

    return {
        fields: {
            companyName,
            positionTitle,
            dateApplied: body.date_applied,
            deadline
        }
    };
}

// UC-01: the same company and position counts as a duplicate
// (ignoring upper/lower case). excludeId skips the record being edited.
async function findDuplicate(client, userId, companyName, positionTitle,
    excludeId = null) {

    const result = await client.query(
        `SELECT id
         FROM applications
         WHERE user_id = $1
           AND LOWER(company_name) = LOWER($2)
           AND LOWER(position_title) = LOWER($3)
           AND ($4::INTEGER IS NULL OR id <> $4)
         LIMIT 1`,
        [userId, companyName, positionTitle, excludeId]
    );

    return result.rows.length > 0;
}

async function getApplication(client, applicationId, userId) {
    const result = await client.query(
        `SELECT ${APPLICATION_COLUMNS}
         FROM applications a
         WHERE a.id = $1 AND a.user_id = $2`,
        [applicationId, userId]
    );

    if (result.rows.length === 0) {
        return null;
    }

    const interviews = await client.query(
        `SELECT id, interview_date
         FROM interviews
         WHERE application_id = $1
         ORDER BY interview_date`,
        [applicationId]
    );

    return {
        ...result.rows[0],
        interviews: interviews.rows
    };
}

async function rollback(client) {
    await client.query('ROLLBACK').catch(console.error);
}

// ---------- Routes ----------

// FR-03: List the logged-in student's applications
router.get('/', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT ${APPLICATION_COLUMNS},
                    (SELECT MIN(i.interview_date)
                     FROM interviews i
                     WHERE i.application_id = a.id
                       AND i.interview_date >= NOW()) AS next_interview,
                    (SELECT COUNT(*)::INTEGER
                     FROM interviews i
                     WHERE i.application_id = a.id) AS interview_count
             FROM applications a
             WHERE a.user_id = $1
             ORDER BY a.date_applied DESC, a.id DESC`,
            [req.session.userId]
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error.message);

        res.status(500).json({
            message: 'Unable to load applications.'
        });
    }
});

// FR-03 and FR-08: Create an application, with optional
// deadline and interview dates
router.post('/', async (req, res) => {
    const { error, fields } = validateApplicationBody(req.body);

    if (error) {
        return res.status(400).json({ message: error });
    }

    const interviewDates = req.body.interview_dates ?? [];

    if (!Array.isArray(interviewDates) ||
        interviewDates.length > MAX_INTERVIEWS_PER_REQUEST ||
        !interviewDates.every(isValidDateTime)) {
        return res.status(400).json({
            message: 'Interview dates must be a list of valid date-times.'
        });
    }

    const userId = req.session.userId;
    let client;

    try {
        client = await pool.connect();

        await client.query('BEGIN');

        // Stops two requests at the same moment from both
        // creating the same application for this student.
        await client.query(
            'SELECT pg_advisory_xact_lock($1)',
            [userId]
        );

        if (await findDuplicate(client, userId,
            fields.companyName, fields.positionTitle)) {

            await rollback(client);

            return res.status(409).json({
                message: 'You already have an application for this ' +
                    'position at this company.'
            });
        }

        // Status is not set here: the database defaults it to Applied (FR-06).
        const inserted = await client.query(
            `INSERT INTO applications
             (user_id, company_name, position_title, date_applied, deadline)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id`,
            [
                userId,
                fields.companyName,
                fields.positionTitle,
                fields.dateApplied,
                fields.deadline
            ]
        );

        const applicationId = inserted.rows[0].id;

        for (const interviewDate of interviewDates) {
            await client.query(
                `INSERT INTO interviews (application_id, interview_date)
                 VALUES ($1, $2)`,
                [applicationId, interviewDate]
            );
        }

        await client.query('COMMIT');

        const application =
            await getApplication(client, applicationId, userId);

        res.status(201).json({
            message: 'Application created successfully.',
            application
        });

    } catch (error) {
        if (client) {
            await rollback(client);
        }

        console.error(error.message);

        res.status(500).json({
            message: 'Unable to create application.'
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});

// View one application with its interview dates
router.get('/:id', async (req, res) => {
    const applicationId = parseId(req.params.id);

    if (!applicationId) {
        return res.status(400).json({
            message: 'Invalid application ID.'
        });
    }

    try {
        const application =
            await getApplication(pool, applicationId, req.session.userId);

        if (!application) {
            return res.status(404).json({
                message: 'Application not found.'
            });
        }

        res.json(application);

    } catch (error) {
        console.error(error.message);

        res.status(500).json({
            message: 'Unable to load application.'
        });
    }
});

// FR-04: Edit company, position, date applied and deadline.
// Status is changed through status tracking; interview dates
// through the interview routes below.
router.put('/:id', async (req, res) => {
    const applicationId = parseId(req.params.id);

    if (!applicationId) {
        return res.status(400).json({
            message: 'Invalid application ID.'
        });
    }

    const { error, fields } = validateApplicationBody(req.body);

    if (error) {
        return res.status(400).json({ message: error });
    }

    const userId = req.session.userId;
    let client;

    try {
        client = await pool.connect();

        await client.query('BEGIN');

        await client.query(
            'SELECT pg_advisory_xact_lock($1)',
            [userId]
        );

        // Check ownership first, so a request for someone else's
        // application always gets 404 and nothing else.
        const owned = await client.query(
            `SELECT id
             FROM applications
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [applicationId, userId]
        );

        if (owned.rows.length === 0) {
            await rollback(client);

            return res.status(404).json({
                message: 'Application not found.'
            });
        }

        if (await findDuplicate(client, userId,
            fields.companyName, fields.positionTitle, applicationId)) {

            await rollback(client);

            return res.status(409).json({
                message: 'You already have an application for this ' +
                    'position at this company.'
            });
        }

        await client.query(
            `UPDATE applications
             SET company_name = $1,
                 position_title = $2,
                 date_applied = $3,
                 deadline = $4
             WHERE id = $5 AND user_id = $6`,
            [
                fields.companyName,
                fields.positionTitle,
                fields.dateApplied,
                fields.deadline,
                applicationId,
                userId
            ]
        );

        await client.query('COMMIT');

        const application =
            await getApplication(client, applicationId, userId);

        res.json({
            message: 'Application updated successfully.',
            application
        });

    } catch (error) {
        if (client) {
            await rollback(client);
        }

        console.error(error.message);

        res.status(500).json({
            message: 'Unable to update application.'
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});

// FR-05: Delete an application. The page asks the student to
// confirm first. Interviews, status history, document records
// and reminders are removed by ON DELETE CASCADE.
router.delete('/:id', async (req, res) => {
    const applicationId = parseId(req.params.id);

    if (!applicationId) {
        return res.status(400).json({
            message: 'Invalid application ID.'
        });
    }

    try {
        const result = await pool.query(
            `DELETE FROM applications
             WHERE id = $1 AND user_id = $2
             RETURNING id`,
            [applicationId, req.session.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Application not found.'
            });
        }

        res.json({
            message: 'Application deleted successfully.'
        });

    } catch (error) {
        console.error(error.message);

        res.status(500).json({
            message: 'Unable to delete application.'
        });
    }
});

// FR-08: Add an interview date to an application
router.post('/:id/interviews', async (req, res) => {
    const applicationId = parseId(req.params.id);

    if (!applicationId) {
        return res.status(400).json({
            message: 'Invalid application ID.'
        });
    }

    const interviewDate = req.body ? req.body.interview_date : undefined;

    if (!isValidDateTime(interviewDate)) {
        return res.status(400).json({
            message: 'Interview date must be a valid date and time.'
        });
    }

    try {
        // Inserts only if the application belongs to this student.
        const result = await pool.query(
            `INSERT INTO interviews (application_id, interview_date)
             SELECT a.id, $2::TIMESTAMPTZ
             FROM applications a
             WHERE a.id = $1 AND a.user_id = $3
             RETURNING id, interview_date`,
            [applicationId, interviewDate, req.session.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Application not found.'
            });
        }

        res.status(201).json({
            message: 'Interview date added.',
            interview: result.rows[0]
        });

    } catch (error) {
        console.error(error.message);

        res.status(500).json({
            message: 'Unable to add interview date.'
        });
    }
});

// FR-08: Remove an interview date from an application
router.delete('/:id/interviews/:interviewId', async (req, res) => {
    const applicationId = parseId(req.params.id);
    const interviewId = parseId(req.params.interviewId);

    if (!applicationId || !interviewId) {
        return res.status(400).json({
            message: 'Invalid application or interview ID.'
        });
    }

    try {
        const result = await pool.query(
            `DELETE FROM interviews i
             USING applications a
             WHERE i.id = $1
               AND i.application_id = $2
               AND a.id = i.application_id
               AND a.user_id = $3
             RETURNING i.id`,
            [interviewId, applicationId, req.session.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Interview not found.'
            });
        }

        res.json({
            message: 'Interview date removed.'
        });

    } catch (error) {
        console.error(error.message);

        res.status(500).json({
            message: 'Unable to remove interview date.'
        });
    }
});

module.exports = router;


const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/auth');

const router = express.Router();

const validStatuses = [
    'Applied',
    'Interviewing',
    'Offered',
    'Rejected'
];

// List applications belonging to the logged-in student
router.get('/applications', requireAuth, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, company_name, position_title, status
             FROM applications
             WHERE user_id = $1
             ORDER BY id DESC`,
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

// FR-06 and FR-07: Update application status
router.patch('/:id', requireAuth, async (req, res) => {
    const applicationId = Number(req.params.id);
    const { status } = req.body;

    if (!Number.isSafeInteger(applicationId) ||
        applicationId <= 0 ||
        applicationId > 2147483647) {
        return res.status(400).json({
            message: 'Invalid application ID.'
        });
    }

    if (!validStatuses.includes(status)) {
        return res.status(400).json({
            message: 'Invalid application status.'
        });
    }

    let client;

    try {
        client = await pool.connect();

        await client.query('BEGIN');

        const result = await client.query(
            `SELECT status
             FROM applications
             WHERE id = $1 AND user_id = $2
             FOR UPDATE`,
            [applicationId, req.session.userId]
        );

        if (result.rows.length === 0) {
            await client.query('ROLLBACK');

            return res.status(404).json({
                message: 'Application not found.'
            });
        }

        const previousStatus = result.rows[0].status;

        if (previousStatus === status) {
            await client.query('ROLLBACK');

            return res.status(400).json({
                message: 'Application already has this status.'
            });
        }

        await client.query(
            `UPDATE applications
             SET status = $1
             WHERE id = $2 AND user_id = $3`,
            [status, applicationId, req.session.userId]
        );

        await client.query(
            `INSERT INTO status_changes
             (application_id, previous_status, new_status)
             VALUES ($1, $2, $3)`,
            [applicationId, previousStatus, status]
        );

        await client.query('COMMIT');

        res.json({
            message: 'Status updated successfully.',
            previous_status: previousStatus,
            new_status: status
        });

    } catch (error) {
        if (client) {
            await client.query('ROLLBACK').catch(console.error);
        }

        console.error(error.message);

        res.status(500).json({
            message: 'Unable to update application status.'
        });

    } finally {
        if (client) {
            client.release();
        }
    }
});

// FR-07: Retrieve status history
router.get('/:id/history', requireAuth, async (req, res) => {
    const applicationId = Number(req.params.id);

    if (!Number.isSafeInteger(applicationId) ||
        applicationId <= 0 ||
        applicationId > 2147483647) {
        return res.status(400).json({
            message: 'Invalid application ID.'
        });
    }

    try {
        const application = await pool.query(
            `SELECT id
             FROM applications
             WHERE id = $1 AND user_id = $2`,
            [applicationId, req.session.userId]
        );

        if (application.rows.length === 0) {
            return res.status(404).json({
                message: 'Application not found.'
            });
        }

        const result = await pool.query(
            `SELECT sc.previous_status,
                    sc.new_status,
                    sc.change_date
             FROM status_changes sc
             JOIN applications a
                ON sc.application_id = a.id
             WHERE a.id = $1 AND a.user_id = $2
             ORDER BY sc.change_date DESC, sc.id DESC`,
            [applicationId, req.session.userId]
        );

        res.json(result.rows);

    } catch (error) {
        console.error(error.message);

        res.status(500).json({
            message: 'Unable to load status history.'
        });
    }
});

module.exports = router;

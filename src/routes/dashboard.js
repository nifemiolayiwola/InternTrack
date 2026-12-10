
const express = require('express');
const pool = require('../db');
const requireAuth = require('../middleware/auth');

const router = express.Router();

// FR-10: Display application statistics
router.get('/summary', requireAuth, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT
                total_applications,
                applied_count,
                interviewing_count,
                offered_count,
                rejected_count
             FROM progress_summary
             WHERE user_id = $1`,
            [req.session.userId]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                message: 'Dashboard summary not found.'
            });
        }

        res.json(result.rows[0]);

    } catch (error) {
        console.error(error.message);

        res.status(500).json({
            message: 'Unable to load dashboard statistics.'
        });
    }
});

module.exports = router;

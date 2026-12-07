require('dotenv').config();

const express = require('express');
const path = require('path');
const pool = require('./db');

const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(express.static(
    path.join(__dirname, '../public')
));

app.get('/api/health', async (req, res) => {
    try {
        await pool.query('SELECT 1');

        res.json({
            status: 'success',
            message: 'InternTrack server is running',
            database: 'Connected'
        });
    } catch (error) {
        console.error(error.message);

        res.status(500).json({
            status: 'error',
            database: 'Disconnected'
        });
    }
});

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    console.log(
        `InternTrack running at http://localhost:${PORT}`
    );
});
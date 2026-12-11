require('dotenv').config();

const express = require('express');
const path = require('path');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);

const pool = require('./db');
const authRoutes = require('./routes/auth');
const statusRoutes = require('./routes/status');
const dashboardRoutes = require('./routes/dashboard');
const applicationRoutes = require('./routes/applications');
const reminderRoutes = require('./routes/reminders');

const app = express();

if (!process.env.SESSION_SECRET) {
    throw new Error('SESSION_SECRET is required.');
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(session({
    store: new PgSession({
        pool: pool,
        createTableIfMissing: true
    }),
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 24 * 60 * 60 * 1000
    }
}));

app.use(express.static(
    path.join(__dirname, '../public')
));

app.use('/api/auth', authRoutes);
app.use('/api/status', statusRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/applications', applicationRoutes);
app.use('/api/reminders', reminderRoutes);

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
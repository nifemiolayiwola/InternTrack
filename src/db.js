require('dotenv').config();

const { Pool } = require('pg');

const pool = new Pool();

pool.on('error', (err) => {
    console.error('Database error:', err.message);
});

module.exports = pool;
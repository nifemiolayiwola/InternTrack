CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email VARCHAR(255) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS applications (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL
        REFERENCES users(id) ON DELETE CASCADE,
    company_name VARCHAR(255) NOT NULL,
    position_title VARCHAR(255) NOT NULL,
    date_applied DATE NOT NULL,
    deadline DATE,
    status VARCHAR(20) NOT NULL DEFAULT 'Applied',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (
        status IN (
            'Applied',
            'Interviewing',
            'Offered',
            'Rejected'
        )
    )
);

CREATE TABLE IF NOT EXISTS interviews (
    id SERIAL PRIMARY KEY,
    application_id INTEGER NOT NULL
        REFERENCES applications(id) ON DELETE CASCADE,
    interview_date TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS status_changes (
    id SERIAL PRIMARY KEY,
    application_id INTEGER NOT NULL
        REFERENCES applications(id) ON DELETE CASCADE,
    previous_status VARCHAR(20) NOT NULL,
    new_status VARCHAR(20) NOT NULL,
    change_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (
        previous_status IN (
            'Applied',
            'Interviewing',
            'Offered',
            'Rejected'
        )
    ),

    CHECK (
        new_status IN (
            'Applied',
            'Interviewing',
            'Offered',
            'Rejected'
        )
    ),

    CHECK (previous_status <> new_status)
);

CREATE TABLE IF NOT EXISTS documents (
    id SERIAL PRIMARY KEY,
    application_id INTEGER NOT NULL
        REFERENCES applications(id) ON DELETE CASCADE,
    document_type VARCHAR(20) NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    file_format VARCHAR(50) NOT NULL DEFAULT 'application/pdf',
    file_size INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    upload_date TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CHECK (
        document_type IN ('Resume', 'Cover Letter')
    ),

    CHECK (file_format = 'application/pdf'),

    CHECK (
        file_size > 0 AND file_size <= 10000000
    ),

    UNIQUE (application_id, document_type)
);

CREATE TABLE IF NOT EXISTS reminders (
    id SERIAL PRIMARY KEY,
    application_id INTEGER NOT NULL
        REFERENCES applications(id) ON DELETE CASCADE,
    reminder_type VARCHAR(20) NOT NULL,
    due_date DATE NOT NULL,

    CHECK (
        reminder_type IN ('Deadline', 'Interview')
    )
);

CREATE INDEX IF NOT EXISTS idx_applications_user_id
ON applications(user_id);

CREATE INDEX IF NOT EXISTS idx_applications_status
ON applications(user_id, status);

CREATE INDEX IF NOT EXISTS idx_interviews_application
ON interviews(application_id);

CREATE INDEX IF NOT EXISTS idx_status_changes_application
ON status_changes(application_id, change_date);

CREATE INDEX IF NOT EXISTS idx_reminders_due_date
ON reminders(due_date);

CREATE OR REPLACE VIEW progress_summary AS
SELECT
    u.id AS user_id,
    COUNT(a.id)::INTEGER AS total_applications,
    COUNT(a.id) FILTER (
        WHERE a.status = 'Applied'
    )::INTEGER AS applied_count,
    COUNT(a.id) FILTER (
        WHERE a.status = 'Interviewing'
    )::INTEGER AS interviewing_count,
    COUNT(a.id) FILTER (
        WHERE a.status = 'Offered'
    )::INTEGER AS offered_count,
    COUNT(a.id) FILTER (
        WHERE a.status = 'Rejected'
    )::INTEGER AS rejected_count
FROM users u
LEFT JOIN applications a
    ON u.id = a.user_id
GROUP BY u.id;
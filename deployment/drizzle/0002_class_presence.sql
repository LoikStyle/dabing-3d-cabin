CREATE TABLE class_students (
    id TEXT PRIMARY KEY NOT NULL,
    student_no TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    default_seat INTEGER CHECK (default_seat IS NULL OR (default_seat >= 1 AND default_seat <= 42)),
    bot_style TEXT,
    community_bot_id TEXT,
    arrive_token_hash TEXT UNIQUE,
    bound_at INTEGER,
    created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE class_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT,
    status TEXT NOT NULL CHECK (status IN ('scheduled', 'open', 'closed')),
    starts_at INTEGER,
    ends_at INTEGER,
    created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX class_sessions_one_open ON class_sessions (status) WHERE status = 'open';
--> statement-breakpoint
CREATE TABLE class_checkins (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT NOT NULL REFERENCES class_sessions (id),
    student_id TEXT NOT NULL REFERENCES class_students (id),
    arrived_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('present', 'left')),
    left_at INTEGER,
    UNIQUE (session_id, student_id)
);
--> statement-breakpoint
CREATE INDEX class_checkins_session_status ON class_checkins (session_id, status);
--> statement-breakpoint
CREATE TABLE class_positions (
    session_id TEXT NOT NULL REFERENCES class_sessions (id),
    student_id TEXT NOT NULL REFERENCES class_students (id),
    x REAL NOT NULL,
    z REAL NOT NULL,
    seat INTEGER,
    state TEXT NOT NULL CHECK (state IN ('waiting', 'seated', 'walking', 'uncertain', 'frozen', 'left')),
    source TEXT NOT NULL CHECK (source IN ('checkin', 'sim', 'yolo', 'manual')),
    track_id TEXT,
    quality REAL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (session_id, student_id)
);

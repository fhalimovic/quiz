const path = require('path');

/**
 * Everything that differs between "running on my laptop" and "running on a
 * server" comes from the environment, so a deployment never edits this file.
 *
 * The defaults are the old local ones, so `node server.js` in the project
 * folder behaves exactly as before.
 */

const flag = (name, fallback) => {
    const value = process.env[name];
    if (value === undefined || value === '') return fallback;
    return !['0', 'false', 'no', 'off'].includes(String(value).toLowerCase());
};

// Where the data that must survive a redeploy lives: the database and anything
// uploaded through the editor. On a server this is a mounted volume.
const dataDir = process.env.QUIZ_DATA_DIR || 'data';

module.exports = {
    server: {
        port: Number(process.env.PORT) || 3000,
        host: process.env.HOST || '0.0.0.0',
        // Behind a reverse proxy the real address comes from X-Forwarded-*.
        trustProxy: flag('TRUST_PROXY', false),
        // Forces the link and QR code to a fixed address, whatever the request
        // happens to say. Set this to the public domain once there is one.
        publicUrl: (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '') || null
    },
    files: {
        dataDir,
        // QUIZ_DB points the server at a different database - use it for testing
        // so a test run can never touch the real quizzes and history.
        database: process.env.QUIZ_DB || path.join(dataDir, 'quiz.db'),
        // Pictures and sounds added from the editor.
        uploads: process.env.QUIZ_UPLOADS || path.join(dataDir, 'uploads'),
        // Read once, during the migration into the database, then kept as backup.
        questions: 'quizzes/questions.json',
        answers: 'quizzes/answers.json',
        frontend: 'Frontend'
    },
    admin: {
        // The first account, created on the first start. After that the password
        // lives in the database as a hash and is changed in the app, not here -
        // editing it back does nothing once the account exists.
        username: process.env.ADMIN_USER || 'admin',
        password: process.env.ADMIN_PASSWORD || 'quiz',
        sessionHours: Number(process.env.SESSION_HOURS) || 12,
        // Marks the session cookie Secure. Switch on once the site is https.
        secureCookies: flag('SECURE_COOKIES', false)
    },
    tunnel: {
        // Cloudflare quick tunnel: gives the join link a public https address so
        // players can connect without being on your network. On a real server
        // with its own domain this is dead weight - turn it off with
        // QUIZ_NO_TUNNEL=1.
        enabled: flag('QUIZ_TUNNEL', process.env.QUIZ_NO_TUNNEL !== '1'),
        autoStart: process.env.QUIZ_NO_TUNNEL !== '1' && flag('QUIZ_TUNNEL_AUTOSTART', true),
        binary: process.env.CLOUDFLARED_BIN || 'cloudflared',
        startupTimeoutMs: 30000
    }
};

const express = require('express');
const WebSocket = require('ws');
const http = require('http');
const path = require('path');
const config = require('./src/config/config');
const Database = require('./src/services/Database');
const QuizService = require('./src/services/QuizService');
const WebSocketHandler = require('./src/services/WebSocketHandler');
const TunnelService = require('./src/services/TunnelService');
const AuthService = require('./src/services/AuthService');
const createRoutes = require('./src/routes/routes');
const Logger = require('./src/utils/Logger');

const app = express();

// Behind a reverse proxy the client address and scheme arrive in headers; the
// join link and the Secure cookie both depend on getting them right.
if (config.server.trustProxy) app.set('trust proxy', true);
app.disable('x-powered-by');

// Quiz JSON files can be a few hundred kilobytes, and an upload arrives as
// base64 inside JSON - which is a third larger than the file itself, so this
// has to sit above the largest upload the app accepts (25 MB audio).
app.use(express.json({ limit: '48mb' }));

let database;
let quizService;
let webSocketHandler;
let tunnelService;
let auth;

try {
    database = new Database();
    // Auth comes first: it creates the admin account and claims any quiz or game
    // that has no owner yet, so the quiz service already sees owned rows.
    auth = new AuthService(database);
    quizService = new QuizService(database);
    tunnelService = new TunnelService(config.server.port);
    webSocketHandler = new WebSocketHandler(quizService, tunnelService, auth);
} catch (error) {
    Logger.error('Error initializing services:', error);
    process.exit(1);
}

/**
 * The host screen controls the quiz and shows every correct answer, so it sits
 * behind the admin password - it must not be reachable just because the tunnel
 * made the server public. Players only ever need client.html, which stays open.
 *
 * This runs before express.static, which is what actually serves the file.
 */
const PROTECTED_PAGES = ['/host.html', '/control.html', '/results.html'];

app.get(PROTECTED_PAGES, (req, res, next) => {
    if (auth.isAuthenticated(req)) return next();
    res.redirect(302, `/login.html?next=${encodeURIComponent(req.path)}`);
});

app.use(express.static(config.files.frontend));
app.use('/img', express.static('img'));
// Pictures and sounds added from the editor. They live in the data directory,
// so they survive a redeploy.
app.use('/uploads', express.static(config.files.uploads, {
    maxAge: '7d',
    // Never let an upload be interpreted as markup by the browser.
    setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff')
}));

// The host screen shows the tunnel state live.
tunnelService.onChange((status) => {
    quizService.sendToHosts({ type: 'tunnel_status', tunnel: status });
});

const server = http.createServer(app);

const wss = new WebSocket.Server({ server });
wss.on('connection', (ws, req) => {
    try {
        // The upgrade request carries the cookies, so this is the only place the
        // socket can learn which account it belongs to. Without it a stranger
        // could simply join with role "host" and run the quiz.
        ws.user = auth.readSession(req);
        webSocketHandler.handleConnection(ws);
    } catch (error) {
        Logger.error('WebSocket connection error:', error);
    }
});
wss.on('error', (error) => Logger.error('WebSocket server error:', error));

app.get('/admin', (req, res) => {
    res.sendFile(path.resolve(config.files.frontend, 'admin.html'));
});

app.use('/', createRoutes(quizService, { tunnelService, auth }));

/** The banner the host reads off the terminal when starting a quiz night. */
function printBanner(joinUrl, note) {
    const base = config.server.publicUrl;
    if (base) joinUrl = `${base}/j/${quizService.pin}`;
    const where = base || `http://localhost:${config.server.port}`;

    const lines = [
        '',
        '  ' + '='.repeat(66),
        `  Kvíz:       ${quizService.quiz.name} (${quizService.questions.length} slidov)`,
        `  Kód hry:    ${quizService.pin}`,
        `  Hráči:      ${joinUrl}`,
        `  Projektor:  ${where}/host.html`,
        `  Ovládanie:  ${where}/control.html`,
        `  Editor:     ${where}/admin`,
        ...(note ? [`  ${note}`] : []),
        '  ' + '='.repeat(66),
        ''
    ];
    lines.forEach(line => console.log(line));
}

server.listen(config.server.port, config.server.host, async () => {
    Logger.info(`Server running at http://localhost:${config.server.port}`);

    // Without this the join link falls back to whatever address the machine
    // sees for itself, which inside a container is a number nobody can reach.
    if (!config.server.publicUrl && !config.tunnel.autoStart) {
        Logger.warn('PUBLIC_URL nie je nastavené - odkaz a QR kód použijú adresu z requestu.');
    }

    // Same short form the QR code encodes, so the printed link and the QR match.
    const lanJoin = `http://${tunnelService.getLanAddress()}:${config.server.port}/j/${quizService.pin}`;

    if (!(config.tunnel.enabled && config.tunnel.autoStart)) {
        printBanner(lanJoin, config.server.publicUrl
            ? null
            : 'Verejný link: zapni ho v menu hostiteľa (Kód a QR na pripojenie).');
        return;
    }

    Logger.info('Spúšťam Cloudflare tunel, chvíľu to trvá...');
    const result = await tunnelService.start();

    if (result.ok && result.status.publicUrl) {
        printBanner(`${result.status.publicUrl}/j/${quizService.pin}`,
            'Verejný link beží - hráči sa pripoja odkiaľkoľvek.');
    } else {
        // No tunnel is not fatal: the quiz still runs on the local network.
        Logger.warn(`Tunel sa nespustil: ${result.status.message || result.reason}`);
        printBanner(lanJoin, 'Tunel nebeží - hráči musia byť na rovnakej wifi.');
    }
});

function shutdown(signal) {
    Logger.info(`${signal} received, shutting down`);
    quizService.stopHeartbeat();
    tunnelService.stop();
    wss.clients.forEach(client => {
        try {
            client.close(1001, 'Server shutting down');
        } catch (error) {
            // Already gone.
        }
    });
    server.close(() => {
        database.close();
        process.exit(0);
    });
    // Do not hang forever on a stuck socket.
    setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

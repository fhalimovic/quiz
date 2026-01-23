const express = require('express');
const WebSocket = require('ws');
const http = require('http');
const config = require('./src/config/config');
const QuizService = require('./src/services/QuizService');
const WebSocketHandler = require('./src/services/WebSocketHandler');
const createRoutes = require('./src/routes/routes');
const Logger = require('./src/utils/Logger');

// Initialize Express app
const app = express();

// Middleware
app.use(express.static(config.files.frontend));
app.use(express.json());

// Initialize services
let quizService;
let webSocketHandler;

try {
    quizService = new QuizService();
    webSocketHandler = new WebSocketHandler(quizService);
} catch (error) {
    Logger.error('Error initializing services:', error);
    process.exit(1);
}

// Create HTTP server
const server = http.createServer(app);

// Setup WebSocket server on the same port as HTTP
const wss = new WebSocket.Server({ server });
wss.on('connection', (ws) => {
    try {
        webSocketHandler.handleConnection(ws);
    } catch (error) {
        Logger.error('WebSocket connection error:', error);
    }
});

wss.on('error', (error) => {
    Logger.error('WebSocket server error:', error);
});

// Setup routes
app.use('/', createRoutes(quizService));

// Start HTTP server with WebSocket on the same port
server.listen(config.server.port, config.server.host, () => {
    Logger.info(`HTTP server running at http://localhost:${config.server.port}`);
    Logger.info(`WebSocket server running on the same port (${config.server.port})`);
    Logger.info('Quiz application started successfully');
});
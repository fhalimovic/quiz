const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../config/config');
const Logger = require('../utils/Logger');

const QUICK_TUNNEL_URL = /https:\/\/[a-z0-9][a-z0-9-]*\.trycloudflare\.com/i;

/**
 * Where winget and the manual installers put cloudflared on Windows. Checked
 * because a shell that was already open when cloudflared was installed still has
 * the old PATH, and the server inherits it.
 */
const KNOWN_LOCATIONS = [
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
    '/usr/local/bin/cloudflared',
    '/usr/bin/cloudflared',
    '/opt/homebrew/bin/cloudflared'
];

/**
 * Wraps a Cloudflare quick tunnel (`cloudflared tunnel --url ...`).
 *
 * A quick tunnel needs no Cloudflare account and no configuration: it hands back
 * a public https address that forwards to the local server, which is what players
 * scan from the host screen. If cloudflared is not installed the service simply
 * reports that, and the app falls back to the local network address.
 */
class TunnelService {
    constructor(port = config.server.port) {
        this.port = port;
        this.process = null;
        this.publicUrl = null;
        this.state = 'stopped'; // stopped | starting | running | error | unavailable
        this.message = '';
        this.listeners = new Set();
        this.startedAt = null;
        this.stopRequested = false;
    }

    onChange(listener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    emitChange() {
        const snapshot = this.getStatus();
        this.listeners.forEach(listener => {
            try {
                listener(snapshot);
            } catch (error) {
                Logger.error('Tunnel listener failed:', error.message);
            }
        });
    }

    setState(state, message = '') {
        this.state = state;
        this.message = message;
        this.emitChange();
    }

    getStatus() {
        return {
            enabled: config.tunnel.enabled,
            state: this.state,
            message: this.message,
            publicUrl: this.publicUrl,
            localUrl: `http://localhost:${this.port}`,
            lanUrl: `http://${this.getLanAddress()}:${this.port}`,
            startedAt: this.startedAt
        };
    }

    /**
     * The cloudflared executable to run: whatever the config names (resolved on
     * PATH by spawn), unless it is the bare default and a known install location
     * exists - then use that absolute path.
     */
    resolveBinary() {
        if (config.tunnel.binary !== 'cloudflared') return config.tunnel.binary;

        for (const candidate of KNOWN_LOCATIONS) {
            try {
                if (fs.existsSync(candidate)) return candidate;
            } catch (error) {
                // Unreadable path - try the next one.
            }
        }
        return config.tunnel.binary;
    }

    /** First non-internal IPv4 address, so phones on the same wifi can connect. */
    getLanAddress() {
        const interfaces = os.networkInterfaces();
        for (const name of Object.keys(interfaces)) {
            for (const entry of interfaces[name] || []) {
                if (entry.family === 'IPv4' && !entry.internal) return entry.address;
            }
        }
        return 'localhost';
    }

    /** The address players should use: the tunnel when it is up, LAN otherwise. */
    getPublicBaseUrl() {
        return this.publicUrl || `http://${this.getLanAddress()}:${this.port}`;
    }

    start() {
        if (!config.tunnel.enabled) {
            return Promise.resolve({ ok: false, reason: 'disabled', status: this.getStatus() });
        }
        if (this.state === 'running' && this.publicUrl) {
            return Promise.resolve({ ok: true, status: this.getStatus() });
        }
        if (this.state === 'starting') {
            return Promise.resolve({ ok: false, reason: 'already_starting', status: this.getStatus() });
        }

        this.stopRequested = false;
        this.publicUrl = null;
        this.setState('starting', 'Spúšťam Cloudflare tunel...');

        return new Promise((resolve) => {
            let settled = false;
            const settle = (result) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                resolve(result);
            };

            const timeout = setTimeout(() => {
                if (!this.publicUrl) {
                    this.setState('error', 'Cloudflare tunel sa nespustil v časovom limite.');
                    this.stop();
                    settle({ ok: false, reason: 'timeout', status: this.getStatus() });
                }
            }, config.tunnel.startupTimeoutMs);

            try {
                const binary = this.resolveBinary();
                Logger.info(`Starting Cloudflare quick tunnel via ${binary}`);
                this.process = spawn(binary, [
                    'tunnel',
                    '--no-autoupdate',
                    '--url', `http://localhost:${this.port}`
                ], { windowsHide: true });
            } catch (error) {
                this.handleSpawnFailure(error);
                return settle({ ok: false, reason: 'spawn_failed', status: this.getStatus() });
            }

            const scan = (chunk) => {
                const text = chunk.toString();
                const match = text.match(QUICK_TUNNEL_URL);
                if (match && !this.publicUrl) {
                    this.publicUrl = match[0];
                    this.startedAt = new Date().toISOString();
                    this.setState('running', 'Tunel beží.');
                    Logger.info(`Cloudflare tunnel ready: ${this.publicUrl}`);
                    settle({ ok: true, status: this.getStatus() });
                }
            };

            this.process.stdout.on('data', scan);
            this.process.stderr.on('data', scan);

            this.process.on('error', (error) => {
                this.handleSpawnFailure(error);
                settle({ ok: false, reason: 'spawn_failed', status: this.getStatus() });
            });

            this.process.on('exit', (code) => {
                this.process = null;
                this.publicUrl = null;
                this.startedAt = null;
                if (this.stopRequested) {
                    this.setState('stopped', '');
                } else if (this.state !== 'unavailable') {
                    this.setState('error', `cloudflared skončil (kód ${code}).`);
                }
                settle({ ok: false, reason: 'exited', status: this.getStatus() });
            });
        });
    }

    handleSpawnFailure(error) {
        this.process = null;
        if (error && error.code === 'ENOENT') {
            this.setState(
                'unavailable',
                'cloudflared nie je nainštalovaný. Nainštaluj ho príkazom: winget install Cloudflare.cloudflared'
            );
            Logger.warn('cloudflared not found on PATH - tunnel unavailable');
            return;
        }
        this.setState('error', `Tunel sa nepodarilo spustiť: ${error ? error.message : 'neznáma chyba'}`);
        Logger.error('Tunnel start failed:', error ? error.message : 'unknown');
    }

    stop() {
        this.stopRequested = true;
        if (!this.process) {
            this.publicUrl = null;
            if (this.state !== 'unavailable') this.setState('stopped', '');
            return { ok: true, status: this.getStatus() };
        }
        try {
            this.process.kill();
        } catch (error) {
            Logger.error('Could not stop tunnel:', error.message);
        }
        this.process = null;
        this.publicUrl = null;
        this.startedAt = null;
        this.setState('stopped', '');
        return { ok: true, status: this.getStatus() };
    }
}

module.exports = TunnelService;

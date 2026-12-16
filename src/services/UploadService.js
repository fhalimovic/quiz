const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config/config');
const Logger = require('../utils/Logger');

/**
 * Takes a picture or a sound from the editor and puts it on disk.
 *
 * The editor sends the file as a data URL inside ordinary JSON, so the app
 * needs no multipart dependency. What matters here is that nothing the browser
 * says is trusted: the type comes from the bytes themselves, the name is built
 * from scratch, and the result always lands inside the uploads directory.
 *
 * Uploads live in the data directory, not next to the code, so a deployment can
 * keep them on a volume that survives a redeploy.
 */

// Magic bytes -> what we are willing to store. SVG is deliberately missing: it
// can carry scripts and would be served from the app's own origin.
const SIGNATURES = [
    { ext: '.png', kind: 'image', test: (b) => b.length > 8 && b.toString('hex', 0, 8) === '89504e470d0a1a0a' },
    { ext: '.jpg', kind: 'image', test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { ext: '.gif', kind: 'image', test: (b) => b.toString('ascii', 0, 6) === 'GIF87a' || b.toString('ascii', 0, 6) === 'GIF89a' },
    { ext: '.webp', kind: 'image', test: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
    { ext: '.mp3', kind: 'audio', test: (b) => b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
    { ext: '.wav', kind: 'audio', test: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE' },
    { ext: '.ogg', kind: 'audio', test: (b) => b.toString('ascii', 0, 4) === 'OggS' },
    { ext: '.m4a', kind: 'audio', test: (b) => b.length > 12 && b.toString('ascii', 4, 8) === 'ftyp' }
];

const LIMITS = { image: 10 * 1024 * 1024, audio: 25 * 1024 * 1024 };

class UploadService {
    constructor(directory = config.files.uploads) {
        this.directory = path.resolve(directory);
        this.urlPrefix = 'uploads';
        fs.mkdirSync(this.directory, { recursive: true });
    }

    /** A short, predictable name built from the original - never the original. */
    buildName(originalName, ext) {
        const base = path.basename(String(originalName || 'subor'), path.extname(String(originalName || '')))
            .normalize('NFD').replace(/[̀-ͯ]/g, '')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 40) || 'subor';
        return `${base}-${crypto.randomBytes(4).toString('hex')}${ext}`;
    }

    /**
     * Stores one file. `data` is a data URL or bare base64; the declared type is
     * ignored in favour of what the bytes actually are.
     */
    save({ name, data }) {
        if (typeof data !== 'string' || data.length === 0) {
            return { ok: false, error: 'Chýbajú dáta súboru.' };
        }

        const base64 = data.includes(',') ? data.slice(data.indexOf(',') + 1) : data;
        let buffer;
        try {
            buffer = Buffer.from(base64, 'base64');
        } catch (error) {
            return { ok: false, error: 'Súbor sa nepodarilo prečítať.' };
        }
        if (buffer.length === 0) return { ok: false, error: 'Súbor je prázdny.' };

        const match = SIGNATURES.find(signature => signature.test(buffer));
        if (!match) {
            return { ok: false, error: 'Nepodporovaný formát. Obrázok: png, jpg, gif, webp. Zvuk: mp3, wav, ogg, m4a.' };
        }
        if (buffer.length > LIMITS[match.kind]) {
            return { ok: false, error: `Súbor je príliš veľký (max ${Math.round(LIMITS[match.kind] / 1024 / 1024)} MB).` };
        }

        const fileName = this.buildName(name, match.ext);
        const target = path.join(this.directory, fileName);

        // Belt and braces: the generated name cannot escape, but a bug here
        // would write anywhere on the disk.
        if (path.dirname(path.resolve(target)) !== this.directory) {
            return { ok: false, error: 'Neplatný názov súboru.' };
        }

        fs.writeFileSync(target, buffer);
        Logger.info(`Uploaded ${match.kind} ${fileName} (${Math.round(buffer.length / 1024)} kB)`);

        return {
            ok: true,
            kind: match.kind,
            path: `${this.urlPrefix}/${fileName}`,
            bytes: buffer.length
        };
    }

    /** Every uploaded file, as paths the editor and the slides can use. */
    list() {
        const images = [];
        const audio = [];
        if (!fs.existsSync(this.directory)) return { images, audio };

        for (const entry of fs.readdirSync(this.directory, { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            const ext = path.extname(entry.name).toLowerCase();
            const known = SIGNATURES.find(signature => signature.ext === ext);
            if (!known) continue;
            (known.kind === 'image' ? images : audio).push(`${this.urlPrefix}/${entry.name}`);
        }

        images.sort();
        audio.sort();
        return { images, audio };
    }

    /** True when a path points at a file we actually stored. */
    contains(mediaPath) {
        const clean = String(mediaPath || '').replace(/\\/g, '/').replace(/^\//, '');
        if (!clean.startsWith(`${this.urlPrefix}/`)) return false;
        const resolved = path.resolve(this.directory, clean.slice(this.urlPrefix.length + 1));
        return path.dirname(resolved) === this.directory && fs.existsSync(resolved);
    }
}

module.exports = UploadService;

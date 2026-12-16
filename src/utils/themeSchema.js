/**
 * How a quiz looks on screen.
 *
 * The theme lives on the quiz, so whoever may edit a quiz decides its look and
 * every screen it plays on - projector, phones, editor preview - renders the
 * same way. Values are turned into CSS variables by the pages themselves; this
 * module only guarantees that whatever comes out of here is safe to inject.
 */

const THEME_DEFAULTS = {
    palette: 'midnight',
    accent: '#4a9eff',
    font: 'system',
    fontScale: 1.25,
    titleCase: 'none',
    optionColumns: 'auto',
    optionStyle: 'cards',
    showTimer: true,
    showProgress: true,
    corners: 'round'
};

/** Everything the appearance editor offers, with the labels it shows. */
const THEME_OPTIONS = {
    palette: [
        { id: 'midnight', label: 'Nočná modrá' },
        { id: 'ink', label: 'Čierna' },
        { id: 'slate', label: 'Grafitová' },
        { id: 'plum', label: 'Slivková' },
        { id: 'forest', label: 'Lesná' },
        { id: 'daylight', label: 'Svetlá' }
    ],
    font: [
        { id: 'system', label: 'Systémový' },
        { id: 'grotesk', label: 'Grotesk' },
        { id: 'serif', label: 'Serif' },
        { id: 'rounded', label: 'Oblý' },
        { id: 'mono', label: 'Mono' }
    ],
    titleCase: [
        { id: 'none', label: 'Ako je napísané' },
        { id: 'upper', label: 'VEĽKÉ PÍSMENÁ' }
    ],
    optionColumns: [
        { id: 'auto', label: 'Automaticky' },
        { id: '1', label: 'Jeden stĺpec' },
        { id: '2', label: 'Dva stĺpce' }
    ],
    optionStyle: [
        { id: 'cards', label: 'Kartičky' },
        { id: 'bars', label: 'Pruhy' }
    ],
    corners: [
        { id: 'round', label: 'Zaoblené' },
        { id: 'sharp', label: 'Hranaté' }
    ]
};

const FONT_SCALE_RANGE = { min: 0.8, max: 2.2 };

const pick = (key, value) => {
    const allowed = THEME_OPTIONS[key].map(option => option.id);
    return allowed.includes(String(value)) ? String(value) : THEME_DEFAULTS[key];
};

/**
 * Fills in the defaults and drops anything unexpected. The accent is the only
 * free-text value, so it is checked against a plain hex colour - these end up
 * inside a style attribute.
 */
function normalizeTheme(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const scale = Number(input.fontScale);

    return {
        palette: pick('palette', input.palette),
        accent: /^#[0-9a-f]{6}$/i.test(String(input.accent || '')) ? String(input.accent).toLowerCase() : THEME_DEFAULTS.accent,
        font: pick('font', input.font),
        fontScale: Number.isFinite(scale)
            ? Math.min(FONT_SCALE_RANGE.max, Math.max(FONT_SCALE_RANGE.min, Math.round(scale * 100) / 100))
            : THEME_DEFAULTS.fontScale,
        titleCase: pick('titleCase', input.titleCase),
        optionColumns: pick('optionColumns', input.optionColumns),
        optionStyle: pick('optionStyle', input.optionStyle),
        showTimer: input.showTimer === undefined ? THEME_DEFAULTS.showTimer : !!input.showTimer,
        showProgress: input.showProgress === undefined ? THEME_DEFAULTS.showProgress : !!input.showProgress,
        corners: pick('corners', input.corners)
    };
}

module.exports = { THEME_DEFAULTS, THEME_OPTIONS, FONT_SCALE_RANGE, normalizeTheme };

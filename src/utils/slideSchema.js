/**
 * Shape of a quiz, in one place.
 *
 * The editor, the JSON import and the runtime all check against this, so a quiz
 * that saves is a quiz that plays. Errors block a save; warnings do not.
 */

const SLIDE_TYPES = ['title', 'question', 'check_answers', 'results'];

/**
 * `needsOptions` means the type cannot work without them; `optionsAllowed` means
 * they are optional. A hidden-image question works both ways: with options it is
 * a pick-one, without them the player types the answer.
 */
const QUESTION_TYPES = [
    { id: 'multiple_choice', label: 'Výber z možností', needsOptions: true, optionsAllowed: true, needsImage: false, needsAudio: false },
    { id: 'text', label: 'Napísaná odpoveď', needsOptions: false, optionsAllowed: false, needsImage: false, needsAudio: false },
    { id: 'image', label: 'Obrázok + možnosti', needsOptions: true, optionsAllowed: true, needsImage: true, needsAudio: false },
    { id: 'image_text', label: 'Obrázok + napísaná odpoveď', needsOptions: false, optionsAllowed: false, needsImage: true, needsAudio: false },
    { id: 'silhouette_image', label: 'Skrytý obrázok (odhalí sa)', needsOptions: false, optionsAllowed: true, needsImage: true, needsAudio: false },
    { id: 'audio', label: 'Zvuk + možnosti', needsOptions: true, optionsAllowed: true, needsImage: false, needsAudio: true }
];

/** True when players type the answer instead of picking an option. */
function isTypedQuestion(slide) {
    return !(Array.isArray(slide.options) && slide.options.length > 0);
}

const questionType = (id) => QUESTION_TYPES.find(type => type.id === id) || null;

function isNonEmptyString(value) {
    return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Cleans a slide up without changing its meaning: trims text, drops empty
 * options, coerces the time limit to a whole number of seconds.
 */
function normalizeSlide(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const slide = { ...raw };

    if (typeof slide.type === 'string') slide.type = slide.type.trim();
    ['content', 'question', 'correct_answer', 'explanation', 'image', 'reveal_image', 'audio', 'scope']
        .forEach(key => {
            if (typeof slide[key] === 'string') slide[key] = slide[key].trim();
            if (slide[key] === '') delete slide[key];
        });

    if (slide.type === 'question') {
        if (!slide.question_type) slide.question_type = 'multiple_choice';

        if (Array.isArray(slide.options)) {
            slide.options = slide.options
                .map(option => (typeof option === 'string' ? option.trim() : option))
                .filter(option => option !== '' && option !== null && option !== undefined);
            if (slide.options.length === 0) delete slide.options;
        }

        if (Array.isArray(slide.accepted_answers)) {
            slide.accepted_answers = slide.accepted_answers
                .map(answer => (typeof answer === 'string' ? answer.trim() : answer))
                .filter(isNonEmptyString);
            if (slide.accepted_answers.length === 0) delete slide.accepted_answers;
        }

        if (slide.time_limit !== undefined && slide.time_limit !== null && slide.time_limit !== '') {
            const seconds = Math.round(Number(slide.time_limit));
            if (Number.isFinite(seconds) && seconds > 0) {
                slide.time_limit = seconds;
            } else {
                delete slide.time_limit;
            }
        } else {
            delete slide.time_limit;
        }

        if (slide.audio_duration !== undefined) {
            const seconds = Math.round(Number(slide.audio_duration));
            if (Number.isFinite(seconds) && seconds > 0) {
                slide.audio_duration = seconds;
            } else {
                delete slide.audio_duration;
            }
        }
    }

    if (slide.type === 'check_answers' && slide.scope !== 'final') {
        slide.scope = 'round';
    }

    return slide;
}

/** Checks one slide. Returns { errors, warnings } as arrays of strings. */
function validateSlide(slide, { mediaExists = null } = {}) {
    const errors = [];
    const warnings = [];

    if (!slide || typeof slide !== 'object') {
        return { errors: ['Slide nie je objekt.'], warnings };
    }
    if (!SLIDE_TYPES.includes(slide.type)) {
        return { errors: [`Neznámy typ slidu "${slide.type}". Povolené: ${SLIDE_TYPES.join(', ')}.`], warnings };
    }

    if (slide.type === 'title') {
        if (!isNonEmptyString(slide.content)) errors.push('Titulný slide potrebuje text (content).');
    }

    if (slide.type === 'question') {
        const type = questionType(slide.question_type);

        if (!type) {
            errors.push(`Neznámy typ otázky "${slide.question_type}". Povolené: ${QUESTION_TYPES.map(t => t.id).join(', ')}.`);
        }
        if (!isNonEmptyString(slide.question) && !isNonEmptyString(slide.image)) {
            errors.push('Otázka potrebuje text otázky (alebo aspoň obrázok).');
        }
        if (!isNonEmptyString(slide.correct_answer)) {
            errors.push('Otázka potrebuje správnu odpoveď.');
        }

        const hasOptions = Array.isArray(slide.options) && slide.options.length > 0;

        if (type && type.needsOptions && (!hasOptions || slide.options.length < 2)) {
            errors.push('Tento typ otázky potrebuje aspoň 2 možnosti.');
        }

        if (hasOptions) {
            if (isNonEmptyString(slide.correct_answer) && !slide.options.includes(slide.correct_answer)) {
                errors.push(`Správna odpoveď "${slide.correct_answer}" nie je medzi možnosťami.`);
            }
            const unique = new Set(slide.options);
            if (unique.size !== slide.options.length) warnings.push('Niektoré možnosti sa opakujú.');
        }

        if (type && type.needsImage && !isNonEmptyString(slide.image)) {
            errors.push('Tento typ otázky potrebuje obrázok.');
        }
        if (type && type.needsAudio && !isNonEmptyString(slide.audio)) {
            errors.push('Tento typ otázky potrebuje zvukový súbor.');
        }

        if (type && !type.optionsAllowed && hasOptions) {
            warnings.push('Tento typ otázky možnosti nepoužíva - budú ignorované.');
        }
        if (slide.question_type !== 'silhouette_image' && isNonEmptyString(slide.reveal_image)) {
            warnings.push('reveal_image sa používa len pri type "silhouette_image".');
        }
        if (!slide.time_limit) {
            warnings.push('Otázka nemá časový limit - bude bez odpočtu.');
        }

        // Only local paths are checked; a full URL is assumed to be fine.
        if (typeof mediaExists === 'function') {
            ['image', 'reveal_image', 'audio'].forEach(key => {
                const value = slide[key];
                if (!isNonEmptyString(value) || /^https?:\/\//i.test(value)) return;
                if (!mediaExists(value)) warnings.push(`Súbor "${value}" sa nenašiel na disku.`);
            });
        }
    }

    if (slide.type === 'check_answers' && slide.scope && !['round', 'final'].includes(slide.scope)) {
        errors.push('check_answers.scope musí byť "round" alebo "final".');
    }

    return { errors, warnings };
}

/**
 * Validates a whole quiz. Returns the normalized slides plus any problems,
 * each tagged with the slide it came from.
 */
function validateSlides(rawSlides, options = {}) {
    if (!Array.isArray(rawSlides)) {
        return { valid: false, slides: [], errors: [{ index: -1, message: 'Kvíz musí byť JSON pole slidov.' }], warnings: [] };
    }

    const slides = [];
    const errors = [];
    const warnings = [];

    rawSlides.forEach((raw, index) => {
        const slide = normalizeSlide(raw);
        if (!slide) {
            errors.push({ index, message: 'Slide nie je objekt.' });
            return;
        }
        const result = validateSlide(slide, options);
        result.errors.forEach(message => errors.push({ index, message }));
        result.warnings.forEach(message => warnings.push({ index, message }));
        slides.push(slide);
    });

    if (slides.length === 0) {
        errors.push({ index: -1, message: 'Kvíz neobsahuje žiadne slidy.' });
    }

    return { valid: errors.length === 0, slides, errors, warnings };
}

module.exports = {
    SLIDE_TYPES,
    QUESTION_TYPES,
    isTypedQuestion,
    normalizeSlide,
    validateSlide,
    validateSlides
};

/**
 * Shared d6 pool mechanic for Zombicide Chronicles.
 *
 * Every roll classifies each die into one of three outcomes:
 *   - success     : the die meets the roll's success threshold
 *   - recoverable : a failure that can still be salvaged in play
 *   - failure     : a natural 1, always a hard failure
 *
 * Only the threshold changes between roll kinds:
 *   - action checks  → 6 (only a natural 6 succeeds)
 *   - weapon attacks → the weapon's accuracy
 *
 * Beyond the sixth die, every further die is a mastery die, which may be
 * rerolled once if it comes up 1. That is expressed as a separate dice term
 * carrying Foundry's `r1` modifier, so the reroll applies to the mastery dice
 * alone and shows up in the roll breakdown.
 */

export const DIE_OUTCOME = {
  SUCCESS: 'success',
  RECOVERABLE: 'recoverable',
  FAILURE: 'failure',
};

/** Only a natural 6 succeeds on an action check. */
export const ACTION_THRESHOLD = 6;

/** Dice past this many in a pool are mastery dice. */
export const MASTERY_THRESHOLD = 6;

/**
 * Split a pool into ordinary dice and mastery dice.
 * @param {number} size  Total dice being rolled.
 * @returns {{base: number, mastery: number}}
 */
export function masterySplit(size) {
  const mastery = Math.max(0, size - MASTERY_THRESHOLD);
  return { base: size - mastery, mastery };
}

/**
 * The dice expression for a pool, keeping mastery dice in their own term.
 * `r1` rerolls a 1 exactly once; Foundry's non-recursive reroll never rerolls
 * the replacement, which is what the rule asks for.
 * @param {number} size              Total dice being rolled.
 * @param {boolean} [masteryReroll]  Whether mastery dice reroll their 1s.
 * @returns {string}
 */
export function buildPoolFormula(size, masteryReroll = true) {
  const { base, mastery } = masterySplit(size);
  if (!mastery) return `${size}d6`;
  // The mastery dice stay in a second term even when not rerolling, so the
  // roll breakdown always shows how the pool was split.
  return `${base}d6 + ${mastery}d6${masteryReroll ? 'r1' : ''}`;
}

/**
 * Classify a single die result.
 * A natural 1 is always a hard failure, even if the threshold would allow it.
 * @param {number} result     The face value of the die.
 * @param {number} threshold  Minimum value counting as a success.
 * @returns {string} One of DIE_OUTCOME.
 */
export function classifyDie(result, threshold) {
  if (result === 1) return DIE_OUTCOME.FAILURE;
  if (result >= threshold) return DIE_OUTCOME.SUCCESS;
  return DIE_OUTCOME.RECOVERABLE;
}

/**
 * Tally the outcomes of an evaluated Roll.
 * @param {Roll} roll         An already evaluated Roll.
 * @param {number} threshold  Minimum value counting as a success.
 * @returns {{successes: number, recoverable: number, failures: number, threshold: number, faces: number[]}}
 */
export function analyzeDicePool(roll, threshold) {
  const faces = roll.dice
    .flatMap((die) => die.results.filter((r) => r.active))
    .map((r) => r.result);

  const tally = {
    successes: 0,
    recoverable: 0,
    failures: 0,
    threshold,
    faces,
    // Rerolled results are left in place but inactive, so they are not tallied
    rerolled: roll.dice.reduce(
      (n, die) => n + die.results.filter((r) => r.rerolled).length,
      0
    ),
  };

  for (const face of faces) {
    switch (classifyDie(face, threshold)) {
      case DIE_OUTCOME.SUCCESS:
        tally.successes++;
        break;
      case DIE_OUTCOME.RECOVERABLE:
        tally.recoverable++;
        break;
      default:
        tally.failures++;
    }
  }

  return tally;
}

/**
 * Build the chat flavor markup for a pool roll.
 * @param {object} options
 * @param {string} options.title     Main line (weapon or skill name, attribute…).
 * @param {string} [options.subtitle] Secondary line (threshold, attribute used…).
 * @param {object} options.tally     Result of analyzeDicePool.
 * @param {number} [options.mastery] How many of the dice were mastery dice.
 * @returns {string} HTML flavor text.
 */
export function formatRollFlavor({ title, subtitle, tally, mastery = 0 }) {
  const cell = (kind, key, count) => `
    <div class="tally ${kind}">
      <span class="tally-count">${count}</span>
      <span class="tally-label">${game.i18n.localize(key)}</span>
    </div>`;

  const masteryNote = mastery
    ? `<div class="roll-mastery">${game.i18n.format('ZOMBICIDE.Mastery.Note', {
        count: mastery,
      })}${
        tally.rerolled
          ? ` · ${game.i18n.format('ZOMBICIDE.Mastery.Rerolled', {
              count: tally.rerolled,
            })}`
          : ''
      }</div>`
    : '';

  const forcedNote = tally.forced
    ? `<div class="roll-forced">${game.i18n.format('ZOMBICIDE.Forced.Note', {
        count: tally.forced,
      })}</div>`
    : '';

  return `
    <div class="zombicide-roll">
      <div class="roll-title">${title}</div>
      ${subtitle ? `<div class="roll-subtitle">${subtitle}</div>` : ''}
      <div class="roll-tally">
        ${cell('success', 'ZOMBICIDE.Roll.Successes', tally.successes)}
        ${cell('recoverable', 'ZOMBICIDE.Roll.Recoverable', tally.recoverable)}
        ${cell('failure', 'ZOMBICIDE.Roll.Failures', tally.failures)}
      </div>
      ${forcedNote}
      ${masteryNote}
    </div>`;
}

/** A pool never drops below a single die, however harsh the modifier. */
export const MIN_POOL = 1;

/**
 * Apply a modifier to a base pool, floored at MIN_POOL.
 * @param {number} pool
 * @param {number} modifier
 * @returns {number}
 */
export function effectivePool(pool, modifier = 0) {
  return Math.max(MIN_POOL, (pool || 0) + modifier);
}

/**
 * "+2" / "−1", using a typographic minus.
 * @param {number} value
 * @returns {string}
 */
export function formatSigned(value) {
  return `${value > 0 ? '+' : '−'}${Math.abs(value)}`;
}

/**
 * "5 − 2 = 3d6", or just "5d6" when unmodified.
 * @param {number} pool
 * @param {number} modifier
 * @returns {string}
 */
function formatPool(pool, modifier) {
  const size = effectivePool(pool, modifier);
  if (!modifier) return `${size}d6`;
  const sign = modifier > 0 ? '+' : '−';
  return `${pool} ${sign} ${Math.abs(modifier)} = ${size}d6`;
}

/**
 * Describe where an action's pool comes from, for the roll card's subtitle.
 * "Muscles + Combat · Favorisée +1", or with the action named in front.
 * @param {object} action            A derived action from the survivor model.
 * @param {object} [options]
 * @param {boolean} [options.withName] Prefix with the action's own name.
 * @returns {string}
 */
export function describeActionPool(action, { withName = false } = {}) {
  const stats = `${action.attributeLabel} + ${action.aptitudeLabel}`;
  const parts = [withName ? `${action.label} (${stats})` : stats];

  if (action.favouredBonus) {
    parts.push(
      `${game.i18n.localize('ZOMBICIDE.Favoured.Label')} ${formatSigned(action.favouredBonus)}`
    );
  }

  return parts.join(' · ');
}

/**
 * Ask the player how many dice to add or remove before rolling.
 * @param {object} options
 * @param {string} options.title     Dialog title.
 * @param {string} [options.context] What is being rolled ("Fight (Muscle + Combat)").
 * @param {number} options.pool      Base pool, before any modifier.
 * @param {number} options.threshold Success threshold, shown for reference.
 * @returns {Promise<{modifier: number, masteryReroll: boolean}|null>}
 *          The player's choices, or null if the dialog was dismissed.
 */
export async function promptPoolModifier({ title, context, pool, threshold }) {
  const content = await foundry.applications.handlebars.renderTemplate(
    'systems/zombicide-chronicles/templates/dialog/roll-modifier.hbs',
    { context, pool, threshold }
  );

  const readChoices = (root) => ({
    modifier: Number.parseInt(root.querySelector('[name="modifier"]')?.value, 10) || 0,
    masteryReroll: root.querySelector('[name="masteryReroll"]')?.checked ?? true,
  });

  // The roll button resolves to the choices object; dismissing resolves to null
  // and cancel to its own action name, so anything else is a refusal.
  const result = await foundry.applications.api.DialogV2.wait({
    window: { title },
    classes: ['zombicide', 'roll-modifier-dialog'],
    content,
    buttons: [
      {
        action: 'roll',
        label: 'ZOMBICIDE.Dialog.Roll',
        icon: 'fa-solid fa-dice-d6',
        default: true,
        callback: (_event, button) => readChoices(button.form),
      },
      {
        action: 'cancel',
        label: 'ZOMBICIDE.Dialog.Cancel',
        icon: 'fa-solid fa-xmark',
      },
    ],
    render: (_event, dialog) => {
      const root = dialog.element;
      const input = root.querySelector('[name="modifier"]');
      const total = root.querySelector('.total-pool');
      const masteryBlock = root.querySelector('.mastery-block');
      const masteryCount = root.querySelector('.mastery-count');

      const refresh = () => {
        const size = effectivePool(pool, readChoices(root).modifier);
        const { mastery } = masterySplit(size);

        total.textContent = `${size}d6`;

        // Mastery dice only exist past the sixth, so the whole block is
        // irrelevant until the pool crosses that line.
        masteryBlock.hidden = mastery === 0;
        if (mastery) {
          masteryCount.textContent = game.i18n.format('ZOMBICIDE.Mastery.Note', {
            count: mastery,
          });
        }
      };

      for (const stepper of root.querySelectorAll('[data-step]')) {
        stepper.addEventListener('click', () => {
          input.value = readChoices(root).modifier + Number(stepper.dataset.step);
          refresh();
        });
      }

      input.addEventListener('input', refresh);
      refresh();
    },
  });

  return result && typeof result === 'object' ? result : null;
}

/**
 * Turn recoverable results into successes, one stress per die.
 * Pure: returns an amended copy, so the original tally stays intact.
 * The count is clamped to what is actually available on both sides — there can
 * be no more forced successes than recoverable dice, nor than stress to spend.
 * @param {object} tally      Result of analyzeDicePool.
 * @param {number} count      Dice the player wants to force.
 * @param {number} [available] Stress the character can spend.
 * @returns {object} An amended tally carrying a `forced` count.
 */
export function applyForcedSuccesses(tally, count, available = Infinity) {
  const forced = Math.max(0, Math.min(count, tally.recoverable, available));

  return {
    ...tally,
    successes: tally.successes + forced,
    recoverable: tally.recoverable - forced,
    forced,
  };
}

/**
 * Ask how many recoverable dice to force into successes.
 * @param {object} options
 * @param {string} options.title      Dialog title.
 * @param {object} options.tally      Result of analyzeDicePool.
 * @param {number} options.stress     Stress the character has left to spend.
 * @returns {Promise<number>} Dice to force; 0 if declined or dismissed.
 */
export async function promptForcedSuccesses({ title, tally, stress }) {
  const max = Math.min(tally.recoverable, stress);
  if (max <= 0) return 0;

  const content = await foundry.applications.handlebars.renderTemplate(
    'systems/zombicide-chronicles/templates/dialog/force-successes.hbs',
    { tally, stress, max, faces: tally.faces.join(' · ') }
  );

  const readCount = (root) => {
    const raw = Number.parseInt(root.querySelector('[name="forced"]')?.value, 10) || 0;
    return Math.max(0, Math.min(raw, max));
  };

  const result = await foundry.applications.api.DialogV2.wait({
    window: { title },
    classes: ['zombicide', 'force-successes-dialog'],
    content,
    buttons: [
      {
        action: 'force',
        label: 'ZOMBICIDE.Forced.Confirm',
        icon: 'fa-solid fa-bolt',
        default: true,
        callback: (_event, button) => readCount(button.form),
      },
      {
        action: 'none',
        label: 'ZOMBICIDE.Forced.Decline',
        icon: 'fa-solid fa-xmark',
      },
    ],
    render: (_event, dialog) => {
      const root = dialog.element;
      const input = root.querySelector('[name="forced"]');
      const cost = root.querySelector('.forced-cost');
      const left = root.querySelector('.forced-remaining');

      const refresh = () => {
        const count = readCount(root);
        input.value = count; // clamp is visible, not just enforced on submit
        cost.textContent = count;
        left.textContent = stress - count;
      };

      for (const stepper of root.querySelectorAll('[data-step]')) {
        stepper.addEventListener('click', () => {
          input.value = readCount(root) + Number(stepper.dataset.step);
          refresh();
        });
      }

      input.addEventListener('input', refresh);
      refresh();
    },
  });

  return typeof result === 'number' ? result : 0;
}

/**
 * "Muscles + Combat · 5 + 1 = 6d6 · ≥6" — the roll card's secondary line.
 * @param {object} options
 * @param {string} [options.context]
 * @param {number} options.pool
 * @param {number} options.modifier
 * @param {number} options.threshold
 * @returns {string}
 */
export function buildSubtitle({ context, pool, modifier, threshold }) {
  return [context, formatPool(pool, modifier), `≥${threshold}`]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Roll a d6 pool and classify it, without posting anything.
 * Split out from rollDicePool so a caller can inspect — and amend — the tally
 * before it reaches chat, which is what forcing successes needs.
 * @param {object} options
 * @param {number} options.pool
 * @param {number} [options.modifier]
 * @param {boolean} [options.masteryReroll]
 * @param {number} options.threshold
 * @returns {Promise<{roll: Roll, tally: object, mastery: number, size: number}>}
 */
export async function rollPool({
  pool,
  modifier = 0,
  masteryReroll = true,
  threshold,
}) {
  const size = effectivePool(pool, modifier);
  const { mastery } = masterySplit(size);

  const roll = new Roll(buildPoolFormula(size, masteryReroll));
  await roll.evaluate();

  return { roll, tally: analyzeDicePool(roll, threshold), mastery, size };
}

/**
 * Post an evaluated pool roll to chat.
 * @param {object} options
 * @param {Roll} options.roll
 * @param {object} options.tally
 * @param {string} options.title
 * @param {string} [options.subtitle]
 * @param {number} [options.mastery]
 * @param {object} options.speaker
 * @returns {Promise<ChatMessage>}
 */
export async function postPoolResult({
  roll,
  tally,
  title,
  subtitle,
  mastery = 0,
  speaker,
}) {
  // No message mode is passed: toMessage falls back to the user's current
  // chat mode, which is what the roll-mode selector in the chat bar sets.
  return roll.toMessage({
    speaker,
    flavor: formatRollFlavor({ title, subtitle, tally, mastery }),
  });
}

/**
 * Roll a d6 pool, classify it, and post the result to chat.
 * @param {object} options
 * @param {number} options.pool       Base number of d6, before the modifier.
 * @param {number} [options.modifier] Dice added (+) or removed (−) by the player.
 * @param {boolean} [options.masteryReroll] Whether mastery dice reroll their 1s.
 * @param {number} options.threshold  Minimum value counting as a success.
 * @param {string} options.title      Main flavor line.
 * @param {string} [options.context]  What is being rolled; the pool maths and
 *                                    threshold are appended to it.
 * @param {object} options.speaker    ChatMessage speaker data.
 * @returns {Promise<{roll: Roll, tally: object}>}
 */
export async function rollDicePool({
  pool,
  modifier = 0,
  masteryReroll = true,
  threshold,
  title,
  context,
  speaker,
}) {
  const { roll, tally, mastery } = await rollPool({
    pool,
    modifier,
    masteryReroll,
    threshold,
  });

  await postPoolResult({
    roll,
    tally,
    mastery,
    title,
    subtitle: buildSubtitle({ context, pool, modifier, threshold }),
    speaker,
  });

  return { roll, tally };
}

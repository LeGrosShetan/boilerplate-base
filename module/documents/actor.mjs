import { promptForcedSuccesses, applyForcedSuccesses } from '../helpers/dice.mjs';

/**
 * Extend the base Actor document for Zombicide Chronicles.
 *
 * Data preparation lives in the data models (module/data/actor-*.mjs), so this
 * class deliberately does not override prepareData, prepareBaseData or
 * prepareDerivedData: the base implementations do real initialisation work and
 * silently swallowing them breaks Active Effect application.
 *
 * @extends {Actor}
 */
export class ZombicideActor extends Actor {
  /**
   * Health and stress are spent downward from a capacity derived from the
   * attributes, so a survivor starts full. A schema `initial` cannot express
   * that: the maxima are not known until the attributes are.
   * @inheritDoc
   */
  async _preCreate(data, options, user) {
    const allowed = await super._preCreate(data, options, user);
    if (allowed === false) return false;
    if (this.type !== 'survivor') return;

    const seed = {};
    // Only fill what the caller left unset, so duplicating or importing an
    // actor keeps the values it came with.
    for (const pool of ['health', 'stress']) {
      const max = this.system[pool]?.max;
      if (max === undefined) continue;
      if (data.system?.[pool]?.value === undefined) seed[`system.${pool}.value`] = max;
    }

    if (Object.keys(seed).length) this.updateSource(seed);
  }

  /**
   * Offer to turn recoverable dice into successes at one stress each, and
   * spend the stress if the player takes it. Lives here rather than on a sheet
   * because the actor owns the stress that pays for it.
   * @param {object} tally  Result of the roll.
   * @param {string} title  Roll title, reused for the dialog.
   * @returns {Promise<object>} The tally to post: amended, or the original.
   */
  async forceSuccesses(tally, title) {
    const stress = this.system.stress?.value ?? 0;

    const count = await promptForcedSuccesses({ title, tally, stress });
    if (count <= 0) return tally;

    // Stress is read again: the dialog may have been open a while, and
    // nothing stops the value changing in the meantime.
    const current = this.system.stress?.value ?? 0;
    const final = applyForcedSuccesses(tally, count, current);
    if (!final.forced) return tally;

    await this.update({ 'system.stress.value': current - final.forced });

    return final;
  }

  /**
   * Return roll data as a shallow copy, so callers that annotate it — item roll
   * data nests the actor's under `actor` — cannot mutate the live data model.
   * @override
   */
  getRollData() {
    return { ...this.system };
  }
}

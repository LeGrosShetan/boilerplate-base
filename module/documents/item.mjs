import {
  rollPool,
  postPoolResult,
  buildSubtitle,
  promptPoolModifier,
  describeActionPool,
  formatSigned,
} from '../helpers/dice.mjs';

/**
 * Extend the basic Item for Zombicide Chronicles.
 * @extends {Item}
 */
export class ZombicideItem extends Item {
  /** @override */
  getRollData() {
    const rollData = { ...this.system };
    if (!this.actor) return rollData;
    rollData.actor = this.actor.getRollData();
    return rollData;
  }

  /**
   * Handle clickable items.
   * Weapons roll their attack action against the weapon's accuracy.
   * Everything else — skills included — just posts its description to chat.
   * @param {object} [options]
   * @param {boolean} [options.skipDialog] Roll without prompting for a modifier.
   */
  async roll({ skipDialog = false } = {}) {
    const actor = this.actor;
    const speaker = ChatMessage.getSpeaker({ actor });

    if (actor && this.type === 'weapon' && this._linkedAction) {
      return this._rollWeaponAttack(speaker, skipDialog);
    }

    return this._postDescription(speaker);
  }

  /**
   * The derived action this weapon attacks with, if the owner has one.
   * @returns {object|undefined}
   * @private
   */
  get _linkedAction() {
    const key = this.system.linkedAction;
    if (!key) return undefined;
    return this.actor?.system?.actions?.[key];
  }

  /**
   * Attack roll: the linked action's pool plus the weapon's own dice, with each
   * die ≥ accuracy counting as a hit. The weapon's dice are part of the base
   * pool, so the situational modifier from the dialog applies on top of them.
   * @private
   */
  async _rollWeaponAttack(speaker, skipDialog = false) {
    const action = this._linkedAction;
    const diceBonus = this.system.diceBonus ?? 0;
    const pool = Math.max(0, action.pool + diceBonus);
    const threshold = this.system.accuracy ?? 4;
    const title = `${game.i18n.localize('ZOMBICIDE.Roll.Attack')} — ${this.name}`;

    const parts = [describeActionPool(action, { withName: true })];
    if (diceBonus) {
      parts.push(
        `${game.i18n.localize('ZOMBICIDE.Weapon.DiceBonus')} ${formatSigned(diceBonus)}`
      );
    }
    const context = parts.join(' · ');

    let choices = { modifier: 0, masteryReroll: true };
    if (!skipDialog) {
      const chosen = await promptPoolModifier({ title, context, pool, threshold });
      if (!chosen) return;
      choices = chosen;
    }

    // Rolled, then offered for conversion, then posted: the player has to see
    // the dice before deciding whether to spend stress on them.
    const { roll, tally, mastery } = await rollPool({
      pool,
      ...choices,
      threshold,
    });

    const final = skipDialog
      ? tally
      : await this.actor.forceSuccesses(tally, title);

    return postPoolResult({
      roll,
      tally: final,
      mastery,
      title,
      subtitle: buildSubtitle({
        context,
        pool,
        modifier: choices.modifier,
        threshold,
      }),
      speaker,
    });
  }

  /**
   * Post the item's description to chat. This is how skills are "used": they
   * carry rules text rather than a roll.
   * @private
   */
  async _postDescription(speaker) {
    const typeLabel = game.i18n.localize(`TYPES.Item.${this.type}`);
    const { TextEditor } = foundry.applications.ux;

    return ChatMessage.create({
      speaker,
      flavor: `[${typeLabel}] ${this.name}`,
      content: await TextEditor.implementation.enrichHTML(
        this.system.description ?? '',
        { rollData: this.getRollData(), relativeTo: this }
      ),
    });
  }
}

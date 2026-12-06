import {
  onManageActiveEffect,
  prepareActiveEffectCategories,
} from '../helpers/effects.mjs';
import {
  rollPool,
  postPoolResult,
  buildSubtitle,
  promptPoolModifier,
  promptForcedSuccesses,
  applyForcedSuccesses,
  describeActionPool,
  ACTION_THRESHOLD,
} from '../helpers/dice.mjs';

/**
 * Extend the basic ActorSheet for Zombicide Chronicles.
 * @extends {foundry.appv1.sheets.ActorSheet}
 */
export class ZombicideActorSheet extends foundry.appv1.sheets.ActorSheet {
  /** @override */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      classes: ['zombicide', 'sheet', 'actor'],
      width: 600,
      height: 600,
      tabs: [
        {
          navSelector: '.sheet-tabs',
          contentSelector: '.sheet-body',
          initial: 'skills',
        },
      ],
    });
  }

  /** @override */
  get template() {
    return `systems/zombicide-chronicles/templates/actor/actor-${this.actor.type}-sheet.hbs`;
  }

  /** @override */
  async getData() {
    const context = super.getData();
    const actorData = this.document.toObject(false);

    context.system = actorData.system;
    context.flags = actorData.flags;
    context.config = CONFIG.ZOMBICIDE;

    if (actorData.type === 'survivor') {
      this._prepareItems(context);
      this._prepareSurvivorData(context);
    }

    if (actorData.type === 'zombie') {
      this._prepareItems(context);
    }

    context.enrichedBiography = await foundry.applications.ux.TextEditor.implementation.enrichHTML(
      this.actor.system.biography,
      {
        secrets: this.document.isOwner,
        rollData: this.actor.getRollData(),
        relativeTo: this.actor,
      }
    );

    context.effects = prepareActiveEffectCategories(
      this.actor.allApplicableEffects()
    );

    return context;
  }

  /**
   * Expose derived values to the template. `toObject()` only serialises schema
   * fields, so anything computed in prepareDerivedData() has to be added here.
   * @param {object} context
   */
  _prepareSurvivorData(context) {
    const system = this.actor.system;

    context.dangerLevel = system.dangerLevel;
    context.dangerLevelLabel = system.dangerLevelLabel;

    // Columns drive the cell order below, so the grid can never misalign.
    const attributeKeys = Object.keys(CONFIG.ZOMBICIDE.attributes);

    context.attributeColumns = attributeKeys.map((key) => ({
      key,
      group: 'attributes',
      label: system.attributes[key].label,
      value: system.attributes[key].value,
      favoured: system.attributes[key].favoured,
    }));

    context.actionMatrix = Object.entries(CONFIG.ZOMBICIDE.actionMatrix).map(
      ([aptitudeKey, row]) => ({
        key: aptitudeKey,
        group: 'aptitudes',
        label: system.aptitudes[aptitudeKey].label,
        value: system.aptitudes[aptitudeKey].value,
        favoured: system.aptitudes[aptitudeKey].favoured,
        cells: attributeKeys.map((attributeKey) => system.actions[row[attributeKey]]),
      })
    );
  }

  /**
   * Organize and classify Items for Actor sheets.
   * @param {object} context
   */
  _prepareItems(context) {
    const weapons = [];
    const equipment = [];
    const skills = [];

    for (let i of context.items) {
      i.img = i.img || Item.DEFAULT_ICON;
      if (i.type === 'weapon') weapons.push(i);
      else if (i.type === 'equipment') equipment.push(i);
      else if (i.type === 'skill') skills.push(i);
    }

    context.weapons = weapons;
    context.equipment = equipment;
    context.skills = skills;
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    html.on('click', '.item-edit', (ev) => {
      const li = $(ev.currentTarget).parents('.item');
      const item = this.actor.items.get(li.data('itemId'));
      item.sheet.render(true);
    });

    if (!this.isEditable) return;

    html.on('click', '.item-create', this._onItemCreate.bind(this));

    html.on('click', '.item-delete', (ev) => {
      const li = $(ev.currentTarget).parents('.item');
      const item = this.actor.items.get(li.data('itemId'));
      item.delete();
      li.slideUp(200, () => this.render(false));
    });

    html.on('click', '.effect-control', (ev) => {
      const row = ev.currentTarget.closest('li');
      const document =
        row.dataset.parentId === this.actor.id
          ? this.actor
          : this.actor.items.get(row.dataset.parentId);
      onManageActiveEffect(ev, document);
    });

    html.on('click', '.rollable', this._onRoll.bind(this));

    // Right-click toggles favoured status, on stats and on actions alike
    html.on('contextmenu', '[data-favour-group]', this._onToggleFavouredStat.bind(this));
    html.on('contextmenu', '.action-cell', this._onToggleFavouredAction.bind(this));

    if (this.actor.isOwner) {
      let handler = (ev) => this._onDragStart(ev);
      html.find('li.item').each((i, li) => {
        if (li.classList.contains('inventory-header')) return;
        li.setAttribute('draggable', true);
        li.addEventListener('dragstart', handler, false);
      });
    }
  }

  /**
   * Toggle the favoured flag on an attribute or an aptitude.
   * Favouring a stat is what entitles the survivor to favour the actions that
   * derive from it; the rules leave enforcing that to the table, so nothing
   * here prevents favouring an action whose stats are not favoured.
   * @param {Event} event
   */
  async _onToggleFavouredStat(event) {
    event.preventDefault();
    const { favourGroup: group, favourKey: key } = event.currentTarget.dataset;
    const current = this.actor.system[group]?.[key]?.favoured;
    if (current === undefined) return;

    return this.actor.update({
      [`system.${group}.${key}.favoured`]: !current,
    });
  }

  /**
   * Toggle the favoured flag on one of the 18 actions.
   * Actions store no points, so the flag lives in a set of action keys.
   * @param {Event} event
   */
  async _onToggleFavouredAction(event) {
    event.preventDefault();
    const key = event.currentTarget.dataset.action;
    if (!key) return;

    const favoured = new Set(this.actor.system.favouredActions);
    if (favoured.has(key)) favoured.delete(key);
    else favoured.add(key);

    return this.actor.update({ 'system.favouredActions': [...favoured] });
  }

  async _onItemCreate(event) {
    event.preventDefault();
    const header = event.currentTarget;
    const { type, ...system } = header.dataset;

    return Item.create(
      {
        name: game.i18n.format('ZOMBICIDE.Item.New', {
          type: game.i18n.localize(`TYPES.Item.${type}`),
        }),
        type,
        system,
      },
      { parent: this.actor }
    );
  }

  async _onRoll(event) {
    event.preventDefault();
    const element = event.currentTarget;
    const dataset = element.dataset;

    // Shift-click rolls straight away, skipping the modifier dialog.
    const skipDialog = event.shiftKey;

    if (dataset.rollType) {
      if (dataset.rollType === 'item') {
        const itemId = element.closest('.item').dataset.itemId;
        const item = this.actor.items.get(itemId);
        if (item) return item.roll({ skipDialog });
      }
    }

    // Action checks roll attribute + aptitude; only a natural 6 succeeds.
    if (dataset.action) {
      const action = this.actor.system.actions?.[dataset.action];
      if (!action) return;

      const title = `${game.i18n.localize('ZOMBICIDE.Roll.ActionCheck')} — ${action.label}`;
      const context = describeActionPool(action);

      let choices = { modifier: 0, masteryReroll: true };
      if (!skipDialog) {
        const chosen = await promptPoolModifier({
          title,
          context,
          pool: action.pool,
          threshold: ACTION_THRESHOLD,
        });
        if (!chosen) return;
        choices = chosen;
      }

      // Rolled, then offered for conversion, then posted: the player has to
      // see the dice before deciding whether to spend stress on them.
      const { roll, tally, mastery } = await rollPool({
        pool: action.pool,
        ...choices,
        threshold: ACTION_THRESHOLD,
      });

      const final = skipDialog
        ? tally
        : await this._forceSuccesses(tally, title);

      return postPoolResult({
        roll,
        tally: final,
        mastery,
        title,
        subtitle: buildSubtitle({
          context,
          pool: action.pool,
          modifier: choices.modifier,
          threshold: ACTION_THRESHOLD,
        }),
        speaker: ChatMessage.getSpeaker({ actor: this.actor }),
      });
    }
  }

  /**
   * Offer to turn recoverable dice into successes at one stress each, and
   * spend the stress if the player takes it.
   * @param {object} tally  Result of the roll.
   * @param {string} title  Roll title, reused for the dialog.
   * @returns {Promise<object>} The tally to post.
   * @private
   */
  async _forceSuccesses(tally, title) {
    const stress = this.actor.system.stress?.value ?? 0;

    const count = await promptForcedSuccesses({ title, tally, stress });
    if (count <= 0) return tally;

    // Clamp against stress read a second time: the dialog was open for a
    // while, and nothing stops stress changing in the meantime.
    const current = this.actor.system.stress?.value ?? 0;
    const final = applyForcedSuccesses(tally, count, current);
    if (!final.forced) return tally;

    await this.actor.update({
      'system.stress.value': current - final.forced,
    });

    return final;
  }
}

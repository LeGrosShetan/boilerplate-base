import ZombicideActorBase from './base-actor.mjs';
import { ZOMBICIDE } from '../helpers/config.mjs';

/**
 * Danger level brackets, highest first so the first match wins:
 *   0–6 blue · 7–18 yellow · 19–42 orange · 43+ red
 */
const DANGER_THRESHOLDS = [
  { level: 'red', min: 43 },
  { level: 'orange', min: 19 },
  { level: 'yellow', min: 7 },
  { level: 'blue', min: 0 },
];

/**
 * The danger level a survivor's adrenaline puts them in.
 * @param {number} adrenaline
 * @returns {string} One of the danger level keys.
 */
export function dangerLevelFor(adrenaline) {
  return DANGER_THRESHOLDS.find((b) => adrenaline >= b.min)?.level ?? 'blue';
}

/** Dice a favoured action adds to its pool. */
const FAVOURED_BONUS = 1;

export default class SurvivorData extends ZombicideActorBase {
  static defineSchema() {
    const fields = foundry.data.fields;
    const int = { required: true, nullable: false, integer: true };
    const schema = super.defineSchema();

    // Adrenaline rises during play and dictates the danger level
    schema.adrenaline = new fields.NumberField({ ...int, initial: 0, min: 0 });

    // Experience is the long-term progression counter, spent between games
    schema.experience = new fields.NumberField({ ...int, initial: 0, min: 0 });

    // max is always recomputed in prepareDerivedData; it is kept in the schema
    // so Foundry lists stress as a token bar candidate.
    schema.stress = new fields.SchemaField({
      value: new fields.NumberField({ ...int, initial: 0, min: 0 }),
      max: new fields.NumberField({ ...int, initial: 0 }),
    });

    // A rated stat, which may also be flagged as favoured. Favouring an
    // attribute or aptitude is what entitles a survivor to favour the actions
    // that derive from it; it grants no bonus of its own.
    const stat = (initial, min) =>
      new fields.SchemaField({
        value: new fields.NumberField({ ...int, initial, min }),
        favoured: new fields.BooleanField({ required: true, initial: false }),
      });

    // The two halves of every action pool. Both are generated from the config
    // so the schema cannot drift from the action matrix.
    schema.attributes = new fields.SchemaField(
      Object.fromEntries(
        Object.keys(ZOMBICIDE.attributes).map((key) => [key, stat(3, 1)])
      )
    );

    schema.aptitudes = new fields.SchemaField(
      Object.fromEntries(
        Object.keys(ZOMBICIDE.aptitudes).map((key) => [key, stat(1, 0)])
      )
    );

    // Actions hold no points, so their favoured flag is the only thing worth
    // storing about them: the keys of the actions the survivor has favoured.
    schema.favouredActions = new fields.SetField(
      new fields.StringField({ blank: false }),
      { initial: [] }
    );

    return schema;
  }

  prepareDerivedData() {
    // Health and stress capacities are dictated by the attributes
    const { muscles, cerveau, tripes } = this.attributes;
    this.health.max = muscles.value + tripes.value;
    this.stress.max = (cerveau.value + tripes.value) * 2;

    // Both are spent downward, so a stored value above a shrunken capacity is
    // incoherent. Clamping here rather than in the database keeps it
    // non-destructive: raise the attribute again and the value comes back.
    for (const pool of [this.health, this.stress]) {
      pool.value = Math.clamp(pool.value, 0, pool.max);
    }

    // Derive the current danger level from adrenaline
    this.dangerLevel = dangerLevelFor(this.adrenaline);
    this.dangerLevelLabel = game.i18n.localize(
      `ZOMBICIDE.DangerLevel.${this.dangerLevel.capitalize()}`
    );

    // Localize attribute and aptitude labels
    for (const key of Object.keys(this.attributes)) {
      this.attributes[key].label = game.i18n.localize(
        `ZOMBICIDE.Attribute.${key.capitalize()}`
      );
    }
    for (const key of Object.keys(this.aptitudes)) {
      this.aptitudes[key].label = game.i18n.localize(ZOMBICIDE.aptitudes[key]);
    }

    this.actions = this.#deriveActions();
  }

  /**
   * Build the 18 actions from the aptitude × attribute grid. An action holds no
   * points of its own: its pool is the sum of the two stats it sits between.
   * @returns {Object<string, object>} Action key → derived action data.
   */
  #deriveActions() {
    const actions = {};

    for (const [key, def] of Object.entries(ZOMBICIDE.actions)) {
      const attribute = this.attributes[def.attribute];
      const aptitude = this.aptitudes[def.aptitude];
      const favoured = this.favouredActions.has(key);
      const basePool = attribute.value + aptitude.value;

      actions[key] = {
        key,
        attribute: def.attribute,
        aptitude: def.aptitude,
        label: game.i18n.localize(def.labelKey),
        attributeLabel: attribute.label,
        aptitudeLabel: aptitude.label,
        favoured,
        // Carried on the action so roll cards can show the bonus without
        // reaching back into the data model for the constant.
        favouredBonus: favoured ? FAVOURED_BONUS : 0,
        basePool,
        pool: basePool + (favoured ? FAVOURED_BONUS : 0),
      };
    }

    return actions;
  }
}

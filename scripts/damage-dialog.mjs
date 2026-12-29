import {MODULE_ID, EFFECTS_ID} from "./data.mjs";
import {t} from "./i18n.mjs";

async function damageTargets(data, region) {
  return (await Promise.all(data.targetUuids.map(uuid => fromUuid(uuid))))
    .filter(target => target?.parent?.id === region.parent.id);
}

// Queries carry an already prepared roll from the authoritative GM. Do not
// dispatch the region event again on the recipient, which would duplicate it.
export async function handleDamageDialog(data, {user: sender}) {
  if (!sender?.isGM) throw new Error(t("swade-better-templates.UI.OnlyaGMmayrequesta_f517f7bab5"));
  const region = await fromUuid(data.regionUuid);
  const managed = region?.getFlag(MODULE_ID, "managed");
  if (!managed || !game.user.isGM && managed.ownerId !== game.user.id) return null;
  const [actor, item, token, targets] = await Promise.all([
    fromUuid(data.actorUuid), data.itemUuid ? fromUuid(data.itemUuid) : null,
    data.tokenUuid ? fromUuid(data.tokenUuid) : null, damageTargets(data, region)
  ]);
  if (!actor) return null;
  if (canvas.ready && canvas.scene.id === region.parent.id) canvas.tokens.setTargets(targets.map(target => target.id));
  const roll = Roll.fromData(data.roll);
  const api = game.modules.get(EFFECTS_ID)?.active ? game.modules.get(EFFECTS_ID).api : null;
  const inline = Boolean(data.inlineMessageId);
  if (inline) {
    // Better Effects stores deferred rules against the actual first term in a
    // WeakMap. Restore that registration after reconstructing the roll.
    api?.tagRoll?.(roll, roll.options[EFFECTS_ID]?.roll ?? [],
      {actor, item, token, targetUuids: data.targetUuids, deferDamage: true, inlineDamage: true, powerTrappings: managed.powerTrappings,
        excludedDamageTypes: data.excludedDamageTypes, sourceFlags: []});
  }
  const marker = foundry.utils.randomID();
  // SWADE's dialog rebuilds from terms without passing the original Roll.options.
  if (roll.terms[0]) roll.terms[0].options.sbtDamageDialog = marker;
  const hook = !inline ? Hooks.on("preCreateChatMessage", message => {
    if (!message.rolls.some(result => result.terms[0]?.options.sbtDamageDialog === marker)) return;
    const existing = message.toObject().flags ?? {};
    const flags = foundry.utils.mergeObject(existing, data.flags, {inplace: false});
    // Keep Better Effects' own final context, including its notes and snapshots.
    if (existing[EFFECTS_ID]?.context) flags[EFFECTS_ID].context = existing[EFFECTS_ID].context;
    message.updateSource({flags});
  }) : null;
  let mode = data.messageMode;
  const modeHook = !inline && mode ? Hooks.on("renderApplicationV2", (app, html) => {
    if (app.ctx?.roll !== roll) return;
    const select = html.querySelector("#messageMode");
    if (!select) return;
    select.value = mode;
    select.addEventListener("change", () => { mode = select.value; });
  }) : null;
  try {
    const result = await game.swade.RollDialog.asPromise({roll, actor, item,
      mods: [], ap: roll.ap, isHeavyWeapon: roll.isHeavyWeapon,
      speaker: ChatMessage.getSpeaker({actor, token}), flavor: data.flavor, title: data.title});
    if (!result) return null;
    if (inline && !game.user.isGM) return {total: result.total, roll: result.toJSON()};
    const card = inline ? game.messages.get(data.inlineMessageId) : null;
    if (card) await api?.saveTemplateDamage?.(card, result, targets, data.inlineLabel);
    return {total: result.total};
  } finally {
    if (hook !== null) Hooks.off("preCreateChatMessage", hook);
    if (modeHook !== null) Hooks.off("renderApplicationV2", modeHook);
  }
}

export async function requestDamageDialog(data, owner) {
  const recipient = owner?.active ? owner : game.user;
  if (recipient.id === game.user.id) return handleDamageDialog(data, {user: game.user});
  const result = await recipient.query(`${MODULE_ID}.damageDialog`, data, {timeout: 120000});
  if (result?.roll && data.inlineMessageId && game.user.isGM) {
    const [region, card] = [await fromUuid(data.regionUuid), game.messages.get(data.inlineMessageId)];
    const api = game.modules.get(EFFECTS_ID)?.api;
    if (region && card && api?.saveTemplateDamage)
      await api.saveTemplateDamage(card, Roll.fromData(result.roll), await damageTargets(data, region), data.inlineLabel);
  }
  return result;
}

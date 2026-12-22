import {t as sbsI18n} from "./i18n.mjs";
import {MODULE_ID, SUPPORTED_TYPES, SHAPES, shapeButtonLabel, itemTemplatePath, itemTemplateSelected, readAutomation, readCastAutomation, defaultAutomation, defaultBehavior, getRingTemplates} from "./data.mjs";
import {renderLibraryBehaviors, openBuilder, syncBuilderShapes, syncBuilderAutomation} from "./builder.mjs";
import {TemplatesLibrary, chooseCompendiumTemplate, trustAutomation} from "./library.mjs";
import {effectCatalog, traitCatalog, flagCatalog, pickEffect} from "./integrations.mjs";
import {automationBehavior, buildBehaviorData, registerBehaviorModel, registerRuntimeHooks, dispatchRegionEvent, executeBehavior,
  isActiveGM, initializeInsideTokens, cleanupRemovedNotes, runtimeAutomation} from "./runtime.mjs";
import {coverAgainst, tokenCoverZones} from "./cover.mjs";
import {applyRegionAutomation, canAutomateGridRegion, deleteManagedRegion, migrateTokenAttachment, placeTemplate, registerRegionHooks, sweepExpiration} from "./region-handler.mjs";
import {restoreTrackedRegions, registerTrackerCleanup} from "./tracker.mjs";
import {registerTileMasks} from "./tile-mask.mjs";
import {castTemplateControls, getChatCastOptions, getChatDamagePlan} from "./cast-card.mjs";
import {projectDamageChanges} from "./variants.mjs";
import {castDamageModifiers, renderDamageAdjustments} from "./damage-chat.mjs";
import {restorePowerTimerLink} from "./power-maintenance.mjs";
import {chatTemplateItem, chatTemplateToken, registerRollTemplateSource} from "./chat-targets.mjs";
import {castFlagFields} from "./cast-trappings.mjs";

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "trustedCode", {scope: "world", config: false, type: Array, default: []});
  game.settings.registerMenu(MODULE_ID, "templates", {name: sbsI18n("swade-better-templates.UI.TemplatesCompendium_ae202721b5"), label: sbsI18n("swade-better-templates.UI.OpenBetterTemplates_73d6b90b63"), hint: sbsI18n("swade-better-templates.UI.BrowseandplacereusableSWADEtemplate_c15b9a5785"), icon: "fa-solid fa-book-open", type: TemplatesLibrary, restricted: false});
  registerBehaviorModel(); registerRuntimeHooks(); registerRegionHooks(); registerTrackerCleanup(); registerTileMasks();
  registerRollTemplateSource();
  game.modules.get(MODULE_ID).api = Object.freeze({openBuilder, renderLibraryBehaviors, openTemplates: () => new TemplatesLibrary().render({force: true}),
    readAutomation, readCastAutomation, defaultAutomation, defaultBehavior, buildBehaviorData, placeTemplate, getRingTemplates, castTemplateControls, getChatCastOptions, applyRegionAutomation,
    deleteManagedRegion, dispatchRegionEvent, sweepExpiration, effectCatalog, traitCatalog, flagCatalog, pickEffect, trustAutomation,
    projectDamageChanges, castDamageModifiers, renderDamageAdjustments, getChatDamagePlan, castFlagFields,
    automationBehavior, executeBehavior, runtimeAutomation, coverAgainst, tokenCoverZones});
});

Hooks.on("getHeaderControlsRegionConfig", (app, controls) => {
  const region = app.document;
  if (!canAutomateGridRegion(region)) return;
  const title = sbsI18n("swade-better-templates.GridRegion.Apply");
  controls.push({icon: "fa-solid fa-wand-magic-sparkles", label: title, async onClick() {
    try {
      const item = await chooseCompendiumTemplate({enabledOnly: true, includeWorld: true, title});
      if (!item || !canAutomateGridRegion(region)) return;
      const confirmed = await foundry.applications.api.DialogV2.confirm({window: {title}, rejectClose: false,
        content: `<p>${sbsI18n("swade-better-templates.GridRegion.Confirm")}</p>`});
      if (confirmed) await applyRegionAutomation(region, item, game.user.id, {existingGrid: true});
    } catch (error) { ui.notifications.error(error.message, {console: true}); }
  }});
});

function injectBuilder(app, html) {
  const item = app.document ?? app.item;
  if (item?.documentName !== "Item" || !SUPPORTED_TYPES.has(item.type) || !item.isOwner) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root || root.querySelector(".sbt-open-builder")) return;
  let templates = root.querySelector(".templates");
  const nativeOptions = !!templates;
  // Items with no native template fields store their choices in module flags.
  if (!templates) {
    const anchor = root.querySelector('section[data-tab="properties"]');
    if (anchor) {
      templates = document.createElement("div"); templates.className = "templates";
      templates.innerHTML = `<hr><h4>${game.i18n.localize("SWADE.Templates.Possible")}</h4><div class="column-grid three-columns"></div>`;
      anchor.append(templates);
    }
  }
  if (!templates) return;
  const grid = templates.querySelector(".column-grid");
  for (const shape of SHAPES) {
    if (nativeOptions && shape.type !== "ring") continue;
    const path = itemTemplatePath(item, shape);
    if (!grid || !path) continue;
    const option = document.createElement("div");
    option.className = "form-group";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.name = path;
    checkbox.id = `${app.id}-${shape.key}`;
    checkbox.checked = itemTemplateSelected(item, shape);
    checkbox.addEventListener("change", async event => {
      // These injected options are module flags, outside SWADE's sheet schema.
      event.stopPropagation();
      try { await item.update({[path]: checkbox.checked}); }
      catch (error) {
        checkbox.checked = itemTemplateSelected(item, shape);
        ui.notifications.error(error.message);
      }
    });
    const label = document.createElement("label");
    label.htmlFor = checkbox.id;
    label.textContent = shape.label;
    option.append(checkbox, label);
    grid.append(option);
  }
  const button = document.createElement("button"); button.type = "button"; button.className = "sbt-open-builder";
  button.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i> ${sbsI18n("swade-better-templates.UI.BetterTemplates_65121bcf28")}`;
  button.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); openBuilder(item); });
  templates.append(button);
}
Hooks.on("renderApplicationV2", injectBuilder);
Hooks.on("renderItemSheet", injectBuilder);
Hooks.on("preUpdateItem", (item, changes) => {
  const fields = SHAPES.map(shape => [shape, itemTemplatePath(item, shape)]).filter(([, path]) => path);
  if (!fields.length) return;
  const delta = foundry.utils.expandObject(changes);
  const automationPath = `flags.${MODULE_ID}.automation.shapes`;
  const shapes = foundry.utils.getProperty(delta, automationPath);
  if (Array.isArray(shapes)) {
    for (const [shape, path] of fields) {
      if (foundry.utils.getProperty(delta, path) === undefined) foundry.utils.setProperty(changes, path, shapes.includes(shape.key));
    }
    return;
  }
  if (!item.getFlag(MODULE_ID, "automation") || !fields.some(([, path]) => foundry.utils.getProperty(delta, path) !== undefined)) return;
  const selected = fields.filter(([shape, path]) => foundry.utils.getProperty(delta, path) ?? itemTemplateSelected(item, shape)).map(([shape]) => shape.key);
  foundry.utils.setProperty(changes, automationPath, selected);
});
Hooks.on("updateItem", (item, changes) => {
  const delta = foundry.utils.expandObject(changes);
  const shapeChanged = SHAPES.some(shape => {
    const path = itemTemplatePath(item, shape);
    return path && foundry.utils.getProperty(delta, path) !== undefined;
  });
  if (shapeChanged || foundry.utils.getProperty(delta, `flags.${MODULE_ID}.automation.shapes`)) syncBuilderShapes(item);
  const automation = foundry.utils.getProperty(delta, `flags.${MODULE_ID}.automation`);
  if (automation?.enabled !== undefined || Array.isArray(automation?.modifiers) || Array.isArray(automation?.raises)) {
    syncBuilderAutomation(item);
  }
});
function addRingButtons(card, item) {
  if (!card || !item?.testUserPermission(game.user, "LIMITED") || card.querySelector(".sbt-ring-buttons")) return;
  const rings = getRingTemplates(item);
  if (!rings.length) return;
  let controls = card.querySelector(".template-controls, .card-buttons.templates, .sbs-power-actions");
  if (!controls) {
    controls = document.createElement("div");
    controls.className = "card-buttons template-controls";
    const heading = document.createElement("h4");
    heading.className = "actions-subheading";
    heading.textContent = game.i18n.localize("SWADE.Templates.Available");
    controls.append(heading);
    card.append(controls);
  }
  const buttons = document.createElement("span");
  buttons.className = "sbt-ring-buttons flexrow";
  for (const ring of rings) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = ring.label;
    button.dataset.template = ring.preset;
    button.addEventListener("click", event => {
      event.stopPropagation();
      placeTemplate(item, ring.key).catch(error => ui.notifications.error(error.message));
    });
    buttons.append(button);
  }
  controls.append(buttons);
}
Hooks.on("renderApplicationV2", (app, html) => {
  const actor = app.document ?? app.actor;
  if (actor?.documentName !== "Actor" || !(html instanceof HTMLElement)) return;
  for (const card of html.querySelectorAll(".swade.item-card[data-item-id], .sbs-power-card[data-item-id]")) {
    addRingButtons(card, actor.items.get(card.dataset.itemId));
  }
});
const chatTemplateHandlers = new WeakMap();
Hooks.on("renderChatMessageHTML", (message, html) => {
  const content = html.querySelector(".message-content");
  if (!content || !message.isContentVisible) return;
  const card = html.querySelector(".swade.item-card[data-item-uuid]");
  const cast = game.modules.get("swade-better-powers")?.api?.getCastContext?.(message);
  const hudCard = game.modules.get("swade-hud")?.active && message.flags?.["swade-hud"]?.powerCast;
  const previousHandler = chatTemplateHandlers.get(html);
  if (previousHandler) html.removeEventListener("click", previousHandler, {capture: true});
  chatTemplateHandlers.delete(html);
  const item = chatTemplateItem(message, {cardItemUuid: html.querySelector("[data-item-uuid]")?.dataset.itemUuid, castItemUuid: cast?.itemUuid});
  if (!item) return;
  if (item && readAutomation(item).enabled && (game.user.isGM || message.isAuthor || item.actor?.isOwner)) {
    const handler = event => {
      const button = event.target.closest("button[data-template]");
      if (!button || button.closest(".sbt-cast-template-controls") || button.disabled) return;
      const shape = SHAPES.find(entry => entry.preset === button.dataset.template);
      if (!shape) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const source = message.isRoll ? chatTemplateToken(message, item) : null;
      placeTemplate(item, shape.key, {castContext: cast, chatMessageId: message.id, source}).catch(error => ui.notifications.error(error.message));
    };
    html.addEventListener("click", handler, {capture: true});
    chatTemplateHandlers.set(html, handler);
  }
  // Non-power items use the same named shape controls as power cards.
  content.querySelectorAll(".sbt-chat-place").forEach(button => button.remove());
  // Only the HUD's final renderer owns template controls on its cast cards.
  if (hudCard) return;
  if (game.user.isGM || message.isAuthor || item?.actor?.isOwner) {
    const host = card ?? content;
    const controls = castTemplateControls(item, message, cast, host);
    // Better Setting can put controls outside the native item card. Reconcile
    // the entire message rather than leaving that sibling section in place.
    const previous = [...content.querySelectorAll(controls?.classList.contains("template-controls")
      ? ".template-controls, .sbt-cast-template-controls" : ".sbt-cast-template-controls")];
    if (controls) {
      // Better Setting may have moved the old options button into the roll.
      content.querySelectorAll("[data-sbt-cast-options]").forEach(button => button.remove());
      if (previous.length) previous[0].replaceWith(controls);
      else host.append(controls);
      for (const duplicate of previous.slice(1)) duplicate.remove();
    } else {
      for (const button of host.querySelectorAll(".template-controls button[data-template]")) {
        const shape = SHAPES.find(entry => entry.preset === button.dataset.template);
        if (shape) button.textContent = shapeButtonLabel(shape);
      }
      addRingButtons(host, item);
    }
  }
});
Hooks.once("ready", async () => {
  if (game.system.id !== "swade") return;
  restoreTrackedRegions();
  if (isActiveGM()) {
    // Recover templates placed before a GM connected, and clean interrupted configuration sessions.
    for (const scene of game.scenes) {
      if (scene.regions.some(region => region.getFlag("swade", "preset") === "sbt")) await scene.updateTokenRegions();
      for (const region of scene.regions) {
        try {
          const managed = region.getFlag(MODULE_ID, "managed");
          if (managed?.resolvedAutomation?.expiration?.removeOnPlacement) { await deleteManagedRegion(region.uuid); continue; }
          if (managed) {
            await migrateTokenAttachment(region);
            const item = managed.itemUuid ? await fromUuid(managed.itemUuid) : null;
            await restorePowerTimerLink(region, item);
            await cleanupRemovedNotes(region); await initializeInsideTokens(region); continue;
          }
          const origin = region.getFlag("swade", "origin");
          if (!origin) continue;
          const item = await fromUuid(origin);
          if (item) await applyRegionAutomation(region, item, region.getFlag(MODULE_ID, "placement")?.userId ?? game.user.id);
        } catch (error) { console.error(`${MODULE_ID} | Restore`, error); }
      }
    }
    const scratch = game.items.filter(item => item.getFlag(MODULE_ID, "scratch"));
    if (scratch.length) await Item.deleteDocuments(scratch.map(i => i.id));
    for (const scene of game.scenes) for (const name of [sbsI18n("swade-better-templates.UI.AmbientLight_36fccd8a0f"), sbsI18n("swade-better-templates.UI.AmbientSound_d3e5c36921"), sbsI18n("swade-better-templates.UI.Tile_6ea3c1948e"), sbsI18n("swade-better-templates.UI.Wall_f76ea921ed")]) {
      const ids = scene.getEmbeddedCollection(name).filter(doc => doc.getFlag(MODULE_ID, "scratch")).map(d => d.id);
      if (ids.length) await scene.deleteEmbeddedDocuments(name, ids);
    }
    await sweepExpiration();
  }
});

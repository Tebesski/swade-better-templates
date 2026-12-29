import {CATALOG, CAST_CHANGES, readCastAutomation, splitList} from "./data.mjs";
import {t} from "./i18n.mjs";

function* flagFields(automation) {
  const types = new Map([...CATALOG, ...CAST_CHANGES].map(entry => [entry.type, entry]));
  function* entries(list, scope, title = "") {
    for (const [index, entry] of list.entries()) {
      if (entry.enabled === false) continue;
      const definition = types.get(entry.type);
      const key = `${scope}:${index}`;
      const name = [title, entry.system?.flavor || entry.system?.request?.name || definition?.label,
        `#${index + 1}`].filter(Boolean).join(" · ");
      if (entry.field === "system.flags") {
        const base = automation.behaviors.find(behavior => behavior.id === entry.target);
        yield {key: `${key}:legacy-flags`, name: [title, types.get(base?.type)?.label, `#${index + 1}`].filter(Boolean).join(" · "),
          source: entry, property: "value"};
      } else if (Object.hasOwn(entry.system ?? {}, "flags")) {
        yield {key: `${key}:${entry.type}`, name, source: entry.system, property: "flags"};
      } else if (entry.type === "requestRoll" && entry.system.request) {
        yield {key: `${key}:${entry.type}`, name, source: entry.system.request, property: "flags"};
      }
    }
  }
  yield* entries(automation.behaviors, "base");
  for (const {level, changes} of automation.raises) {
    const title = t("swade-better-templates.Trappings.Raised", {level});
    yield* entries(changes, `raise:${level}`, title);
  }
  for (const modifier of automation.modifiers) for (const option of modifier.options) {
    yield* entries(option.changes, `modifier:${modifier.id}:${option.id}`, [modifier.name, option.label].filter(Boolean).join(" · "));
  }
}

export function castFlagFields(item) {
  const automation = readCastAutomation(item);
  return automation.enabled ? Array.from(flagFields(automation), ({key, name, source, property}) => ({
    key, name, value: splitList(source[property]).filter(flag => !flag.startsWith("damage-")).join(", ")
  })) : [];
}

export function applyCastFlagOverrides(automation, overrides) {
  if (!overrides || typeof overrides !== "object") return;
  for (const {key, source, property} of flagFields(automation)) {
    if (Object.hasOwn(overrides, key) && typeof overrides[key] === "string") {
      const fixedTypes = splitList(source[property]).filter(flag => flag.startsWith("damage-"));
      source[property] = splitList([...splitList(overrides[key]), ...fixedTypes]).join(", ");
    }
  }
}

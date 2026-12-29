import {splitList} from "./data.mjs";

export function templateDamageFlags(system, effects, excluded = []) {
  const raw = splitList(system.flags);
  const blocked = [...excluded, ...splitList(system.excludedDamageTypes)];
  const inferred = effects?.inferredDamageFlags?.(raw, blocked) ?? [];
  return splitList([...raw, ...inferred]).filter(flag => !flag.startsWith("damage-") || !blocked.includes(flag));
}

// Keep the text field editable without baking inferred types into saved templates.
export function editDamageFlags(system, value, effects) {
  const previous = splitList(system.flags);
  const requested = splitList(value);
  const generated = templateDamageFlags(system, effects).filter(flag => !previous.includes(flag));
  const excluded = new Set(splitList(system.excludedDamageTypes));
  for (const flag of effects?.inferredDamageFlags?.(previous) ?? []) {
    if (!requested.includes(flag)) excluded.add(flag);
  }
  for (const flag of requested) excluded.delete(flag);
  system.flags = requested.filter(flag => !generated.includes(flag)).join(", ");
  system.excludedDamageTypes = [...excluded].join(", ");
}

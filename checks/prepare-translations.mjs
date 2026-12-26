// Merge the German supplement into this checkout's ignored translation inputs.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const directory = new URL(
  "../frontend/translations/frontend/",
  import.meta.url,
);
const destination = new URL("de.json", directory);
const read = async (url) => JSON.parse(await readFile(url, "utf8"));
const source = await read(
  new URL("../frontend/src/translations/en.json", import.meta.url),
);
const german = await read(new URL("../translations/de.json", import.meta.url));
const existing = await read(destination).catch((err) => {
  if (err.code === "ENOENT") return {};
  throw err;
});

const placeholders = (value) => (value.match(/\{\w+\}/g) ?? []).sort();
function validate(en, de, path) {
  if (typeof en === "string") {
    const ref = en.match(/^\[%key:([^%]+)%\]$/);
    if (ref) en = ref[1].split("::").reduce((o, key) => o[key], source);
    assert.ok(typeof de === "string" && de.trim(), path);
    assert.deepEqual(placeholders(de), placeholders(en), path);
    return;
  }
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort(), path);
  for (const key of Object.keys(en))
    validate(en[key], de[key], path + "." + key);
}
for (const path of [
  "ui.dialogs.step_up",
  "ui.panel.profile.passkeys",
  "ui.panel.page-authorize",
]) {
  const section = (obj) => path.split(".").reduce((o, key) => o[key], obj);
  validate(section(source), section(german), path);
}
for (const [key, value] of Object.entries(german.ui.common)) {
  validate(source.ui.common[key], value, "ui.common." + key);
}
function merge(target, supplement) {
  for (const [key, value] of Object.entries(supplement)) {
    if (typeof value === "string") target[key] = value;
    else merge((target[key] ??= {}), value);
  }
}
merge(existing, german);
await mkdir(directory, { recursive: true });
await writeFile(destination, JSON.stringify(existing, null, 2) + "\n");

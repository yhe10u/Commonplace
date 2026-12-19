// Set the app version everywhere it is written: `npm run version:set 0.2.0`
import { readFileSync, writeFileSync } from "node:fs";

const v = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(v ?? "")) {
  console.error("Usage: npm run version:set 1.2.3");
  process.exit(1);
}
const edit = (file, from, to) => {
  const s = readFileSync(file, "utf8");
  const t = s.replace(from, to);
  if (s === t) throw new Error(`No version found in ${file}`);
  writeFileSync(file, t);
};
edit("package.json", /"version": "[^"]+"/, `"version": "${v}"`);
edit("src-tauri/tauri.conf.json", /"version": "[^"]+"/, `"version": "${v}"`);
edit("src-tauri/Cargo.toml", /^version = "[^"]+"/m, `version = "${v}"`);
console.log(`Version set to ${v}. Commit it, then: git tag v${v} && git push origin v${v}`);

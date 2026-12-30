// oxlint-disable effecttsgo/node-builtin-import -- standalone generation uses synchronous Node I/O.
// oxlint-disable effecttsgo/global-console -- standalone maintenance command output.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/**
 * Packs resources/builtin-skills into one JSON the server imports, so dev and packaged builds
 * ship the same files. `--check` fails when the JSON is stale.
 */
const root = NodePath.join(import.meta.dirname, "..", "resources", "builtin-skills");
const target = NodePath.join(import.meta.dirname, "..", "src", "vibeboss", "builtinSkills.json");

function files(dir: string, prefix = ""): Array<[string, string]> {
  return NodeFS.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith(".") && entry.name !== "__pycache__")
    .toSorted((left, right) => left.name.localeCompare(right.name))
    .flatMap((entry): Array<[string, string]> => {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = NodePath.join(dir, entry.name);
      return entry.isDirectory()
        ? files(full, relative)
        : [[relative, NodeFS.readFileSync(full, "utf8")]];
    });
}

const guides = new Set(["vibeboss-create-skill", "vibeboss-create-plugin"]);
const skills = Object.fromEntries(
  NodeFS.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted()
    .map((name) => {
      const contents = files(NodePath.join(root, name));
      const permitted =
        name === "vibeboss-create-plugin" ? ["SKILL.md", "references/写法.md"] : ["SKILL.md"];
      if (
        !guides.has(name) ||
        contents.length !== permitted.length ||
        contents.some(([file, text]) => !permitted.includes(file) || !text.trim())
      ) {
        throw new Error("Only built-in creation guides belong here: " + name);
      }
      return [name, Object.fromEntries(contents)];
    }),
);
for (const name of guides)
  if (!skills[name]) throw new Error("Missing built-in creation guide: " + name);
const expected = `${JSON.stringify(skills, null, 2)}\n`;

if (process.argv.includes("--check")) {
  if (!NodeFS.existsSync(target) || NodeFS.readFileSync(target, "utf8") !== expected) {
    console.error(
      "builtinSkills.json is stale. Run `vp run vibeboss:builtin-skills` in apps/server.",
    );
    process.exit(1);
  }
} else {
  NodeFS.writeFileSync(target, expected);
  console.log(`Wrote ${Object.keys(skills).length} skills to ${target}`);
}

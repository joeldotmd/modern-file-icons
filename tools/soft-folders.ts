import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatJson, readReviewRecords, themeDirectory } from "./import-selector.ts";
import { parseSvg, rootOf, serializeSvg } from "./svg-normalize.ts";
import type { ThemeDefinition } from "./theme.generated.ts";
import { sha256 } from "./theme.ts";

// All folder kinds share two outlines. Generate the fills from those outlines and read each color
// from `selections.json` so changes to color or opacity need no new artwork or selector import.

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Opacity of the fill beneath the outline, from 0 (transparent) to 1 (opaque). */
const fillOpacity = 0.4;

const states = [
  // The closed outline is one closed shape, so the fill reuses it.
  { plain: "lucide-folder", soft: "folder-soft", fill: null },
  // The open folder outline doesn’t enclose the front flap. Extend the flap’s left edge along the
  // same slope to close the fill at the bottom.
  {
    plain: "lucide-folder-open",
    soft: "folder-soft-open",
    fill: "M3.3 19.4 7.5 11.1A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4z",
  },
];

/**
 * Place a translucent fill in the outline color behind the stroke. A null fill path reuses the
 * outline.
 */
export function softFolder(plain: string, fill: string | null, opacity = fillOpacity): string {
  const document = parseSvg(plain);
  const root = rootOf(document);
  const outline = root.getElementsByTagName("path")[0];
  const shape = fill ?? outline?.getAttribute("d");
  if (!outline || !shape) throw new Error("the plain folder has no outline path");
  const path = document.createElementNS(root.namespaceURI, "path");
  path.setAttribute("d", shape);
  path.setAttribute("fill", "currentColor");
  path.setAttribute("fill-opacity", String(opacity));
  path.setAttribute("stroke", "none");
  root.insertBefore(path, outline);
  return serializeSvg(document);
}

/** Map each output path to the contents that both generation and validation expect. */
export async function softFolderFiles(root = projectRoot): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const { plain, soft, fill } of states) {
    const svg = await readFile(join(root, "icons", "folders", plain + ".svg"), "utf8");
    files.set("icons/folders/" + soft + ".svg", softFolder(svg, fill) + "\n");
  }

  const records = await readReviewRecords(root);
  const path = themeDirectory + "/theme.json";
  const theme = JSON.parse(await readFile(join(root, path), "utf8")) as ThemeDefinition;
  const [closed, open] = states.map(({ soft }) => soft);
  for (const [id, { kind, primary }] of Object.entries(records.decisions)) {
    if (kind !== "folder" || primary.icon !== "icon:" + closed) continue;
    if (primary.colorMode !== "custom" || !/^#[0-9a-f]{6}$/i.test(primary.hex ?? "")) {
      throw new Error(id + ": a soft folder needs colorMode custom and a #rrggbb hex");
    }
    const color = primary.hex as string;
    theme.decisions[id] = {
      kind,
      selection: { icon: primary.icon, expandedIcon: primary.expandedIcon },
      color: { light: color, dark: color },
      visualApproved: primary.visualApproved === true,
      artwork: closed,
      expandedArtwork: open,
    };
  }
  theme.source.selections.sha256 = records.selectionsSha256;
  files.set(path, await formatJson(path, theme));
  return files;
}

if (import.meta.main) {
  const action = process.argv[2];
  try {
    if (action !== "generate" && action !== "check") {
      throw new Error("Usage: bun tools/soft-folders.ts <generate|check>");
    }
    const stale: string[] = [];
    for (const [path, content] of await softFolderFiles()) {
      const current = await readFile(join(projectRoot, path), "utf8").catch(() => "");
      if (current === content) continue;
      stale.push(path);
      if (action === "generate") await writeFile(join(projectRoot, path), content);
    }
    if (action === "check" && stale.length) {
      throw new Error(
        "The files below are out of date. Run `bun run folders:generate` to update them.\n- " +
          stale.join("\n- "),
      );
    }
    console.log(
      action === "check"
        ? "The folder SVGs and theme data are up to date."
        : "Number of folder files updated: " + stale.length,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

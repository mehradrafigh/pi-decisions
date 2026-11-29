import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { test } from "node:test";
import { renderModalFrame } from "../src/modal-frame.ts";

// ASCII layout checks stay host-independent; test:pi also exercises real Pi width tools.
const widthTools = {
  visibleWidth: (text: string) => stripVTControlCharacters(text).length,
  truncateToWidth(text: string, width: number, _ellipsis = "", pad = false) {
    const plain = stripVTControlCharacters(text).slice(0, width);
    return pad ? plain.padEnd(width) : plain;
  },
};
const theme = { fg: (_color: string, text: string) => `\x1b[35m${text}\x1b[0m` };

test("modal has complete rounded borders, bilateral padding and bottom-border save help", () => {
  for (const width of [4, 12, 40, 86, 120]) {
    const lines = renderModalFrame(width, [theme.fg("accent", "Pi Decisions"), "x".repeat(200)],
      ["Enter change | Ctrl-S save | Esc cancel", "Ctrl-S save"], theme as any, widthTools as any);
    const plain = lines.map(stripVTControlCharacters);
    assert.equal(plain[0], `╭${"─".repeat(width - 2)}╮`);
    for (const line of plain) assert.equal(line.length, width);
    for (const line of plain.slice(1, -1)) {
      assert.ok(line.startsWith("│ "));
      assert.ok(line.endsWith(" │"));
    }
    assert.ok(plain.at(-1)!.startsWith("╰"));
    assert.ok(plain.at(-1)!.endsWith("╯"));
    if (width >= 16) assert.match(plain.at(-1)!, /Ctrl-S save/);
  }
});

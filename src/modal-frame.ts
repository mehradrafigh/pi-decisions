import type { Theme } from "@earendil-works/pi-coding-agent";

type WidthTools = Pick<typeof import("@earendil-works/pi-tui"), "truncateToWidth" | "visibleWidth">;

/** One-cell padding on both sides; never pad a title before appending border fill. */
export function renderModalFrame(
  width: number,
  content: string[],
  helpVariants: string[],
  theme: Theme,
  { truncateToWidth, visibleWidth }: WidthTools,
): string[] {
  if (width < 4) return content.map((line) => truncateToWidth(line, Math.max(0, width), "", true));
  const innerWidth = width - 2;
  const contentWidth = width - 4;
  const border = (text: string) => theme.fg("accent", text);
  const row = (line: string) => `${border("│")} ${truncateToWidth(line, contentWidth, "", true)} ${border("│")}`;
  const helpWidth = Math.max(0, innerWidth - 3);
  const help = truncateToWidth(
    helpVariants.find((variant) => visibleWidth(variant) <= helpWidth) ?? helpVariants.at(-1) ?? "",
    helpWidth, "", false,
  );
  const bottom = help
    ? `${border("╰─")} ${theme.fg("dim", help)} ${border("─".repeat(innerWidth - visibleWidth(help) - 3))}${border("╯")}`
    : border(`╰${"─".repeat(innerWidth)}╯`);
  return [
    border(`╭${"─".repeat(innerWidth)}╮`),
    row(""),
    ...content.map(row),
    row(""),
    bottom,
  ];
}

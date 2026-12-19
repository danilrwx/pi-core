import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";

export interface FrameOptions {
  theme: Theme;
  /** Shown in the top border, between dashes. */
  title: string;
  width: number;
  /** Content of the scrollable middle. */
  body: string[];
  /** Pinned lines under a separator: input fields, key hints. */
  footer?: string[];
  /** Minimum outer width, so a narrow terminal does not squeeze the box flat. */
  minWidth?: number;
}

export function frameLines(options: FrameOptions): string[] {
  const { theme, title } = options;
  const outer = Math.max(options.minWidth ?? 30, options.width);
  const contentWidth = Math.max(8, outer - 4);

  const lines: string[] = [];
  const paint = (text: string) => theme.fg("borderMuted", text);

  const heading = `─ ${title} `;
  const headRoom = Math.max(0, outer - 2 - visibleWidth(heading));
  lines.push(paint(`╭${truncateToWidth(heading + "─".repeat(headRoom), outer - 2, "…")}╮`));

  const body = options.body.length ? options.body : [""];
  const row = (line: string) => {
    const content = truncateToWidth(line, contentWidth, "…");
    const padding = " ".repeat(Math.max(0, contentWidth - visibleWidth(content)));
    lines.push(`${paint("│")} ${content}${padding} ${paint("│")}`);
  };
  body.forEach(row);
  if (options.footer?.length) {
    lines.push(paint(`├${"─".repeat(outer - 2)}┤`));
    options.footer.forEach(row);
  }

  lines.push(paint(`╰${"─".repeat(outer - 2)}╯`));
  return lines;
}

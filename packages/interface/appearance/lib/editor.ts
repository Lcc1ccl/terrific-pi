// Derived from OldSuns/pi-open-tui editor.ts at commit c280fcd.
// Changes: static package ownership, no cleanup setter, and narrow width fallback.
import { CustomEditor, type KeybindingsManager } from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { findBottomBorderIndex, isEditorBorderLine, stripAnsi } from "./utils.ts";

function fillLine(content: string, width: number): string {
  const clipped = truncateToWidth(content, Math.max(0, width), "");
  return `${clipped}${" ".repeat(Math.max(0, width - visibleWidth(clipped)))}`;
}

function roundedBorder(
  width: number,
  kind: "top" | "bottom",
  paint: (text: string) => string,
  source?: string,
  renderStatus?: (width: number) => string,
  paintLabel?: (text: string) => string,
): string {
  const corners = kind === "top" ? (["╭", "╮"] as const) : (["╰", "╯"] as const);
  if (width < 2) return paint(truncateToWidth(corners.join(""), width, ""));
  const scroll = source ? stripAnsi(source).match(/([↑↓]\s+\d+\s+more)/)?.[1] : undefined;
  const labelWidth = scroll ? visibleWidth(`─── ${scroll} `) : 0;
  const paintedLabel = scroll ? `${paint("─── ")}${(paintLabel ?? paint)(scroll)}${paint(" ")}` : "";
  const statusBudget = Math.max(0, width - 2 - labelWidth - 2);
  const renderedStatus = renderStatus
    ? truncateToWidth(renderStatus(statusBudget), statusBudget, "")
    : "";
  if (!renderedStatus) {
    const fill = "─".repeat(Math.max(0, width - 2 - labelWidth));
    return `${paint(corners[0])}${paintedLabel}${paint(`${fill}${corners[1]}`)}`;
  }
  const fill = "─".repeat(Math.max(0, width - 2 - labelWidth - visibleWidth(renderedStatus) - 2));
  if (kind === "top") {
    return `${paint(`${corners[0]} `)}${renderedStatus}${paint(` ${fill}`)}${paintedLabel}${paint(corners[1])}`;
  }
  return `${paint(corners[0])}${paintedLabel}${paint(`${fill} `)}${renderedStatus}${paint(` ${corners[1]}`)}`;
}

export class AppearanceEditor extends CustomEditor {
  private readonly staticBorderColor: (text: string) => string;
  private readonly renderTopStatus?: (width: number) => string;
  private readonly renderBottomStatus?: (width: number) => string;
  private readonly paintScrollLabel?: (text: string) => string;

  constructor(
    tui: TUI,
    editorTheme: EditorTheme,
    keybindings: KeybindingsManager,
    renderTopStatus?: (width: number) => string,
    renderBottomStatus?: (width: number) => string,
    paintScrollLabel?: (text: string) => string,
  ) {
    super(tui, editorTheme, keybindings, { paddingX: 0 });
    this.staticBorderColor = editorTheme.borderColor;
    this.renderTopStatus = renderTopStatus;
    this.renderBottomStatus = renderBottomStatus;
    this.paintScrollLabel = paintScrollLabel;
  }

  override setPaddingX(_padding: number): void {
    super.setPaddingX(0);
  }

  override render(width: number): string[] {
    if (width < 4) return super.render(width).map((line) => truncateToWidth(line, width, ""));
    const innerWidth = width - 4;
    const base = super.render(innerWidth);
    const bottom = findBottomBorderIndex(base);
    // Keep normal prompt borders calm (borderMuted); retain host borderColor only for bash (!) mode.
    const paintBorder = this.getText().trimStart().startsWith("!") ? this.borderColor : this.staticBorderColor;
    const lines = [roundedBorder(width, "top", paintBorder, base[0], this.renderTopStatus, this.paintScrollLabel)];
    for (let index = 1; index < bottom; index++) {
      const line = base[index] ?? "";
      lines.push(`${paintBorder("│")} ${fillLine(isEditorBorderLine(line) ? "" : line, innerWidth)} ${paintBorder("│")}`);
    }
    lines.push(roundedBorder(width, "bottom", paintBorder, base[bottom], this.renderBottomStatus, this.paintScrollLabel));
    for (let index = bottom + 1; index < base.length; index++) lines.push(base[index] ?? "");
    return lines.map((line) => truncateToWidth(line, width, ""));
  }
}

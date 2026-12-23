import type { ScaleBar } from './scaleBar';

/** 1画像に描き込む注記。座標はすべてCSS px(呼び出し側でpixelRatioを適用済み)。 */
export interface SnapshotAnnotations {
  scaleBar: (ScaleBar & { label: string }) | null;
  demoLabel: string | null;
}

export function snapshotFileName(projectName: string, timestamp: string): string {
  const cleaned = projectName
    .replace(/[/\\<>:"|?*\u0000-\u001f\u007f]/g, '_')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  const safe = Array.from(cleaned).slice(0, 60).join('') || 'scan2fem';
  return `${safe}_view_${timestamp}.png`;
}

export function drawSnapshotAnnotations(
  ctx: CanvasRenderingContext2D,
  size: { width: number; height: number },
  theme: 'light' | 'dark',
  annotations: SnapshotAnnotations,
): void {
  const foreground = theme === 'dark' ? '#e6edf5' : '#17212f';
  const panel = theme === 'dark' ? 'rgba(11, 15, 20, 0.78)' : 'rgba(255, 255, 255, 0.82)';
  const font = "'Hiragino Sans', 'Noto Sans JP', 'Yu Gothic UI', system-ui, sans-serif";
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  if (annotations.demoLabel) {
    ctx.font = `bold 14px ${font}`;
    const maxWidth = Math.max(1, size.width - 36);
    const width = Math.min(maxWidth, ctx.measureText(annotations.demoLabel).width);
    ctx.fillStyle = '#6d42b8';
    ctx.fillRect(10, 10, width + 16, 26);
    ctx.fillStyle = '#ffffff';
    ctx.fillText(annotations.demoLabel, 18, 23, maxWidth);
  }

  const bar = annotations.scaleBar;
  if (bar) {
    ctx.font = `12px ${font}`;
    const maxWidth = Math.max(1, size.width - 36);
    const textWidth = Math.min(maxWidth, ctx.measureText(bar.label).width);
    const top = size.height - 48;
    ctx.fillStyle = panel;
    ctx.fillRect(10, top, Math.max(textWidth, bar.widthPx) + 16, 38);
    ctx.fillStyle = foreground;
    ctx.fillText(bar.label, 18, top + 12, maxWidth);
    ctx.strokeStyle = foreground;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(18, top + 23);
    ctx.lineTo(18, top + 31);
    ctx.lineTo(18 + bar.widthPx, top + 31);
    ctx.lineTo(18 + bar.widthPx, top + 23);
    ctx.stroke();
  }
}

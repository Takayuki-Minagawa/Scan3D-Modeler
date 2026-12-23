import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import type { Unit } from '../types';
import { chooseScaleBar, scaleBarLabel, type ScaleBarBasis } from './scaleBar';
import type { ThreeView } from './threeView';

/** ズーム中の再描画をこの小さな部品に閉じ込め、ViewerPanel全体を毎フレーム更新しない。 */
export function ScaleBarOverlay(props: { view: ThreeView | null; unit: Unit; basis: ScaleBarBasis }) {
  const { language } = useI18n();
  const [unitsPerPixel, setUnitsPerPixel] = useState<number | null>(null);
  const { view } = props;

  useEffect(() => {
    if (!view) return;
    view.setPixelScaleListener(setUnitsPerPixel);
    return () => view.setPixelScaleListener(null);
  }, [view]);

  const bar = unitsPerPixel === null ? null : chooseScaleBar(unitsPerPixel);
  if (!bar) return null;
  return (
    <div className="viewer-scale-bar" data-testid="viewer-scale-bar">
      <span>{scaleBarLabel(bar.length, props.unit, props.basis, language)}</span>
      <div style={{ width: `${bar.widthPx}px` }} />
    </div>
  );
}

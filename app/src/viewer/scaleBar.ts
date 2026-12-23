export interface ScaleBar {
  /** 1-2-5系列の表示長(表示座標の単位)。 */
  length: number;
  /** その長さに対応する画面上の幅(CSS px)。 */
  widthPx: number;
}

/**
 * 表示座標の単位が何を意味するか。
 * calibrated: 校正適用済み / uncalibrated: 校正なし / model: 校正はあるが別系列のため未適用
 */
export type ScaleBarBasis = 'calibrated' | 'uncalibrated' | 'model';

export const SCALE_BAR_MAX_PX = 120;

/**
 * maxPx以内で最長の1-2-5系列の長さを選ぶ。unitsPerPixelは校正倍率を反映した
 * 表示座標での1px当たりの長さ(ThreeViewのworld座標は倍率適用済み)。
 */
export function chooseScaleBar(unitsPerPixel: number, maxPx = SCALE_BAR_MAX_PX): ScaleBar | null {
  const limit = unitsPerPixel * maxPx;
  if (!(unitsPerPixel > 0) || !(maxPx > 0) || !Number.isFinite(limit) || limit <= 0) return null;
  const exponent = Math.floor(Math.log10(limit));
  // log10の丸めで桁が1つずれても取りこぼさないよう、隣の桁も候補にする。
  for (let e = exponent + 1; e >= exponent - 1; e--) {
    for (const mantissa of [5, 2, 1]) {
      // 10進リテラルとして解釈し、2*0.1のような二進誤差を表示へ出さない。
      const length = Number(`${mantissa}e${e}`);
      if (length > 0 && Number.isFinite(length) && length <= limit * (1 + 1e-9)) {
        return { length, widthPx: length / unitsPerPixel };
      }
    }
  }
  return null;
}

export function scaleBarLabel(
  length: number,
  unit: string,
  basis: ScaleBarBasis,
  language: 'ja' | 'en',
): string {
  const ja = language === 'ja';
  if (basis === 'model') {
    return ja ? `${length} モデル単位（校正未適用）` : `${length} model units (calibration not applied)`;
  }
  if (basis === 'uncalibrated') return ja ? `${length} ${unit}（未校正）` : `${length} ${unit} (uncalibrated)`;
  return `${length} ${unit}`;
}

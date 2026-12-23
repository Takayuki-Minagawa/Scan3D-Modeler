import { useI18n } from '../i18n';
import { parseNumber } from './numberInput';
import { PLANE_AXES, type KeepSide, type PlaneAxis } from './planeCut';

export interface PlaneInput {
  axis: PlaneAxis;
  keepSide: KeepSide;
  /** 未入力(null)の間は、対象の外接箱の中央を使う。 */
  position: string | null;
}

export interface PlaneBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
}

export const DEFAULT_PLANE_INPUT: PlaneInput = { axis: 'y', keepSide: 'greater', position: null };

const round = (value: number) => Number(value.toPrecision(7));

/** 入力欄に表示する位置。外接箱が未取得なら空欄。 */
export function planePositionText({ axis, position }: PlaneInput, bounds: PlaneBounds | null): string {
  if (position !== null) return position;
  if (!bounds) return '';
  const k = PLANE_AXES.indexOf(axis);
  return String(round((bounds.min[k] + bounds.max[k]) / 2));
}

/** 軸・残す側・位置の入力欄。位置は画面に表示する寸法の単位で扱う。 */
export function PlaneFields(props: {
  value: PlaneInput;
  bounds: PlaneBounds | null;
  unit: string;
  disabled?: boolean;
  slider?: boolean;
  onChange: (value: PlaneInput) => void;
}) {
  const { tr } = useI18n();
  const { value, bounds, disabled } = props;
  const name = value.axis.toUpperCase();
  const k = PLANE_AXES.indexOf(value.axis);
  const text = planePositionText(value, bounds);
  const range = bounds ? [round(bounds.min[k]), round(bounds.max[k])] : null;
  const setPosition = (position: string) => props.onChange({ ...value, position });
  return <>
    <label>
      {tr('平面に垂直な軸', 'Axis perpendicular to the plane')}
      <select value={value.axis} disabled={disabled} onChange={(event) => props.onChange({ ...value, axis: event.target.value as PlaneAxis, position: null })}>
        {PLANE_AXES.map((axis) => <option key={axis} value={axis}>{axis.toUpperCase()}</option>)}
      </select>
    </label>
    <label>
      {tr(`位置 ${name} (${props.unit})`, `Position ${name} (${props.unit})`)}
      {range && ` ${range[0]} – ${range[1]}`}
      <input type="number" step="any" value={text} disabled={disabled} onChange={(event) => setPosition(event.target.value)} />
    </label>
    {props.slider && range && range[1] > range[0] && (
      <input
        type="range" min={range[0]} max={range[1]} step={(range[1] - range[0]) / 500}
        aria-label={tr(`平面の位置 ${name}`, `Plane position ${name}`)}
        value={Number.isFinite(parseNumber(text)) ? parseNumber(text) : range[0]}
        disabled={disabled} onChange={(event) => setPosition(String(round(Number(event.target.value))))}
      />
    )}
    <label>
      {tr('残す側', 'Side to keep')}
      <select value={value.keepSide} disabled={disabled} onChange={(event) => props.onChange({ ...value, keepSide: event.target.value as KeepSide })}>
        <option value="greater">{tr(`${name} が位置以上`, `${name} at or above`)}</option>
        <option value="less">{tr(`${name} が位置以下`, `${name} at or below`)}</option>
      </select>
    </label>
  </>;
}

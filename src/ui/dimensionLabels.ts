/**
 * What a dimension is CALLED, in one place.
 *
 * `designTree.ts` and `propertiesBar.ts` each carried their own `DIM_LABELS`,
 * and they had drifted: "Arc length" / "Arc Length", "Line to line" /
 * "Line to Line", "Point to line" / "Point to Line", and — the one a user would
 * actually notice — `circle-gap` was "Gap" in the tree and "Circle Gap" in the
 * properties panel. Same dimension, two names, depending on which side of the
 * window you read.
 *
 * The tree's copy was also typed `Record<string, string>`, so it had no
 * obligation to cover a new dimension type at all; it fell through to
 * `?? dim.type` and would have shown the raw id. `Record<DimensionType, string>`
 * makes that a compile error instead, which is the whole reason to have one
 * table rather than two.
 */
import {
  DEGREE_DIMENSION_TYPES,
  type Dimension,
  type DimensionType,
} from "../model/dimensions";
import { formatAngle, formatLengthWithUnit } from "../core/units";

export const DIM_LABELS: Record<DimensionType, string> = {
  distance: "Distance",
  horizontal: "Horizontal",
  vertical: "Vertical",
  radius: "Radius",
  diameter: "Diameter",
  angle: "Angle",
  arclength: "Arc Length",
  "line-distance": "Line to Line",
  "point-line-distance": "Point to Line",
  "circle-gap": "Circle Gap",
  "angle-x": "Angle to X",
  "arc-sweep": "Arc Sweep",
};

/**
 * One-line human description of a dimension, e.g. `Diameter 35.00 mm`.
 *
 * Three formats, not two. The old version branched on `type === "angle"` alone,
 * so `angle-x` and `arc-sweep` — angles, both of them — fell through to the
 * LENGTH formatter, and the Design Tree announced a 45° line as
 * "Angle to X 45.00 mm". They also cannot share `angle`'s formatter: that one
 * converts radians to degrees, and these two are stored in degrees already, so
 * routing them through it would report 45° as 2578°.
 */
export function describeDimension(dim: Dimension, unit: "mm" | "in" = "mm"): string {
  const label = DIM_LABELS[dim.type] ?? dim.type;
  if (DEGREE_DIMENSION_TYPES.includes(dim.type)) return `${label} ${dim.value.toFixed(2)}°`;
  const value =
    dim.type === "angle" ? formatAngle(dim.value) : formatLengthWithUnit(dim.value, unit);
  return `${label} ${value}`;
}

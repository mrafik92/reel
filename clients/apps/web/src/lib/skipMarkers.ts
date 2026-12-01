import type { DecideResponse } from "../api";

export function skipMarkerAt(markers: DecideResponse["skip_markers"], position: number) {
  return markers?.find(({ start_s, end_s }) => start_s <= position && position < end_s);
}

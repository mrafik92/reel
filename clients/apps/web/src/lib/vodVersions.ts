import type { VodId, VodVersion } from "../api/vod";

/**
 * Readable names for the versions of one title (#137): "Director’s cut · 4K · English", built
 * from the tags the server read out of the provider's names. Versions whose tags are the same get
 * their category, then a number, so every entry in the picker can be told apart.
 */
export function versionLabels(versions: VodVersion[]): Map<VodId, string> {
  const base = versions.map((v) => {
    const parts = [v.cut, v.quality, v.hdr, v.language, v.codec].filter((x): x is string => !!x);
    return parts.length ? parts.join(" · ") : v.container ? v.container.toUpperCase() : "Standard";
  });
  const count = (labels: string[], l: string) => labels.filter((x) => x === l).length;
  const withCat = base.map((l, i) => (count(base, l) > 1 && versions[i]!.category ? `${l} · ${versions[i]!.category}` : l));
  const seen = new Map<string, number>();
  const out = new Map<VodId, string>();
  versions.forEach((v, i) => {
    const l = withCat[i]!;
    if (count(withCat, l) > 1) {
      const n = (seen.get(l) ?? 0) + 1;
      seen.set(l, n);
      out.set(v.id, `${l} (${n})`);
    } else out.set(v.id, l);
  });
  return out;
}

/** The version to preselect: the one last played, else the page's own (the best, from a card). */
export function defaultVersion(versions: VodVersion[] | undefined, preferred: VodId | null | undefined, own: VodId): VodId {
  const ids = (versions ?? []).map((v) => String(v.id));
  return preferred != null && ids.includes(String(preferred)) ? preferred : own;
}

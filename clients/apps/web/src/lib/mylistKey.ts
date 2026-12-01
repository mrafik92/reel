/**
 * TV remote shortcut: the yellow colour key toggles My List on a focused IPTV card (#139).
 * webOS and Tizen send keyCode 405; Chromium-based TVs name it `ColorF2Yellow`. It belongs in
 * the on-screen key legend (#134).
 */
export const MY_LIST_KEY = { key: "ColorF2Yellow", keyCode: 405, label: "Yellow: My List" } as const;

export function isMyListKey(e: KeyboardEvent): boolean {
  return e.key === MY_LIST_KEY.key || e.keyCode === MY_LIST_KEY.keyCode;
}

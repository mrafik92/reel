import { myList, type MyListRef } from "../api/mylist";
import { toast } from "./toast";

export { MY_LIST_KEY, isMyListKey } from "./mylistKey";

/** Add or remove, whichever applies, and say which. */
export async function toggleMyList(ref: MyListRef, title: string): Promise<void> {
  try {
    const { in_list } = await myList.status(ref);
    if (in_list) await myList.remove(ref);
    else await myList.add(ref);
    toast(in_list ? `Removed “${title}” from My List` : `Added “${title}” to My List`, "success", 2400);
  } catch {
    toast("Couldn’t update My List", "error");
  }
}

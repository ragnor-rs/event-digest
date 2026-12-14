export interface SourceMessage {
  timestamp: Date;
  content: string;
  link: string;
  /**
   * The source's own identifier for the post this message came from, assigned by
   * the message source (a post URL, say) and opaque to everything after it. It is
   * what identifies an event across runs — the delivered-events record is keyed
   * on it — so every source must make it stable and unique across all sources.
   *
   * Unlike `link`, it is never rewritten inside the pipeline: a step 3 fragment
   * gets a link of its own to key the caches apart, but inherits its parent's
   * `originId`, since it was announced by that post.
   */
  originId: string;
  /**
   * The channel or group this came from, as Telegram titles it ("АФИША ТБИЛИСИ
   * ДОСУГ", "Ночной Тбилиси / Night Tbilisi"), falling back to the config entry.
   *
   * Step 7 reads it as a last-resort city hint: a post naming only "Tatuza Jazz
   * Club" gives the model nothing to place, while the source it ran in usually
   * does. Not stored with the message — it is attached on the way out of the
   * fetch, so entries written before this field existed carry it too, and a
   * renamed channel takes effect on the next run that fetches a post from it.
   * Because the model is shown it, it is part of step 7's cache key.
   */
  source?: string;
  /**
   * Set only on a step 3 fragment: the full text of the roundup post it was
   * split from.
   *
   * A roundup states its city once, in a heading above a group of entries ("Где
   * отметить Новый год в Батуми?"), and the fragment carries only the entry — a
   * date, a name and a venue. Step 7 is shown the roundup beside the fragment so
   * it can read the city off the heading the entry stands under. Like `source`
   * it is attached as the fragments are built and kept in no cache: the parent
   * post is in the message cache already. The one place it is written out is
   * step 7's debug file, whose recorded prompt holds it.
   */
  roundup?: string;
}

/**
 * The link as a reader should see it: without the `#<n>` a step 3 fragment
 * carries.
 *
 * That suffix exists so fragments of one digest key the later caches apart, and
 * it has to stay on `link` for that. It has no meaning to a reader, though —
 * Telegram ignores it and opens the parent post either way — so a digest showing
 * "…/29499#5" is just advertising an internal id. Single source of truth for
 * both reporters and the calendar link, the way `formatLocation` is for 📍.
 */
export function postLink(message: SourceMessage): string {
  return message.link.replace(/#\d+$/, '');
}

// Matching a dashboard's club name to the name typed in the revenue tracker.
// Pure. Michael's rule (every word of one name is in the other) with two guards:
// the same name wins over a partial one, and a name that is only a brand ("F45")
// never stands for one of its clubs.
const SKIP = new Set('alloy personal person training pt gmn the of and llc inc'.split(' '));
const BRAND = new Set('af anytime fitness workout f45 isi elite maxstrength cyclebar stretch zone burn boot camp body fit arthur murray dance studio title boxing gym club'.split(' '));

/** The words that tell one club from another. */
export function nameWords(name: string): string[] {
  const words = name.toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/);
  return Array.from(new Set(words.filter(w => w && !SKIP.has(w))));
}

const within = (a: string[], b: string[]) => a.every(w => b.includes(w));
export const sameName = (a: string[], b: string[]) => a.length > 0 && a.length === b.length && within(a, b);

/** The rows of `list` that are the club called `name`; none when two different clubs fit. */
export function matchName<T extends { words: string[] }>(name: string, list: T[]): T[] {
  const me = nameWords(name);
  if (!me.length) return [];
  const same = list.filter(x => sameName(me, x.words));
  if (same.length) return same;
  const near = list.filter(x => {
    const [short, long] = x.words.length < me.length ? [x.words, me] : [me, x.words];
    return short.some(w => !BRAND.has(w)) && within(short, long);
  });
  return near.every(x => sameName(x.words, near[0].words)) ? near : [];
}

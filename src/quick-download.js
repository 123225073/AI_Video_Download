// Only an explicit batch request may submit multiple independent links.
// Leave mixed results, private entries and unexpanded collections for review.
export function quickItems(groups, batch = false) {
  if (!groups.length || (!batch && groups.length !== 1)) return [];
  const items = new Map();
  for (const group of groups) {
    const item = group.items?.[0];
    if (group.error || !group.complete || group.items?.length !== 1 || group.total > 1 ||
        !item?.available || !item.key || item.collection) return [];
    items.set(item.key, item);
  }
  return [...items.values()];
}

export function progressPercent({ bytes, total } = {}) {
  if (!Number.isFinite(bytes) || !Number.isFinite(total) || total <= 0) return null;
  return Math.min(100, Math.max(0, Math.round(bytes / total * 100)));
}

// Older previews captured before opening a WeChat homepage have no positions.
// Never guess a link's card from its ordinal or mutate the original saved record.
export function normalizeProfile(view) {
  const cards = Array.isArray(view?.cards) ? view.cards : [];
  const positions = [], links = [], seen = new Set();
  if (Array.isArray(view?.positions) && Array.isArray(view.links)) {
    view.positions.forEach((index, i) => {
      const link = view.links[i];
      if (!Number.isInteger(index) || index < 0 || index >= cards.length ||
          seen.has(index) || !link?.key || !link.url) return;
      seen.add(index);
      positions.push(index);
      links.push(link);
    });
  }
  return { ...view, cards, positions, links };
}

export function restoreProfile(record) {
  return record?.wechatView ? { ...record, wechatView: normalizeProfile(record.wechatView) } : record;
}

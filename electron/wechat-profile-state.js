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


// Only allow unambiguous selections that can be verified again after WeChat copies a public link.
export function profileConfirmed(view) {
  return ['matched','verified'].includes(view?.status) ||
    (view?.status==='selected' && view.selected === true && !!view.creatorId && view.confirmedProfileId === view.creatorId);
}

export function collectibleIndexes(view) {
  const result = new Set();
  if (!profileConfirmed(view) || !view.name || !/^[a-zA-Z0-9_-]{1,280}@finder$/.test(view.creatorId)) return result;
  const {cards,positions} = normalizeProfile(view);
  const linked = new Set(positions);
  const counts = new Map();
  const titles = cards.map(c=>typeof c?.title==='string'?c.title.normalize('NFC').trim().replace(/\s+/gu,' '):'');
  for (const title of titles) counts.set(title,(counts.get(title)||0)+1);
  cards.forEach((card,index) => {
    const title=titles[index];
    if (!linked.has(index) && title.length>=6 && title.length<=512 && counts.get(title)===1 &&
        Number.isSafeInteger(card?.duration) && card.duration>0) result.add(index);
  });
  return result;
}

export function restoreProfile(record) {
  return record?.wechatView ? { ...record, wechatView: normalizeProfile(record.wechatView) } : record;
}

// Turning library items (plus their looked-up genres) into Stremio catalog entries.

export const PAGE = 100; // items per catalog page

export function toMetaPreview({ item, meta }) {
  return {
    id: item._id,
    type: item.type,
    name: item.name,
    poster: item.poster || meta?.poster || `https://images.metahub.space/poster/medium/${item._id}/img`,
    posterShape: item.posterShape || 'poster',
    genres: meta?.genres,
    releaseInfo: meta?.releaseInfo || undefined,
    imdbRating: meta?.imdbRating ? meta.imdbRating.toFixed(1) : undefined,
  };
}

// One page of entries, as catalog previews.
export function page(entries, extra = {}) {
  const skip = Math.max(0, parseInt(extra.skip, 10) || 0);
  return entries.slice(skip, skip + PAGE).map(toMetaPreview);
}

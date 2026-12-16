import { LibraryQueryError } from './watchlist';
import { isRecord, type LibraryItem } from './types';

export function userPreferences(settings: Record<string, unknown>): Record<string, unknown> {
  return isRecord(settings.preferences) ? settings.preferences : {};
}

export const UNKNOWN_WATCHED_AT = '1970-01-01T00:00:01Z';
const historyBuckets = { movies: 'movies', shows: 'tv', anime: 'anime', episodes: 'tv' } as const;

export function applyHistoryDatePreferences(body: unknown, preferences: Record<string, unknown>): unknown {
  const defaults = preferences.default_watched_date;
  if (!isRecord(body) || !isRecord(defaults)) return body;

  function applyDate(value: unknown, mode: unknown, season = false): unknown {
    if (!isRecord(value) || typeof value.watched_at === 'string') return value;
    // These statuses can be sent here to update a memo without recording a watch.
    if (['plantowatch', 'dropped', 'hold', 'notinteresting'].includes(String(value.status))) return value;
    if (!season && Array.isArray(value.seasons) && value.seasons.length) {
      return { ...value, seasons: value.seasons.map(entry => applyDate(entry, mode, true)) };
    }
    if (Array.isArray(value.episodes) && value.episodes.length) {
      return { ...value, episodes: value.episodes.map(entry => applyDate(entry, mode)) };
    }
    if (mode === 'unknown') return { ...value, watched_at: UNKNOWN_WATCHED_AT };
    if (mode === 'ask') throw new LibraryQueryError('Simkl is set to ask for the watch date. Ask the user and supply their chosen watched_at before recording history.');
    if (mode === 'released') throw new LibraryQueryError('Simkl is set to use the release date. Supply the movie’s release date or each episode’s air date as watched_at.');
    return value;
  }

  const result = { ...body };
  for (const [bucket, media] of Object.entries(historyBuckets)) {
    const items = result[bucket];
    if (Array.isArray(items)) result[bucket] = items.map(item => applyDate(item, defaults[media]));
  }
  return result;
}

export function applySpoilerPreferences(
  response: unknown,
  preferences: Record<string, unknown>,
  episodes = false,
  progress?: LibraryItem,
): unknown {
  if (!isRecord(preferences.spoilers)) return response;
  const spoilers = preferences.spoilers;
  if (!(spoilers.hide_episode_titles || spoilers.hide_episode_descriptions
    || spoilers.hide_episode_images || spoilers.hide_ratings)) return response;

  function project(value: unknown, episodeContext: boolean, itemProgress?: LibraryItem): unknown {
    if (Array.isArray(value)) return value.map(item => project(item, episodeContext, itemProgress));
    if (!isRecord(value)) return value;

    const episode = episodeContext || (typeof value.episode === 'number' && !('anime_type' in value));
    const result = { ...value };
    // Keep spoilers hidden when the local snapshot cannot establish watch progress.
    if (spoilers.hide_ratings === true && (episode ? !watchedEpisode(result, itemProgress) : !hasStartedWatching(itemProgress)) && isRecord(result.ratings)) {
      const ratings = { ...result.ratings };
      delete ratings.simkl;
      delete ratings.imdb;
      if (Object.keys(ratings).length) result.ratings = ratings;
      else delete result.ratings;
    }
    if (episode && !watchedEpisode(result, itemProgress)) {
      if (spoilers.hide_episode_titles === true) {
        delete result.title;
        delete result.url;
      }
      if (spoilers.hide_episode_descriptions === true) delete result.description;
      if (spoilers.hide_episode_images === true) delete result.img;
      if (spoilers.hide_episode_titles === true || spoilers.hide_episode_descriptions === true) {
        delete result.finale_type;
        delete result.finale_type_description;
      }
    }
    for (const [key, child] of Object.entries(result)) {
      if (Array.isArray(child) || isRecord(child)) {
        const nestedEpisode = ['episode', 'episodes', 'last_episode', 'next_episode'].includes(key);
        result[key] = project(child, nestedEpisode, nestedEpisode ? itemProgress : undefined);
      }
    }
    return result;
  }

  return project(response, episodes, progress);
}

export function hasStartedWatching(item: LibraryItem | undefined): boolean {
  return item?.status === 'completed' || (typeof item?.watched_episodes_count === 'number' && item.watched_episodes_count > 0)
    || !!item?.last_watched_at;
}

function watchedEpisode(episode: Record<string, unknown>, item: LibraryItem | undefined): boolean {
  if (!item) return false;
  const season = episode.season ?? (episode.type === 'special' ? 0 : 1);
  const number = episode.episode ?? episode.number;
  if (Array.isArray(item.seasons)) {
    return item.seasons.some(entry => isRecord(entry) && entry.number === season && Array.isArray(entry.episodes)
      && entry.episodes.some(watched => isRecord(watched) && watched.number === number && !!watched.watched_at));
  }
  // Summary-only snapshots prove individual watches only when every regular
  // episode in a completed title was watched. Specials use a different count.
  return season !== 0 && item.status === 'completed'
    && typeof item.total_episodes_count === 'number' && item.total_episodes_count > 0
    && item.watched_episodes_count === item.total_episodes_count
    && (episode.aired === true || (typeof episode.date === 'string' && Date.parse(episode.date) <= Date.now()));
}

export function hideAnimeSuggestions(response: unknown): unknown {
  if (!isRecord(response)) return response;
  const result = { ...response };
  for (const key of ['similar', 'relations', 'users_recommendations']) {
    const items = result[key];
    if (Array.isArray(items)) result[key] = items.filter(item => !isAnime(item));
  }
  return result;
}

export function isAnime(item: unknown): boolean {
  return isRecord(item) && (item.type === 'anime' || item.endpoint_type === 'anime' || 'anime_type' in item);
}

export function applyAnimeTitleLanguage(response: unknown, language: unknown, animeContext = false): unknown {
  if (language !== 'en' && language !== 'native') return response;
  if (Array.isArray(response)) return response.map(item => applyAnimeTitleLanguage(item, language, animeContext));
  if (!isRecord(response)) return response;

  // Anime detail uses title for the romanized title and marks the native title
  // as an original Japanese alternate. Sparse discovery records may lack both.
  const anime = response.type === 'anime' || response.endpoint_type === 'anime'
    || 'anime_type' in response || animeContext;
  if (!anime) return response;
  const alternate = Array.isArray(response.alt_titles) ? response.alt_titles.find(
    entry => isRecord(entry) && entry.type === 'original' && entry.lang === 25 && typeof entry.name === 'string',
  ) : undefined;
  const title = language === 'en' ? response.en_title : alternate?.name;
  return typeof title === 'string' && title.trim() ? { ...response, display_title: title } : response;
}

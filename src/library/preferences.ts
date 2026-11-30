import { LibraryQueryError } from './watchlist';
import { isRecord } from './types';

export function userPreferences(settings: Record<string, unknown>): Record<string, unknown> {
  return isRecord(settings.preferences) ? settings.preferences : {};
}

const UNKNOWN_WATCHED_AT = '1970-01-01T00:00:01Z';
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
): unknown {
  if (!isRecord(preferences.spoilers)) return response;
  const spoilers = preferences.spoilers;
  if (!(spoilers.hide_episode_titles || spoilers.hide_episode_descriptions
    || spoilers.hide_episode_images || spoilers.hide_ratings)) return response;

  function project(value: unknown, episodeContext: boolean): unknown {
    if (Array.isArray(value)) return value.map(item => project(item, episodeContext));
    if (!isRecord(value)) return value;

    const episode = episodeContext || (typeof value.episode === 'number' && !('anime_type' in value));
    const result = { ...value };
    // Public catalog responses contain no per-user progress. Suppress spoilers
    // when watch state is unknown, without fetching a library solely to unhide them.
    if (spoilers.hide_ratings === true && isRecord(result.ratings)) {
      const ratings = { ...result.ratings };
      delete ratings.simkl;
      delete ratings.imdb;
      if (Object.keys(ratings).length) result.ratings = ratings;
      else delete result.ratings;
    }
    if (episode) {
      if (spoilers.hide_episode_titles === true) {
        delete result.title;
        delete result.url;
      }
      if (spoilers.hide_episode_descriptions === true) delete result.description;
      if (spoilers.hide_episode_images === true) delete result.img;
    }
    for (const [key, child] of Object.entries(result)) {
      if (Array.isArray(child) || isRecord(child)) {
        result[key] = project(child, ['episode', 'episodes', 'last_episode', 'next_episode'].includes(key));
      }
    }
    return result;
  }

  return project(response, episodes);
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

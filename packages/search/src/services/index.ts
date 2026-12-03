/**
 * Services Export
 */

export { IndexingService, indexingService } from "./indexing-service.js";
export { SearchService, searchService } from "./search-service.js";
export { CollectionService, collectionService } from "./collection-service.js";
export {
  SEARCH_INDEX_VERSIONS,
  collectionsBehind,
  readSearchIndexVersions,
  stampSearchIndexVersion,
} from "./index-version.js";
export {
  SEARCH_INDEX_MISSED_SETTING,
  parseSearchIndexMissed,
  readSearchIndexMissed,
  isSearchMissTracked,
  markSearchIndexMissed,
  clearSearchIndexMissed,
} from "./index-missed.js";
export type { UnifiedSearchOptions, SearchResponse } from "./search-service.js";

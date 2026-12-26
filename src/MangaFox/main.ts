// SPDX-FileCopyrightText: 2026 The Inkdex maintainers
//
// SPDX-License-Identifier: AGPL-3.0-or-later

// oxlint-disable no-eval

// TODO:
// - Add the English name to the title view
// - Add additional info to the title view
// - Make getChapterDetails only return new chapters
// - Fix exclude search
// - Remove eval usage

import {
  BasicRateLimiter,
  CloudflareError,
  ContentRating,
  CookieStorageInterceptor,
  DiscoverSectionType,
  URL,
  type Chapter,
  type ChapterDetails,
  type Cookie,
  type DiscoverSection,
  type DiscoverSectionItem,
  type ExtensionImpl,
  type PagedResults,
  type Request,
  type SearchQuery,
  type SearchResultItem,
  type SourceManga,
  type Tag,
  type TagSection,
} from "@paperback/types";
import {
  SearchFilterForm,
  type SearchFilter,
  type SearchFilterValue,
} from "@paperback/types/lib/compat/0.8";
import * as cheerio from "cheerio";
import { type CheerioAPI } from "cheerio";

import { genreOptions } from "./genreOptions";
import { genres } from "./genres";
import { DOMAIN, type Metadata } from "./models";
import { MangaFoxInterceptor } from "./network";
import type MangaFoxConfig from "./pbconfig";

type CacheEntry<T> = { value: T; expiresAt: number };

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 100;

// Main extension class
export class MangaFoxExtension implements ExtensionImpl<typeof MangaFoxConfig> {
  // Implementation of the main rate limiter
  mainRateLimiter = new BasicRateLimiter("main", {
    numberOfRequests: 4,
    bufferInterval: 1,
    ignoreImages: true,
  });

  // Implementation of the main interceptor
  mainInterceptor = new MangaFoxInterceptor("main");

  cookieStorageInterceptor = new CookieStorageInterceptor({
    storage: "stateManager",
  });

  private mangaDetailsCache = new Map<string, CacheEntry<SourceManga>>();
  private chapterListCache = new Map<string, CacheEntry<Chapter[]>>();
  private chapterDetailsCache = new Map<
    string,
    CacheEntry<Extract<ChapterDetails, { pages: string[] }>>
  >();

  // Method from the Extension interface which we implement, initializes the rate limiter, interceptor, discover sections and search filters
  async initialise(): Promise<void> {
    this.mainRateLimiter.registerInterceptor();
    this.mainInterceptor.registerInterceptor();
    this.cookieStorageInterceptor.registerInterceptor();
  }

  async getDiscoverSections(): Promise<DiscoverSection[]> {
    const get_Hot_Release: DiscoverSection = {
      id: "hot-release",
      title: "Hot Release",
      type: DiscoverSectionType.featured,
    };

    const get_New_Manga: DiscoverSection = {
      id: "new-manga",
      title: "New Manga",
      type: DiscoverSectionType.prominentCarousel,
    };

    const get_Latest_Updates: DiscoverSection = {
      id: "latest-updates",
      title: "Latest Updates",
      type: DiscoverSectionType.simpleCarousel,
    };

    const get_Genre_Section: DiscoverSection = {
      id: "get-genre-section",
      title: "Genres",
      type: DiscoverSectionType.genres,
    };

    return [get_Hot_Release, get_New_Manga, get_Latest_Updates, get_Genre_Section];
  }

  // Populates both the discover sections
  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: Metadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    switch (section.id) {
      case "hot-release":
        return this.getHotRelease(metadata);
      case "new-manga":
        return this.getNewManga(section, metadata);
      case "latest-updates":
        return this.getLatestUpdates(section, metadata);
      case "get-genre-section":
        return this.getGenresSectionItems();
      default:
        return { items: [] };
    }
  }

  async cloudflareBypassCompleted(
    _request: Request,
    cookies: Cookie[],
    _localStorage: Record<string, string>,
  ): Promise<void> {
    for (const cookie of cookies) {
      if (
        cookie.name.startsWith("cf") ||
        cookie.name.startsWith("_cf") ||
        cookie.name.startsWith("__cf")
      ) {
        this.cookieStorageInterceptor.setCookie(cookie);
      }
    }
  }

  async getHotRelease(
    metadata: { page?: number; collectedIds?: string[] } | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const items: DiscoverSectionItem[] = [];
    const collectedIds = metadata?.collectedIds ?? [];
    const collectedIdSet = new Set(collectedIds);

    const request = {
      url: DOMAIN,
      method: "GET",
    };

    const $ = await this.fetchCheerio(request);

    $("div.manga-list-1 ul.manga-list-1-list li").each((_, element) => {
      const unit = $(element);
      const mangaLink = $('a[href^="/manga/"]', unit).first();
      const mangaId = mangaLink.attr("href")?.split("/manga/")[1]?.replace(/\//g, "") || "";
      const image = $("img.manga-list-1-cover", unit).attr("src") ?? "";
      const title = mangaLink.attr("title")?.trim() ?? "";
      const subtitle = $("p.manga-list-1-item-subtitle", unit).text().trim();

      const safeId = decodeURIComponent(mangaId)
        .replace(/[^\w@.]/g, "_")
        .trim();

      if (safeId && title && image && !collectedIdSet.has(safeId)) {
        collectedIds.push(safeId);
        collectedIdSet.add(safeId);
        items.push(
          createDiscoverSectionItem({
            id: safeId,
            image: image,
            title: title,
            subtitle: subtitle,
            type: "simpleCarouselItem",
          }),
        );
      }
    });

    return {
      items: items,
      metadata: undefined,
    };
  }

  async getNewManga(
    section: DiscoverSection,
    metadata: { page?: number; collectedIds?: string[] } | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const items: DiscoverSectionItem[] = [];
    const collectedIds = metadata?.collectedIds ?? [];
    const collectedIdSet = new Set(collectedIds);
    const page = (metadata as { page?: number } | undefined)?.page ?? 1;

    // Build the URL with proper pagination
    const urlBuilder = new URL(DOMAIN).addPathComponent("directory");

    if (page > 1) {
      urlBuilder.addPathComponent(`${page}.html?news`);
    } else {
      urlBuilder.addPathComponent("?news");
    }

    const request = {
      url: urlBuilder.toString(),
      method: "GET",
    };

    const $ = await this.fetchCheerio(request);

    // Process manga items - keeping this part unchanged
    $("div.manga-list-1 ul.manga-list-1-list li").each((_, element) => {
      const unit = $(element);

      const mangaLink = $('a[href^="/manga/"]', unit).first();
      const mangaId = mangaLink.attr("href")?.split("/manga/")[1]?.replace(/\//g, "") || "";
      const image = $("img.manga-list-1-cover", unit).attr("src") ?? "";
      const title = mangaLink.attr("title")?.trim() ?? "";
      const subtitle = $("ul.manga-list-4-item-part > li", unit).text().trim();

      const safeId = decodeURIComponent(mangaId)
        .replace(/[^\w@.]/g, "_")
        .trim();

      if (safeId && title && image && !collectedIdSet.has(safeId)) {
        collectedIds.push(safeId);
        collectedIdSet.add(safeId);
        items.push(
          createDiscoverSectionItem({
            id: safeId,
            image: image,
            title: title,
            subtitle: subtitle,
            type: "simpleCarouselItem",
          }),
        );
      }
    });

    // Improved pagination detection based on the provided HTML
    let nextPage: number | undefined;

    // Look for the ">" link which indicates next page is available
    const nextPageLink = $(".pager-list-left a").filter(function () {
      return $(this).text() === ">";
    });

    if (nextPageLink.length > 0) {
      const nextPageHref = nextPageLink.attr("href");
      if (nextPageHref) {
        // Extract page number from href format like "/directory/2.html?news"
        const pageMatch = nextPageHref.match(/\/directory\/(\d+)\.html/);
        if (pageMatch && pageMatch[1]) {
          nextPage = parseInt(pageMatch[1], 10);
        } else {
          // Fallback - increment current page
          nextPage = page + 1;
        }
      }
    }

    return {
      items: items,
      metadata: nextPage ? { page: nextPage, collectedIds } : undefined,
    };
  }

  async getLatestUpdates(
    section: DiscoverSection,
    metadata: { page?: number; collectedIds?: string[] } | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    const items: DiscoverSectionItem[] = [];
    const collectedIds = metadata?.collectedIds ?? [];
    const collectedIdSet = new Set(collectedIds);
    const page = (metadata as { page?: number } | undefined)?.page ?? 1;

    // Build the URL with proper pagination
    const urlBuilder = new URL(DOMAIN).addPathComponent("releases");

    if (page > 1) {
      urlBuilder.addPathComponent(`${page}.html`);
    }

    const request = {
      url: page > 1 ? urlBuilder.toString() : withTrailingSlash(urlBuilder.toString()),
      method: "GET",
    };

    const $ = await this.fetchCheerio(request);

    // Process manga items - updated for manga-list-4 structure
    $("div.manga-list-4 ul.manga-list-4-list li").each((_, element) => {
      const unit = $(element);

      const mangaLink = $("p.manga-list-4-item-title a", unit).first();
      const mangaId = mangaLink.attr("href")?.split("/manga/")[1]?.replace(/\//g, "") || "";
      const image = $("img.manga-list-4-cover", unit).attr("src") ?? "";
      const title = mangaLink.attr("title")?.trim() ?? "";
      //const subtitle = $('p.manga-list-4-item-subtitle', unit).text().trim();
      const subtitle = $("ul.manga-list-4-item-part > li", unit).first().text().trim();

      const safeId = decodeURIComponent(mangaId)
        .replace(/[^\w@.]/g, "_")
        .trim();

      if (safeId && title && image && !collectedIdSet.has(safeId)) {
        collectedIds.push(safeId);
        collectedIdSet.add(safeId);
        items.push(
          createDiscoverSectionItem({
            id: safeId,
            image: image,
            title: title,
            subtitle: subtitle,
            type: "simpleCarouselItem",
          }),
        );
      }
    });

    // Improved pagination detection based on the provided HTML
    let nextPage: number | undefined;

    // Look for the ">" link which indicates next page is available
    const nextPageLink = $(".pager-list-left a").filter(function () {
      return $(this).text() === ">";
    });

    if (nextPageLink.length > 0) {
      const nextPageHref = nextPageLink.attr("href");
      if (nextPageHref) {
        // Extract page number from href format like "/directory/2.html?news"
        const pageMatch = nextPageHref.match(/\/directory\/(\d+)\.html/);
        if (pageMatch && pageMatch[1]) {
          nextPage = parseInt(pageMatch[1], 10);
        } else {
          // Fallback - increment current page
          nextPage = page + 1;
        }
      }
    }

    return {
      items: items,
      metadata: nextPage ? { page: nextPage, collectedIds } : undefined,
    };
  }

  // Populates the genres section
  async getGenresSectionItems(): Promise<PagedResults<DiscoverSectionItem>> {
    // We are using genres array from the imported file here
    return {
      items: genres.map((genre) => ({
        type: "genresCarouselItem",
        searchQuery: {
          title: "",
          filters: [{ id: "genres", value: { [genre.id]: "included" } }],
        },
        name: genre.name,
        // No need to pass metadata for genres as it's a static list
        metadata: undefined,
      })),
    };
  }

  // Populate search filters
  async getSearchFilters(): Promise<SearchFilter[]> {
    const filters: SearchFilter[] = [];

    // Type filter dropdown
    filters.push({
      id: "genres",
      type: "multiselect",
      options: genreOptions,
      allowExclusion: true,
      value: {},
      title: "Genre Filter",
      allowEmptySelection: false,
      maximum: undefined,
    });

    return filters;
  }

  // Populates search
  async getSearchResults(
    query: SearchQuery<SearchFilterValue[]>,
    metadata: { page?: number; collectedIds?: string[] } | undefined,
  ): Promise<PagedResults<SearchResultItem>> {
    const collectedIds = metadata?.collectedIds ?? [];
    const collectedIdSet = new Set(collectedIds);
    const page = (metadata as { page?: number } | undefined)?.page ?? 1;
    const urlBuilder = new URL(DOMAIN).addPathComponent("search");
    let fixedUrl = "";

    if (page > 1) {
      urlBuilder.setQueryItem("page", page.toString());
    }

    // Get the filters to access the genre options
    const filters = await this.getSearchFilters();
    const genreFilter = filters.find((f) => f.id === "genres");

    // Define type for the multiselect filter
    interface FilterOption {
      id: string;
      value: string;
    }

    type MultiselectFilter = SearchFilter & {
      type: "multiselect";
      options: FilterOption[];
    };

    // Handle genres
    const genresFilter = query.metadata?.find((f) => f.id === "genres")?.value as Record<
      string,
      "included" | "excluded"
    >;
    if (genresFilter && genreFilter) {
      const typedGenreFilter = genreFilter as MultiselectFilter;
      Object.entries(genresFilter).forEach(([id, inclusion]) => {
        if (inclusion === "included") {
          // Get the genre option by id with proper typing
          const genreOption = typedGenreFilter.options.find((opt) => opt.id === id);
          if (genreOption) {
            // Use the genre's ID directly for the query parameter
            urlBuilder.setQueryItem("genres", genreOption.id);
          }
        }
        // Excluded genres not supported in the provided URL examples
      });
    }

    if (query.title && query.title.trim() !== "") {
      // Don't encode apostrophes as they should remain in the URL
      urlBuilder.setQueryItem("title", query.title);

      fixedUrl = urlBuilder.toString();
    } else {
      urlBuilder.removeQueryItem("title");
      const url = urlBuilder.toString();

      fixedUrl = url.replace("title=%22%22", "title=");
    }

    const request = {
      url: fixedUrl,
      method: "GET",
    };

    const $ = await this.fetchCheerio(request);
    const searchResults: SearchResultItem[] = [];

    // Process manga items - updated for manga-list-4 structure
    $("div.manga-list-4 ul.manga-list-4-list li").each((_, element) => {
      const unit = $(element);

      const mangaLink = $("p.manga-list-4-item-title a", unit).first();
      const mangaId = mangaLink.attr("href")?.split("/manga/")[1]?.replace(/\//g, "") || "";
      const image = $("img.manga-list-4-cover", unit).attr("src") ?? "";
      const title = mangaLink.attr("title")?.trim() ?? "";
      //const subtitle = $('p.manga-list-4-item-subtitle', unit).text().trim();
      const subtitle = $("ul.manga-list-4-item-part > li", unit).first().text().trim();

      const safeId = decodeURIComponent(mangaId)
        .replace(/[^\w@.]/g, "_")
        .trim();

      if (safeId && title && image && !collectedIdSet.has(safeId)) {
        collectedIds.push(safeId);
        collectedIdSet.add(safeId);
        searchResults.push({
          mangaId: safeId,
          imageUrl: normalizeImageUrl(image),
          title: title,
          subtitle: subtitle,
        });
      }
    });

    // Improved pagination detection based on the provided HTML
    let nextPage: number | undefined;

    // Look for the ">" link which indicates next page is available
    const nextPageLink = $(".pager-list-left a").filter(function () {
      return $(this).text() === ">";
    });

    if (nextPageLink.length > 0) {
      const nextPageHref = nextPageLink.attr("href");
      if (nextPageHref) {
        // Extract page number from href format like "/directory/2.html?news"
        const pageMatch = nextPageHref.match(/\/directory\/(\d+)\.html/);
        if (pageMatch && pageMatch[1]) {
          nextPage = parseInt(pageMatch[1], 10);
        } else {
          // Fallback - increment current page
          nextPage = page + 1;
        }
      }
    }

    return {
      items: searchResults,
      metadata: nextPage ? { page: nextPage, collectedIds } : undefined,
    };
  }

  async getAdvancedSearchForm(query: SearchQuery<SearchFilterValue[]>) {
    // TODO: Replace compat wrapper with proper search form implementation
    return new SearchFilterForm(query.metadata, this.getSearchFilters());
  }

  // Populates the title details
  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const cachedManga = getCachedValue(this.mangaDetailsCache, mangaId);
    if (cachedManga) return cachedManga;

    const request = {
      url: withTrailingSlash(
        new URL(DOMAIN).addPathComponent("manga").addPathComponent(mangaId).toString(),
      ),
      method: "GET",
    };

    const $ = await this.fetchCheerio(request);

    const section = $(".detail-info");

    const title = $("span.detail-info-right-title-font", section).text().trim();
    const rating = $("span.item-score", section).text().trim().replace(",", ".");
    const author = $("p.detail-info-right-say a", section).text().trim();
    const image = $(".detail-info-cover-img", $(".detail-info-cover")).attr("src") ?? "";
    const description = $("p.fullcontent").text().trim();

    const arrayTags: Tag[] = [];
    for (const tag of $("a", ".detail-info-right-tag-list").toArray()) {
      const id = $(tag).attr("href")?.split("/directory/")[1]?.replace(/\//g, "");
      const label = $(tag).text().trim();

      if (!id || !label) continue;
      arrayTags.push({ id: id, title: label });
    }
    //const tagSections: TagSection[] = [App.createTagSection({ id: '0', label: 'genres', tags: arrayTags.map(x => App.createTag(x)) })]

    // Build tag sections
    const tags: TagSection[] = [];
    if (genres.length > 0) {
      tags.push({
        id: "genres",
        title: "Genres",
        tags: arrayTags.map((genre) => ({
          id: genre.id.toLowerCase().replace(/\s+/g, "_"),
          title: genre.title,
        })),
      });
    }

    const rawStatus = $(".detail-info-right-title-tip", section).text().trim();
    let status = "ONGOING";
    switch (rawStatus.toUpperCase()) {
      case "ONGOING":
        status = "Ongoing";
        break;
      case "COMPLETED":
        status = "Completed";
        break;
      default:
        status = "Ongoing";
        break;
    }

    // Determine content rating based on genres
    let contentRating = ContentRating.EVERYONE;

    // These are the genres considered for higher content rating
    const adultGenres = ["Adult", "Lolicon", "Shotacon"];
    const matureGenres = [
      "Ecchi",
      "Mature",
      "Smut",
      "Yaoi",
      "Yuri",
      ...adultGenres, // Include adult genres as mature as well
    ];

    // Access the name property of each genre object for comparison
    if (genres.some((genre) => adultGenres.includes(genre.name))) {
      contentRating = ContentRating.ADULT;
    } else if (genres.some((genre) => matureGenres.includes(genre.name))) {
      contentRating = ContentRating.MATURE;
    }

    const manga: SourceManga = {
      mangaId: mangaId,
      mangaInfo: {
        primaryTitle: title,
        thumbnailUrl: normalizeImageUrl(image),
        rating: Number(rating),
        status: status,
        author: author,
        artist: author,
        tagGroups: tags,
        synopsis: description,
        secondaryTitles: [],
        contentRating: contentRating,
      },
    };

    setCachedValue(this.mangaDetailsCache, mangaId, manga);
    return manga;
  }

  // Populates the chapter list
  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const cachedChapters = getCachedValue(this.chapterListCache, sourceManga.mangaId);
    if (cachedChapters) {
      return cachedChapters.map((chapter) => ({ ...chapter, sourceManga }));
    }

    const request = {
      url: withTrailingSlash(
        new URL(DOMAIN).addPathComponent("manga").addPathComponent(sourceManga.mangaId).toString(),
      ),
      method: "GET",
    };

    const $ = await this.fetchCheerio(request);
    const chapters: Chapter[] = [];

    for (const chapter of $("div#chapterlist ul li").children("a").toArray()) {
      //const title = $('p.title3', chapter).html() ?? ''
      const date = parseDate($("p.title2", chapter).html() ?? "");
      const chapterIdRaw = $(chapter).attr("href")?.trim();

      const chapterId = chapterIdRaw?.match(/\/manga\/[^/]+\/(?:v[^/]+\/)?(c[^/?#]+)/i)?.[1];

      if (!chapterId) continue;

      const chapRegex = chapterId?.match(/c([0-9.]+)/);
      let chapNum = 0;
      if (chapRegex && chapRegex[1]) chapNum = Number(chapRegex[1]);

      chapters.push({
        chapterId: chapterId,
        sourceManga: sourceManga,
        //title: title,
        langCode: "🇬🇧",
        chapNum: isNaN(chapNum) ? 0 : chapNum,
        publishDate: date,
      });
    }

    // Reverse to show newest chapters first
    chapters.reverse();
    setCachedValue(this.chapterListCache, sourceManga.mangaId, chapters);
    return chapters;
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const cacheKey = JSON.stringify([chapter.sourceManga.mangaId, chapter.chapterId]);
    const cachedDetails = getCachedValue(this.chapterDetailsCache, cacheKey);
    if (cachedDetails) return { ...cachedDetails, pages: [...cachedDetails.pages] };

    console.log(`Fetching chapter details for ${chapter.chapterId}`);

    const request = {
      url: withTrailingSlash(
        new URL(DOMAIN)
          .addPathComponent("manga")
          .addPathComponent(chapter.sourceManga.mangaId)
          .addPathComponent(chapter.chapterId)
          .toString(),
      ),
      method: "GET",
    };

    try {
      const $ = await this.fetchCheerio(request);
      const pages: string[] = [];

      // Check if it's a webtoon-style chapter with chapter_bar
      const isWebtoon = $("script[src*=chapter_bar]").length > 0;

      if (isWebtoon) {
        // Handle webtoon format
        const script = $("script:contains(function(p,a,c,k,e,d))").html()?.replace("eval", "");
        if (script) {
          const deobfuscatedScript = (
            (0, eval)(script) as unknown as { toString(): string }
          ).toString();
          const urlsMatch = deobfuscatedScript.match(/newImgs=\['(.+?)'\]/);
          if (urlsMatch && urlsMatch[1]) {
            const urls = urlsMatch[1].split("','");
            for (const url of urls) {
              pages.push(normalizeImageUrl(url.replace("'", "")));
            }
          }
        }
      } else {
        // Handle regular manga format
        const script = $("script:contains(function(p,a,c,k,e,d))").html()?.replace("eval", "");
        if (script) {
          const deobfuscatedScript = (
            (0, eval)(script) as unknown as { toString(): string }
          ).toString();

          // Extract secret key
          const secretKeyStart = deobfuscatedScript.indexOf("'");
          const secretKeyEnd = deobfuscatedScript.indexOf(";");
          const secretKeyResultScript = deobfuscatedScript
            .substring(secretKeyStart, secretKeyEnd)
            .trim();
          let secretKey = "";
          try {
            secretKey = (
              (0, eval)(secretKeyResultScript) as unknown as {
                toString(): string;
              }
            ).toString();
          } catch (e) {
            console.error("Error extracting secret key:", e);
          }

          // Find chapter ID
          const chapterHtml = $.html();
          const chapterIdStartLoc = chapterHtml.indexOf("chapterid");
          if (chapterIdStartLoc > -1) {
            const numericChapterId = chapterHtml
              .substring(chapterIdStartLoc + 11, chapterHtml.indexOf(";", chapterIdStartLoc))
              .trim();

            // Find number of pages
            const pagesLinksElements = $("a", $(".pager-list-left > span").first());
            const pagesNumber =
              Number($(pagesLinksElements[pagesLinksElements.length - 2])?.attr("data-page")) || 0;

            if (pagesNumber > 0) {
              const pageBase = request.url.substring(0, request.url.lastIndexOf("/"));
              const pageScripts = Array.from({ length: pagesNumber }, () => "");

              const fetchPageScript = async (pageNumber: number, key: string): Promise<string> => {
                for (let attempt = 1; attempt <= 3; attempt++) {
                  const pageRequest = {
                    url: `${pageBase}/chapterfun.ashx?cid=${numericChapterId}&page=${pageNumber}&key=${key}`,
                    method: "GET",
                    headers: {
                      Referer: request.url,
                      Accept: "*/*",
                      "Accept-Language": "en-US,en;q=0.9",
                      Connection: "keep-alive",
                      "X-Requested-With": "XMLHttpRequest",
                    },
                  };

                  try {
                    const [_, buffer] = await Application.scheduleRequest(pageRequest);
                    const responseString = Application.arrayBufferToUTF8String(buffer);
                    if (responseString) return responseString;
                  } catch (error) {
                    if (error instanceof CloudflareError) throw error;
                    console.error(`Error on attempt ${attempt} for page ${pageNumber}:`, error);
                  }
                }
                return "";
              };

              // The server consumes the key on the first successful page request.
              let firstSuccessfulPage = 0;
              for (let pageNumber = 1; pageNumber <= pagesNumber; pageNumber++) {
                const responseString = await fetchPageScript(pageNumber, secretKey);
                if (!responseString) continue;

                pageScripts[pageNumber - 1] = responseString;
                secretKey = "";
                firstSuccessfulPage = pageNumber;
                break;
              }

              if (firstSuccessfulPage > 0) {
                let nextPage = firstSuccessfulPage + 1;
                const workerCount = Math.min(4, pagesNumber - firstSuccessfulPage);
                const workers = Array.from({ length: workerCount }, async () => {
                  while (nextPage <= pagesNumber) {
                    const pageNumber = nextPage++;
                    pageScripts[pageNumber - 1] = await fetchPageScript(pageNumber, secretKey);
                  }
                });
                await Promise.all(workers);
              }

              for (let index = 0; index < pageScripts.length; index++) {
                const responseString = pageScripts[index];
                if (!responseString) continue;

                try {
                  const deobfuscatedPageScript = (
                    (0, eval)(responseString.replace("eval", "")) as unknown as {
                      toString(): string;
                    }
                  ).toString();

                  const baseLinkStartPos = deobfuscatedPageScript.indexOf("pix=") + 5;
                  const baseLink = deobfuscatedPageScript.substring(
                    baseLinkStartPos,
                    deobfuscatedPageScript.indexOf(";", baseLinkStartPos) - 1,
                  );

                  const imageLinkStartPos = deobfuscatedPageScript.indexOf("pvalue=") + 9;
                  const imageLinkEndPos = deobfuscatedPageScript.indexOf('"', imageLinkStartPos);
                  const imageLink = deobfuscatedPageScript.substring(
                    imageLinkStartPos,
                    imageLinkEndPos,
                  );

                  pages.push(normalizeImageUrl(`${baseLink}${imageLink}`));
                } catch (error) {
                  console.error(`Error processing page ${index + 1}:`, error);
                }
              }
            }
          }
        }
      }

      // Alternative extraction method in case the above methods fail
      if (pages.length === 0) {
        // Try to find images directly in the HTML
        $("img.img-fluid").each((_, element) => {
          const src = $(element).attr("src");
          if (src && src.length > 0) {
            pages.push(normalizeImageUrl(src));
          }
        });

        // Or check for JSON data in script tags
        $("script:not([src])").each((_, element) => {
          const scriptText = $(element).html() || "";
          if (scriptText.includes('"images"') || scriptText.includes('"pages"')) {
            try {
              const match = scriptText.match(/(\{.*"images":\s*\[.*\].*\})/);
              if (match && match[1]) {
                interface ChapterImagesJson {
                  images: Array<string | string[]>;
                }
                const json = JSON.parse(match[1]) as ChapterImagesJson;
                if (json.images && Array.isArray(json.images)) {
                  json.images.forEach((img: string | string[]) => {
                    if (typeof img === "string") {
                      pages.push(normalizeImageUrl(img));
                    } else if (Array.isArray(img) && img.length > 0) {
                      pages.push(normalizeImageUrl(img[0]!));
                    }
                  });
                }
              }
            } catch (e) {
              console.error("Error parsing JSON from script:", e);
            }
          }
        });
      }

      if (pages.length === 0) {
        throw new Error("No images found for this chapter");
      }

      console.log(`Successfully extracted ${pages.length} pages`);

      const details: Extract<ChapterDetails, { pages: string[] }> = {
        id: chapter.chapterId,
        mangaId: chapter.sourceManga.mangaId,
        pages: pages,
      };
      setCachedValue(this.chapterDetailsCache, cacheKey, { ...details, pages: [...details.pages] });
      return details;
    } catch (error) {
      if (error instanceof CloudflareError) throw error;
      console.error(
        `Failed to get chapter details: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new Error(
        `Failed to load chapter: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async fetchCheerio(request: Request): Promise<CheerioAPI> {
    const [_, data] = await Application.scheduleRequest(request);
    return cheerio.load(Application.arrayBufferToUTF8String(data));
  }
}

function createDiscoverSectionItem(options: {
  id: string;
  image: string;
  title: string;
  subtitle?: string;
  type: "simpleCarouselItem";
}): DiscoverSectionItem {
  return {
    type: options.type,
    mangaId: options.id,
    imageUrl: normalizeImageUrl(options.image),
    title: options.title,
    subtitle: options.subtitle,
    metadata: undefined,
  };
}

function normalizeImageUrl(url: string): string {
  if (url.startsWith("//")) return `https:${url}`;
  return url.replace(/^http:/i, "https:");
}

function withTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}

function getCachedValue<T>(cache: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return undefined;
  }

  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

function setCachedValue<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T): void {
  const now = Date.now();
  for (const [cachedKey, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(cachedKey);
  }

  cache.delete(key);
  cache.set(key, { value, expiresAt: now + CACHE_TTL_MS });

  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey === undefined) break;
    cache.delete(oldestKey);
  }
}

const parseDate = (date: string): Date => {
  date = date.toUpperCase();
  let time: Date;
  const number = Number((/\d*/.exec(date) ?? [])[0]);
  if (date.includes("LESS THAN AN HOUR") || date.includes("JUST NOW")) {
    time = new Date(Date.now());
  } else if (date.includes("YEAR") || date.includes("YEARS")) {
    time = new Date(Date.now() - number * 31556952000);
  } else if (date.includes("MONTH") || date.includes("MONTHS")) {
    time = new Date(Date.now() - number * 2592000000);
  } else if (date.includes("WEEK") || date.includes("WEEKS")) {
    time = new Date(Date.now() - number * 604800000);
  } else if (date.includes("YESTERDAY")) {
    time = new Date(Date.now() - 86400000);
  } else if (date.includes("DAY") || date.includes("DAYS")) {
    time = new Date(Date.now() - number * 86400000);
  } else if (date.includes("HOUR") || date.includes("HOURS")) {
    time = new Date(Date.now() - number * 3600000);
  } else if (date.includes("MINUTE") || date.includes("MINUTES")) {
    time = new Date(Date.now() - number * 60000);
  } else if (date.includes("SECOND") || date.includes("SECONDS")) {
    time = new Date(Date.now() - number * 1000);
  } else {
    time = new Date(date);
  }
  return time;
};

export const MangaFox = new MangaFoxExtension();

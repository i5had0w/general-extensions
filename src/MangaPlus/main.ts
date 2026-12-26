// SPDX-FileCopyrightText: 2026 The Inkdex maintainers
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  BasicRateLimiter,
  DiscoverSectionType,
  type Chapter,
  type ChapterDetails,
  type DiscoverSection,
  type DiscoverSectionItem,
  type ExtensionImpl,
  type Form,
  type Metadata,
  type PagedResults,
  type Request,
  type Response,
  type SearchQuery,
  type SearchResultItem,
  type SourceManga,
} from "@paperback/types";

import {
  langPopup,
  Language,
  TitleDetailView,
  toMangaPageUrl,
  toSearchResultItems,
  type MangaPlusMetadata,
  type MangaPlusResponse,
} from "./MangaPlusHelper";
import {
  getLanguages,
  getResolution,
  getSplitImages,
  MangaPlusSettingForm,
} from "./MangaPlusSettings";
import type MangaPlusConfig from "./pbconfig";

const BASE_URL = "https://mangaplus.shueisha.co.jp";
const API_URL = "https://jumpg-webapi.tokyo-cdn.com/api";
const TITLE_DETAIL_CACHE_TTL_MS = 30_000;
const MAX_TITLE_DETAIL_CACHE_ENTRIES = 50;

const langCode = Language.ENGLISH;

export class MangaPlusExtension implements ExtensionImpl<typeof MangaPlusConfig> {
  private readonly titleDetailsCache = new Map<
    string,
    { view: TitleDetailView; expiresAt: number }
  >();
  private readonly titleDetailsInFlight = new Map<string, Promise<TitleDetailView>>();

  globalRateLimiter = new BasicRateLimiter("rateLimiter", {
    numberOfRequests: 10,
    bufferInterval: 1,
    ignoreImages: true,
  });

  private getSessionToken(): string {
    const storedToken = Application.getState("sessionToken") as string | undefined;
    if (storedToken) return storedToken;
    const sessionToken = crypto.randomUUID();
    Application.setState(sessionToken, "sessionToken");
    return sessionToken;
  }

  async initialise(): Promise<void> {
    this.registerInterceptors();
  }

  private async getTitleDetail(mangaId: string): Promise<TitleDetailView> {
    const cached = this.titleDetailsCache.get(mangaId);
    if (cached && cached.expiresAt > Date.now()) return cached.view;
    if (cached) this.titleDetailsCache.delete(mangaId);

    const inFlight = this.titleDetailsInFlight.get(mangaId);
    if (inFlight) return inFlight;

    const request = {
      url: `${API_URL}/title_detailV3?title_id=${encodeURIComponent(mangaId)}&format=json`,
      method: "GET",
    };
    const requestPromise = (async () => {
      const response = (await Application.scheduleRequest(request))[1];
      return TitleDetailView.fromJson(Application.arrayBufferToUTF8String(response));
    })();
    this.titleDetailsInFlight.set(mangaId, requestPromise);

    try {
      const view = await requestPromise;
      this.titleDetailsCache.set(mangaId, {
        view,
        expiresAt: Date.now() + TITLE_DETAIL_CACHE_TTL_MS,
      });
      if (this.titleDetailsCache.size > MAX_TITLE_DETAIL_CACHE_ENTRIES) {
        const oldestId = this.titleDetailsCache.keys().next().value;
        if (oldestId !== undefined) this.titleDetailsCache.delete(oldestId);
      }
      return view;
    } finally {
      this.titleDetailsInFlight.delete(mangaId);
    }
  }

  async getMangaDetails(mangaId: string): Promise<SourceManga> {
    const result = await this.getTitleDetail(mangaId);
    return result.toSourceManga();
  }

  private async getThumbnailUrl(mangaId: string): Promise<string> {
    const result = await this.getTitleDetail(mangaId);
    return result.title?.portraitImageUrl ?? "";
  }

  async getChapters(sourceManga: SourceManga): Promise<Chapter[]> {
    const result = await this.getTitleDetail(sourceManga.mangaId);

    return [...(result.firstChapterList ?? []), ...(result.lastChapterList ?? [])]
      .reverse()
      .filter((chapter) => !chapter.isExpired)
      .map((chapter) => chapter.toSChapter(sourceManga, result.title?.language));
  }

  async getChapterDetails(chapter: Chapter): Promise<ChapterDetails> {
    const request = {
      url: `${API_URL}/manga_viewer?chapter_id=${chapter.chapterId}&split=${getSplitImages()}&img_quality=${getResolution()}&format=json`,
      method: "GET",
    };

    const response = (await Application.scheduleRequest(request))[1];
    const result = JSON.parse(Application.arrayBufferToUTF8String(response)) as MangaPlusResponse;

    if (result.success === undefined) {
      throw new Error(langPopup(result.error, Language.ENGLISH)?.body ?? "Unknown error");
    }

    const pages =
      result.success.mangaViewer?.pages.flatMap((page) =>
        page.mangaPage ? [toMangaPageUrl(page.mangaPage)] : [],
      ) ?? [];

    return {
      id: chapter.chapterId,
      mangaId: chapter.sourceManga.mangaId,
      pages: pages ?? [],
    };
  }

  async getFeaturedTitles(): Promise<PagedResults<SearchResultItem>> {
    const request = {
      url: `${API_URL}/featuredV2?lang=eng&clang=eng&format=json`,
      method: "GET",
    };

    const response = (await Application.scheduleRequest(request))[1];
    const result = JSON.parse(Application.arrayBufferToUTF8String(response)) as MangaPlusResponse;

    if (result.success === undefined) {
      throw new Error(langPopup(result.error, Language.ENGLISH)?.body ?? "Unknown error");
    }

    const languages = getLanguages();

    const results = result.success?.featuredTitlesViewV2?.contents
      ?.find((x) => x.titleList && x.titleList.listName == "WEEKLY SHONEN JUMP")
      ?.titleList.featuredTitles.filter((title) =>
        languages.includes(title.language ?? Language.ENGLISH),
      );

    return { items: toSearchResultItems(results ?? []) };
  }

  async getPopularTitles(): Promise<PagedResults<SearchResultItem>> {
    const request = {
      url: `${API_URL}/title_list/ranking?format=json`,
      method: "GET",
    };

    const response = (await Application.scheduleRequest(request))[1];
    const result = JSON.parse(Application.arrayBufferToUTF8String(response)) as MangaPlusResponse;

    if (result.success === undefined) {
      throw new Error(langPopup(result.error, Language.ENGLISH)?.body ?? "Unknown error");
    }

    const languages = getLanguages();

    const results = result.success?.titleRankingView?.titles.filter((title) =>
      languages.includes(title.language ?? Language.ENGLISH),
    );

    return { items: toSearchResultItems(results ?? []) };
  }

  async getLatestUpdates(): Promise<PagedResults<SearchResultItem>> {
    const request = {
      url: `${API_URL}/web/web_homeV4?lang=eng&format=json`,
      method: "GET",
    };

    const response = (await Application.scheduleRequest(request))[1];
    const result = JSON.parse(Application.arrayBufferToUTF8String(response)) as MangaPlusResponse;

    if (result.success === undefined) {
      throw new Error(langPopup(result.error, langCode)?.body ?? "Unknown error");
    }

    const languages = getLanguages();

    const results = result.success.webHomeViewV4?.groups
      .flatMap((ex) => ex.titleGroups)
      .flatMap((ex) => ex.titles)
      .map((title) => title.title)
      .filter((title) => languages.includes(title.language ?? Language.ENGLISH));

    return { items: toSearchResultItems(results ?? []) };
  }

  async getSearchResults(
    query: SearchQuery<Metadata>,
    metadata: MangaPlusMetadata,
  ): Promise<PagedResults<SearchResultItem>> {
    const title = query.title ?? "";

    const filter = title ? `&filter=${encodeURIComponent(title)}` : "";
    const request = {
      url: `${API_URL}/title_list/allV2?format=json${filter}`,
      method: "GET",
    };

    const response = (await Application.scheduleRequest(request))[1];
    const result = JSON.parse(Application.arrayBufferToUTF8String(response)) as MangaPlusResponse;

    if (result.success === undefined) {
      throw new Error(langPopup(result.error, Language.ENGLISH)?.body ?? "Unknown error");
    }

    const ltitle = query.title?.toLowerCase() ?? "";
    const languages = getLanguages();

    const results = result.success?.allTitlesViewV2?.AllTitlesGroup.flatMap((group) => group.titles)
      .filter((title) => languages.includes(title.language ?? Language.ENGLISH))
      .filter(
        (title) =>
          title.author?.toLowerCase().includes(ltitle) || title.name.toLowerCase().includes(ltitle),
      );

    return { items: toSearchResultItems(results ?? []), metadata };
  }

  // Utility
  private decodeXoRCipher(buffer: Uint8Array, encryptionKey: string) {
    const key = encryptionKey.match(/../g)?.map((byte) => parseInt(byte, 16)) ?? [];

    return buffer.map((byte, index) => byte ^ (key[index % key.length] ?? 0));
  }

  registerInterceptors() {
    this.globalRateLimiter.registerInterceptor();
    Application.registerInterceptor(
      "mangaPlusInterceptor",
      Application.Selector(this as MangaPlusExtension, "interceptRequest"),
      Application.Selector(this as MangaPlusExtension, "interceptResponse"),
    );
  }

  async interceptRequest(request: Request): Promise<Request> {
    request.headers = {
      ...request.headers,
      Origin: BASE_URL,
      Referer: `${BASE_URL}/`,
      "session-token": this.getSessionToken(),
      "user-agent": await Application.getDefaultUserAgent(),
    };

    if (request.url.startsWith("imageMangaId=")) {
      const mangaId = request.url.replace("imageMangaId=", "");
      request.url = await this.getThumbnailUrl(mangaId);
    }

    return request;
  }

  async interceptResponse(
    request: Request,
    _response: Response,
    data: ArrayBuffer,
  ): Promise<ArrayBuffer> {
    const fragmentIndex = request.url.lastIndexOf("#");
    if (fragmentIndex == -1) return data;

    const encryptionKey = request.url.substring(fragmentIndex + 1);
    if (!encryptionKey) {
      return data;
    }

    const decodedCipher = this.decodeXoRCipher(new Uint8Array(data), encryptionKey);
    return decodedCipher.buffer;
  }

  getDiscoverSections(): Promise<DiscoverSection[]> {
    return Promise.resolve([
      {
        id: "featured",
        title: "Featured",
        type: DiscoverSectionType.simpleCarousel,
      },
      {
        id: "popular",
        title: "Popular",
        type: DiscoverSectionType.simpleCarousel,
      },
      {
        id: "latest_updates",
        title: "Latest Updates",
        type: DiscoverSectionType.simpleCarousel,
      },
    ]);
  }

  async getDiscoverSectionItems(
    section: DiscoverSection,
    metadata: MangaPlusMetadata | undefined,
  ): Promise<PagedResults<DiscoverSectionItem>> {
    let result: PagedResults<SearchResultItem> = { items: [] };
    switch (section.id) {
      case "featured":
        result = await this.getFeaturedTitles();
        break;
      case "popular":
        result = await this.getPopularTitles();
        break;
      case "latest_updates":
        result = await this.getLatestUpdates();
        break;
    }

    return {
      items: result.items.map(
        (item) =>
          ({
            type: "simpleCarouselItem",
            ...item,
          }) as DiscoverSectionItem,
      ),
      metadata: metadata,
    };
  }

  async getSettingsForm(): Promise<Form> {
    return new MangaPlusSettingForm();
  }
}

export const MangaPlus = new MangaPlusExtension();

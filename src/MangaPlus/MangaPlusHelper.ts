// SPDX-FileCopyrightText: 2026 The Inkdex maintainers
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import {
  ContentRating,
  type JSONObject,
  type Chapter as SourceChapter,
  type SearchResultItem,
  type SourceManga,
} from "@paperback/types";

export interface MangaPlusResponse {
  success?: SuccessResult;
  error?: ErrorResult;
}

export interface MangaPlusMetadata extends JSONObject {
  page?: number;
}

interface SuccessResult {
  isFeaturedUpdated?: boolean;
  titleRankingView?: TitleRankingView;
  titleDetailView?: TitleDetailView;
  mangaViewer?: MangaViewer;
  allTitlesViewV2?: AllTitlesViewV2;
  webHomeViewV4?: WebHomeViewV4;
  featuredTitlesViewV2?: {
    contents: [
      {
        titleList: {
          listName:
            | "WEEKLY SHONEN JUMP"
            | "JUMP PLUS"
            | "OTHERS"
            | "Re edition"
            | '"First Read Free" Eligible Titles!';
          featuredTitles: Title[];
        };
      },
    ];
  };
}

interface TitleRankingView {
  titles: Title[];
}

interface AllTitlesViewV2 {
  AllTitlesGroup: AllTitlesGroup[];
}

interface AllTitlesGroup {
  theTitle: string;
  titles: Title[];
}

interface WebHomeViewV4 {
  groups: UpdatedTitleV2Group[];
}

interface UpdatedTitleV2Group {
  groupName: string;
  titleGroups: OriginalTitleGroup[];
}

interface OriginalTitleGroup {
  theTitle: string;
  titles: UpdatedTitle[];
}

interface UpdatedTitle {
  title: Title;
}

class ErrorResult {
  popups: Popup[] = [];
}

export function langPopup(errorResult: ErrorResult | undefined, lang: Language): Popup | null {
  return (
    errorResult?.popups?.find((popup) => (popup.language ?? Language.ENGLISH) === lang) || null
  );
}

class Popup {
  subject: string;
  body: string;
  language?: Language;

  constructor(subject: string, body: string, language?: Language) {
    this.subject = subject;
    this.body = body;
    if (language) this.language = language;
    else this.language = Language.ENGLISH;
  }
}

export enum Language {
  ENGLISH = "ENGLISH",
  SPANISH = "SPANISH",
  FRENCH = "FRENCH",
  INDONESIAN = "INDONESIAN",
  PORTUGUESE_BR = "PORTUGUESE_BR",
  RUSSIAN = "RUSSIAN",
  THAI = "THAI",
  VIETNAMESE = "VIETNAMESE",
}

export function toLanguageCode(language?: Language): string {
  switch (language) {
    case Language.SPANISH:
      return "es";
    case Language.FRENCH:
      return "fr";
    case Language.INDONESIAN:
      return "id";
    case Language.PORTUGUESE_BR:
      return "pt-BR";
    case Language.RUSSIAN:
      return "ru";
    case Language.THAI:
      return "th";
    case Language.VIETNAMESE:
      return "vi";
    default:
      return "en";
  }
}

export function toMangaPageUrl(page: { imageUrl: string; encryptionKey?: string }): string {
  return page.encryptionKey ? `${page.imageUrl}#${page.encryptionKey}` : page.imageUrl;
}

export function toSearchResultItems(titles: Title[]): SearchResultItem[] {
  const collectedIds = new Set<string>();
  const results: SearchResultItem[] = [];

  for (const item of titles) {
    const mangaId = item.titleId.toString();
    if (!mangaId || !item.name || collectedIds.has(mangaId)) continue;

    collectedIds.add(mangaId);
    results.push({
      mangaId,
      title: item.name,
      subtitle: item.author,
      imageUrl: item.portraitImageUrl,
      contentRating: ContentRating.EVERYONE,
    });
  }

  return results;
}

export class Title {
  titleId: number;
  name: string;
  author?: string;
  portraitImageUrl: string;
  landscapeImageUrl: string;
  viewCount = 0;
  language: Language = Language.ENGLISH;

  constructor(
    titleId: number,
    name: string,
    portraitImageUrl: string,
    landscapeImageUrl: string,
    author?: string,
    language: Language = Language.ENGLISH,
  ) {
    this.titleId = titleId;
    this.name = name;
    this.portraitImageUrl = portraitImageUrl;
    this.landscapeImageUrl = landscapeImageUrl;
    this.language = language;

    if (author) this.author = author;
  }
}

export class TitleDetailView {
  title?: Title;
  titleImageUrl?: string;
  overview?: string;
  backgroundImageUrl?: string;
  nextTimeStamp = 0;
  viewingPeriodDescription = "";
  nonAppearanceInfo = "";
  chapterListGroup: {
    firstChapterList: Chapter[] | undefined;
    lastChapterList: Chapter[] | undefined;
  }[] = [];
  firstChapterList: Chapter[] = [];
  lastChapterList: Chapter[] = [];
  isSimulReleased = false;
  chaptersDescending = true;

  private get isWebtoon(): boolean {
    const chapters = [...this.firstChapterList, ...this.lastChapterList];
    return chapters.length > 0 && chapters.every((chapter) => chapter.isVerticalOnly);
  }

  private get isOneShot(): boolean {
    return (
      this.chapterCount == 1 &&
      this.firstChapterList.at(0)?.name?.localeCompare("one-shot", undefined, {
        sensitivity: "base",
      }) == 0
    );
  }

  private get chapterCount(): number {
    return this.firstChapterList.length + this.lastChapterList.length;
  }

  private get isReEdition(): boolean {
    return TitleDetailView.REEDITION_REGEX.test(this.viewingPeriodDescription);
  }

  private get isCompleted(): boolean {
    return TitleDetailView.COMPLETED_REGEX.test(this.nonAppearanceInfo) || this.isOneShot;
  }

  private get isOnHiatus(): boolean {
    return TitleDetailView.HIATUS_REGEX.test(this.nonAppearanceInfo);
  }

  private get genres(): string[] {
    const genres = [];
    if (this.isSimulReleased && !this.isReEdition && !this.isOneShot) genres.push("Simulrelease");

    if (this.isOneShot) genres.push("One-shot");

    if (this.isReEdition) genres.push("Re-edition");

    if (this.isWebtoon) genres.push("Webtoon");

    return genres;
  }

  static fromJson(str: string): TitleDetailView {
    const bopp = JSON.parse(str) as MangaPlusResponse;

    if (bopp.success?.titleDetailView === undefined) throw Error("Cannot find manga");

    const json = bopp.success.titleDetailView;

    const obj = new TitleDetailView();

    if (json.title === undefined) {
      throw Error("Cannot find title");
    }

    const title = json.title;

    obj.title = new Title(
      title.titleId,
      title.name,
      title.portraitImageUrl,
      title.landscapeImageUrl,
      title.author,
      title.language,
    );
    obj.titleImageUrl = json.titleImageUrl;
    obj.overview = json.overview;
    obj.backgroundImageUrl = json.backgroundImageUrl;
    obj.nextTimeStamp = json.nextTimeStamp;
    obj.viewingPeriodDescription = json.viewingPeriodDescription;
    obj.nonAppearanceInfo = json.nonAppearanceInfo;
    obj.firstChapterList =
      json.chapterListGroup
        ?.flatMap((a) => a.firstChapterList ?? [])
        .map((chapter) => Object.assign(new Chapter(1, 1, "", 1, 1), chapter)) ?? [];
    obj.lastChapterList =
      json.chapterListGroup
        ?.flatMap((a) => a.lastChapterList ?? [])
        .map((chapter) => Object.assign(new Chapter(1, 1, "", 1, 1), chapter)) ?? [];

    return obj;
  }

  toSourceManga(): SourceManga {
    const authors = this.title?.author?.split("/");

    return {
      mangaId: this.title?.titleId.toString() ?? "",
      mangaInfo: {
        thumbnailUrl: "imageMangaId=" + this.title?.titleId,
        synopsis: (this.overview ?? "") + "\n\n" + (this.viewingPeriodDescription ?? ""),
        primaryTitle: this.title?.name ?? "",
        secondaryTitles: [],
        contentRating: ContentRating.EVERYONE,

        status: this.isCompleted ? "Completed" : this.isOnHiatus ? "On hiatus" : "Ongoing",
        artist: authors ? authors[1]?.trimStart() : (this.title?.author ?? ""),
        author: authors ? authors[0]?.trimEnd() : (this.title?.author ?? ""),
        tagGroups: [
          {
            id: "0",
            title: "genres",
            tags: this.genres.map((genre) => ({
              id: genre,
              title: genre,
            })),
          },
        ],
      },
    };
  }

  private static COMPLETED_REGEX = /completado|complete|completo/i;
  private static HIATUS_REGEX = /on a hiatus/i;
  private static REEDITION_REGEX = /revival|remasterizada/i;
}

interface MangaViewer {
  pages: MangaPlusPage[];
  titleId?: number;
  titleName?: string;
}

interface MangaPlusPage {
  mangaPage?: MangaPage;
}

interface MangaPage {
  imageUrl: string;
  width: number;
  height: number;
  encryptionKey?: string;
}

class Chapter {
  titleId: number;
  chapterId: number;
  name: string;
  subTitle?: string;
  startTimeStamp: number;
  endTimeStamp: number;
  isVerticalOnly = false;

  constructor(
    titleId: number,
    chapterId: number,
    name: string,
    startTimeStamp: number,
    endTimeStamp: number,
  ) {
    this.titleId = titleId;
    this.chapterId = chapterId;
    this.name = name;
    this.startTimeStamp = startTimeStamp;
    this.endTimeStamp = endTimeStamp;
  }

  public get isExpired(): boolean {
    return this.subTitle == null;
  }

  toSChapter(sourceManga: SourceManga, language?: Language): SourceChapter {
    const chapNum = parseFloat(this.name.slice(this.name.lastIndexOf("#") + 1));

    return {
      chapterId: this.chapterId.toString(),
      sourceManga: sourceManga,
      langCode: toLanguageCode(language),
      title: this.subTitle ? this.subTitle : "",
      chapNum: isNaN(chapNum) ? 0 : chapNum,
      sortingIndex: isNaN(chapNum) ? -1 : chapNum,
      publishDate: new Date(this.startTimeStamp * 1000),
    };
  }
}

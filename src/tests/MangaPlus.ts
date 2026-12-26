// SPDX-FileCopyrightText: 2026 The Inkdex maintainers
//
// SPDX-License-Identifier: AGPL-3.0-or-later

import { type TestLogger } from "@paperback/types";
import { expect } from "chai";

import { MangaPlus } from "../MangaPlus/main.js";
import {
  Language,
  Title,
  TitleDetailView,
  toLanguageCode,
  toMangaPageUrl,
  toSearchResultItems,
} from "../MangaPlus/MangaPlusHelper.js";
import sourceInfo from "../MangaPlus/pbconfig.js";
import { TestSuite, registerDefaultTests } from "./suite.js";

export async function runTests(logger: TestLogger) {
  const suite = new TestSuite("MangaPlus tests", logger);
  registerDefaultTests(suite, MangaPlus, sourceInfo);

  const parseTitle = (
    nonAppearanceInfo = "",
    viewingPeriodDescription = "",
    language = Language.ENGLISH,
    chapterListGroup?: {
      firstChapterList?: {
        titleId: number;
        chapterId: number;
        name: string;
        subTitle: string;
        startTimeStamp: number;
        endTimeStamp: number;
        isVerticalOnly: boolean;
      }[];
      lastChapterList?: [];
    }[],
  ) =>
    TitleDetailView.fromJson(
      JSON.stringify({
        success: {
          titleDetailView: {
            title: {
              titleId: 1,
              name: "Test title",
              portraitImageUrl: "https://example.com/cover.jpg",
              landscapeImageUrl: "https://example.com/banner.jpg",
              language,
            },
            nonAppearanceInfo,
            viewingPeriodDescription,
            chapterListGroup,
          },
        },
      }),
    );

  suite.test("title status and tags", async () => {
    const ordinaryTitle = parseTitle().toSourceManga();
    expect(ordinaryTitle.mangaInfo.status).to.equal("Ongoing");
    expect(ordinaryTitle.mangaInfo.tagGroups?.[0].tags).to.have.lengthOf(0);

    expect(parseTitle("Complete").toSourceManga().mangaInfo.status).to.equal("Completed");
    expect(parseTitle("On a hiatus").toSourceManga().mangaInfo.status).to.equal("On hiatus");
    expect(
      parseTitle("", "Revival edition").toSourceManga().mangaInfo.tagGroups?.[0].tags,
    ).to.deep.include({ id: "Re-edition", title: "Re-edition" });
  });

  suite.test("chapter language follows title language", async () => {
    const details = parseTitle("", "", Language.SPANISH, [
      {
        firstChapterList: [
          {
            titleId: 1,
            chapterId: 10,
            name: "Chapter #1",
            subTitle: "Chapter 1",
            startTimeStamp: 0,
            endTimeStamp: 0,
            isVerticalOnly: false,
          },
        ],
        lastChapterList: [],
      },
    ]);

    expect(
      details.firstChapterList[0].toSChapter(details.toSourceManga(), details.title?.language)
        .langCode,
    ).to.equal("es");
    expect(toLanguageCode(Language.PORTUGUESE_BR)).to.equal("pt-BR");
  });

  suite.test("chapter page URLs preserve unencrypted pages", async () => {
    expect(toMangaPageUrl({ imageUrl: "https://example.com/page.jpg" })).to.equal(
      "https://example.com/page.jpg",
    );
    expect(
      toMangaPageUrl({
        imageUrl: "https://example.com/page.jpg",
        encryptionKey: "aabb",
      }),
    ).to.equal("https://example.com/page.jpg#aabb");
  });

  suite.test("search results remove duplicate titles", async () => {
    const title = new Title(1, "Test title", "https://example.com/cover.jpg", "");
    expect(toSearchResultItems([title, title]).map((item) => item.mangaId)).to.deep.equal(["1"]);
  });

  await suite.run();
}

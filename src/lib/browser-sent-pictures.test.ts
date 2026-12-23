// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { generatedPhotoPrompt, rememberPictures, scopePictures, sentPictures } from "./browser-sent-pictures";

const jpeg = "data:image/jpeg;base64,/9j/QUJD";
afterEach(() => {
  vi.restoreAllMocks();
  scopePictures();
  sessionStorage.clear();
});

it("keeps the same send's ordered gallery after a reload within one tab", () => {
  scopePictures("first");
  const photos = [jpeg, jpeg, jpeg + "AAAA"];
  rememberPictures("main", "send", photos);
  expect(sentPictures("main", "send")).toEqual(photos);
  scopePictures("first");
  expect(sentPictures("main", "send")).toEqual(photos);
  expect(sentPictures("other", "send")).toBeUndefined();
  expect(sentPictures("main", "another")).toBeUndefined();
});

it("drops only preview data on a switch or logout and ignores unsafe sources", () => {
  sessionStorage.setItem("unrelated", "keep");
  scopePictures("first");
  rememberPictures("thread", "send", jpeg);
  rememberPictures("thread", "bad", "https://example.com/image.png");
  expect(sentPictures("thread", "bad")).toBeUndefined();
  scopePictures("second");
  expect(sentPictures("thread", "send")).toBeUndefined();
  scopePictures("first");
  expect(sentPictures("thread", "send")).toBeUndefined();
  rememberPictures("thread", "send", jpeg);
  scopePictures();
  expect(Object.keys(sessionStorage)).toEqual(["unrelated"]);
});

it("keeps the preview available in memory if storage is full", () => {
  scopePictures("first");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw Error("quota"); });
  rememberPictures("thread", "send", jpeg);
  expect(sentPictures("thread", "send")).toEqual([jpeg]);
});

it("distinguishes automatically generated descriptions from real captions after reload", () => {
  scopePictures("one");
  rememberPictures("chat","auto",jpeg,true);
  rememberPictures("chat","typed",jpeg);
  scopePictures("one");
  expect(generatedPhotoPrompt(sentPictures("chat","auto"))).toBe(true);
  expect(generatedPhotoPrompt(sentPictures("chat","typed"))).toBe(false);
  expect(generatedPhotoPrompt(sentPictures("other","auto"))).toBe(false);
});

it("does not cache PDF pages as sent pictures alongside photos", () => {
  scopePictures("session");
  rememberPictures("main", "mixed", [jpeg, jpeg+"AAAA"], false, [false,true]);
  expect(sentPictures("main","mixed")).toEqual([jpeg+"AAAA"]);
  rememberPictures("main", "pages", jpeg, false, [false]);
  expect(sentPictures("main","pages")).toBeUndefined();
});

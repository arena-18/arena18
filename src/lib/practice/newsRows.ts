import type { NewsNear } from "../news/news";

/** How near a trade was to US red folder news, each trade in the first row that fits */
export const NEWS_ROWS = [
  "Within 15m after red news",
  "Red news due within 15m",
  "Within an hour of red news",
  "Red news that day, further off",
  "No red news that day",
  "Not read",
] as const;

export function newsRow(news: NewsNear | undefined): (typeof NEWS_ROWS)[number] {
  if (!news) return "Not read";
  if (news.before && news.before.minutes <= 15) return "Within 15m after red news";
  if (news.after && news.after.minutes <= 15) return "Red news due within 15m";
  if ((news.before && news.before.minutes <= 60) || (news.after && news.after.minutes <= 60)) return "Within an hour of red news";
  return news.day ? "Red news that day, further off" : "No red news that day";
}

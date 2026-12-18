// Guard against splitting a metric from a qualification in the very same paragraph.
// Stay conservative: return the chunk for a retry rather than merging unrelated facts.
const formula = /[=＝÷]|除以|分子.{0,30}分母|计算公式/u;
const exception =
  /例外|除外|排除|剔除|豁免|不(?:得)?(?:计入|纳入|包括|包含|适用|参与|统计|计算)|除[^。；\n]{1,30}外/u;

type Point = { body: string; sources: readonly { quote: string }[] };

export function keepsQualifications(text: string, points: readonly Point[]) {
  for (const paragraph of text.split(/[\n\f]/u)) {
    if (!formula.test(paragraph) || !exception.test(paragraph)) continue;
    for (const point of points) {
      const quotes = point.sources
        .map((s) => s.quote)
        .filter((quote) => paragraph.includes(quote) || quote.includes(paragraph));
      if (
        !quotes.some(
          (quote) => formula.test(quote) && (!exception.test(quote) || /[=＝÷]|除以/u.test(quote)),
        )
      )
        continue;
      if (!quotes.some((quote) => exception.test(quote)) || !exception.test(point.body))
        return false;
    }
  }
  return true;
}

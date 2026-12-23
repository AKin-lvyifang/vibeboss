// Animate UI Shimmering Text (animate-ui.com/r/primitives-texts-shimmering.json).
// VibeBoss keeps wave off and crossfades a highlight over each stationary glyph.
import { useShouldReduceMotion } from "@animate-ui/react/utils/motion";
import { motion } from "motion/react";

const graphemes = new Intl.Segmenter();

export function ShimmeringText({
  text,
  duration,
  delay,
  replay,
}: {
  text: string;
  duration: number;
  delay: number;
  replay: number;
}) {
  const reduce = useShouldReduceMotion();
  const letters = Array.from(graphemes.segment(text));
  return (
    <>
      <span className="sr-only">{text}</span>
      <span
        aria-hidden="true"
        key={replay}
        className="inline-block whitespace-pre half-width-punctuation"
      >
        {letters.map(({ segment: letter, index: offset }, index) => (
          <span
            key={offset}
            data-letter={letter}
            className="relative inline-block before:content-[attr(data-letter)]"
          >
            {reduce ? null : (
              <motion.span
                data-letter={letter}
                className="pointer-events-none absolute inset-0 text-(--shimmering-color) text-shadow-(--shimmering-glow) after:content-[attr(data-letter)]"
                initial={{ opacity: 0 }}
                animate={{ opacity: [0, 1, 0] }}
                transition={{
                  duration,
                  repeat: replay ? 0 : 1,
                  repeatDelay: duration + letters.length * 0.05,
                  delay: (replay ? 0 : delay) + (index * duration) / letters.length,
                  ease: "easeInOut",
                }}
              />
            )}
          </span>
        ))}
      </span>
    </>
  );
}

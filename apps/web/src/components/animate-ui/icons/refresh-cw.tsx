"use client";

import { motion, type Variants } from "motion/react";
import {
  getVariants,
  useAnimateIconContext,
  IconWrapper,
  type IconProps,
} from "@animate-ui/react/icons";

const animations = {
  default: {
    glyph: {
      initial: { rotate: 0 },
      animate: {
        rotate: 180,
        transition: { duration: 0.6, ease: "easeInOut" },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

type RefreshCwProps = IconProps<keyof typeof animations>;

function IconComponent({ size, ...props }: RefreshCwProps) {
  const { controls } = useAnimateIconContext();
  const variants = getVariants(animations);
  return (
    <motion.svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <motion.g
        style={{ transformOrigin: "12px 12px", transformBox: "view-box" }}
        variants={variants.glyph ?? {}}
        initial="initial"
        animate={controls ?? "initial"}
      >
        <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" />
        <path d="M21 3v5h-5" />
        <path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" />
        <path d="M8 16H3v5" />
      </motion.g>
    </motion.svg>
  );
}

export function RefreshCwIcon(props: RefreshCwProps) {
  return <IconWrapper icon={IconComponent} {...props} />;
}

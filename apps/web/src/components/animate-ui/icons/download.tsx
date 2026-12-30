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
      initial: { y: 0 },
      animate: {
        y: [0, 3, 0],
        transition: { duration: 0.6, ease: "easeInOut" },
      },
    },
  } satisfies Record<string, Variants>,
} as const;

type DownloadProps = IconProps<keyof typeof animations>;

function IconComponent({ size, ...props }: DownloadProps) {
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
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <motion.g variants={variants.glyph ?? {}} initial="initial" animate={controls ?? "initial"}>
        <path d="m7 10 5 5 5-5" />
        <path d="M12 15V3" />
      </motion.g>
    </motion.svg>
  );
}

export function DownloadIcon(props: DownloadProps) {
  return <IconWrapper icon={IconComponent} {...props} />;
}

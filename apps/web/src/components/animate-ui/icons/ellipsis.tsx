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
    dot: {
      initial: { y: 0 },
      animate: (index: number) => ({
        y: [0, -3, 0],
        transition: { duration: 0.42, delay: index * 0.1, ease: "easeInOut" },
      }),
    },
  } satisfies Record<string, Variants>,
} as const;

type EllipsisProps = IconProps<keyof typeof animations>;

function IconComponent({ size, ...props }: EllipsisProps) {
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
      {[5, 12, 19].map((cx, i) => (
        <motion.circle
          key={cx}
          cx={cx}
          cy="12"
          r="1"
          variants={variants.dot ?? {}}
          initial="initial"
          animate={controls ?? "initial"}
          custom={i}
        />
      ))}
    </motion.svg>
  );
}

export function EllipsisIcon(props: EllipsisProps) {
  return <IconWrapper icon={IconComponent} {...props} />;
}

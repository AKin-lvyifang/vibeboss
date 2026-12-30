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
    chevron: {
      initial: { x: 0 },
      animate: (direction: number) => ({
        x: [0, direction * 1.5, 0],
        transition: { duration: 0.6, ease: "easeInOut" },
      }),
    },
  } satisfies Record<string, Variants>,
} as const;

type MessageSquareCodeProps = IconProps<keyof typeof animations>;

function IconComponent({ size, ...props }: MessageSquareCodeProps) {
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
      <path d="M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z" />
      {[-1, 1].map((direction) => (
        <motion.path
          key={direction}
          d={direction < 0 ? "m10 8-3 3 3 3" : "m14 14 3-3-3-3"}
          custom={direction}
          variants={variants.chevron ?? {}}
          initial="initial"
          animate={controls ?? "initial"}
        />
      ))}
    </motion.svg>
  );
}

export function MessageSquareCodeIcon(props: MessageSquareCodeProps) {
  return <IconWrapper icon={IconComponent} {...props} />;
}
